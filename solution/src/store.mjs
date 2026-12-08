// @ts-check
// Memory store: read, write and update `.claude/memory/*.md` and `.claude/memory.local/*.md`.
// Writes are atomic (temp file + rename) because hooks run in parallel.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sentence } from './text.mjs';

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').MemoryTier} MemoryTier */
/** @typedef {import('./types.mjs').MemoryKind} MemoryKind */
/** @typedef {import('./types.mjs').MemoryStatus} MemoryStatus */
/** @typedef {import('./types.mjs').Scope} Scope */
/** @typedef {import('./types.mjs').Until} Until */
/** @typedef {import('./types.mjs').Guard} Guard */
/** @typedef {import('./types.mjs').GuardMode} GuardMode */
/** @typedef {import('./types.mjs').JsonValue} JsonValue */

/** Shared, committed store folder, relative to the project. */
export const SHARED_DIR = '.claude/memory';
/** Private, machine-only store folder, relative to the project. */
export const LOCAL_DIR = '.claude/memory.local';

export const KINDS = /** @type {MemoryKind[]} */ (['decision', 'rule', 'lesson', 'fact']);
const STATUSES = /** @type {MemoryStatus[]} */ (['active', 'retired', 'stale']);

/** Frontmatter keys in the order they are written. */
const FIELD_ORDER = ['id', 'kind', 'status', 'who', 'when', 'why', 'source', 'scope', 'until', 'anchors', 'guard', 'verify', 'strikes', 'supersedes', 'beside', 'retiredReason'];

/**
 * The git dir of a checkout folder (its `.git` folder, or where a `.git` file points), or null.
 * @param {string} dir
 * @returns {{ gitDir: string, linked: boolean } | null}
 */
function gitDirOf(dir) {
  const dotGit = path.join(dir, '.git');
  try {
    const st = fs.statSync(dotGit);
    if (st.isDirectory()) return { gitDir: dotGit, linked: false };
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
    return m ? { gitDir: path.resolve(dir, m[1].trim()), linked: true } : null;
  } catch {
    return null;
  }
}

/**
 * The common git dir of a linked worktree's git dir (from its `commondir` file).
 * @param {string} gitDir
 * @returns {string}
 */
function commonDirOf(gitDir) {
  try {
    return path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
  } catch {
    return gitDir;
  }
}

/**
 * Folder that holds `.claude/memory.local/` (and `.claude/memory/` when git ignores it in a
 * linked worktree): the project itself, or for a linked worktree the repository's main
 * checkout when the common git dir is a normal `.git` folder (docs/CONTRACT.md section 1).
 * @param {string} projectDir
 * @returns {string}
 */
export function localRoot(projectDir) {
  const g = gitDirOf(projectDir);
  if (!g || !g.linked) return projectDir;
  const common = commonDirOf(g.gitDir);
  if (path.basename(common) !== '.git') return projectDir; // bare repo or submodule: no main working tree
  const main = path.dirname(common);
  return fs.existsSync(main) ? main : projectDir;
}

/**
 * Resolve a folder to its repository root when it has no store of its own (the first memory goes there too).
 * Reads the file system only; never runs git.
 * @param {string} dir
 * @returns {string}
 */
export function resolveProject(dir) {
  const hasStore = (/** @type {string} */ d) => fs.existsSync(path.join(d, SHARED_DIR)) || fs.existsSync(path.join(d, LOCAL_DIR));
  if (hasStore(dir)) return dir;
  let cur = path.resolve(dir);
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur; // the repository root's store, also for the first memory
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return dir;
}

/**
 * Absolute folder of a tier for writing a new memory.
 * Local tier always lives in `localRoot`. Shared tier lives in `projectDir`, except in a
 * linked worktree where git ignores `.claude/memory/`: then it routes to the main checkout
 * so the memory reaches every worktree and outlives a throwaway worktree.
 * @param {string} projectDir
 * @param {MemoryTier} tier
 * @returns {string}
 */
export function tierPath(projectDir, tier) {
  if (tier === 'local') return path.join(localRoot(projectDir), LOCAL_DIR);
  const own = path.join(projectDir, SHARED_DIR);
  const main = path.join(localRoot(projectDir), SHARED_DIR);
  if (path.resolve(own) !== path.resolve(main) && ignoredBy(projectDir, path.join(own, '.probe.md'))) {
    return main;
  }
  return own;
}

/**
 * Folders read for a tier: for the local tier, `localRoot`'s `.claude/memory.local/`.
 * For the shared tier of a linked worktree, the worktree's own `.claude/memory/` first (so
 * branch edits win), then the main checkout's `.claude/memory/` (uncommitted or ignored
 * memories saved there). Never spawns git.
 * @param {string} projectDir
 * @param {MemoryTier} tier
 * @returns {string[]}
 */
function readPaths(projectDir, tier) {
  if (tier === 'local') return [path.join(localRoot(projectDir), LOCAL_DIR)];
  const own = path.join(projectDir, SHARED_DIR);
  const main = path.join(localRoot(projectDir), SHARED_DIR);
  return path.resolve(own) !== path.resolve(main) ? [own, main] : [own];
}

/**
 * The git ignore rule that keeps a store file out of git, as `source:line`, or null when
 * git tracks it (or un-ignores it via a `!` negation rule, or there is no git). Reads only
 * (`git check-ignore`).
 * @param {string} projectDir
 * @param {string} file absolute path
 * @returns {string | null}
 */
export function ignoredBy(projectDir, file) {
  try {
    const abs = path.resolve(file);
    const base = path.resolve(projectDir);
    const main = path.resolve(localRoot(projectDir));
    const cwd = abs.startsWith(base + path.sep) ? base : abs.startsWith(main + path.sep) ? main : base;
    const target = abs.startsWith(cwd + path.sep) ? path.relative(cwd, abs) : abs;
    const r = spawnSync('git', ['check-ignore', '-v', '--', target], { cwd, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0 || !r.stdout) return null;
    const m = /^(.*):(\d+):([^\t]*)\t/.exec(r.stdout);
    if (!m || m[3].startsWith('!')) return null;
    const home = os.homedir();
    const src = home && m[1].startsWith(home + path.sep) ? `~${m[1].slice(home.length)}` : m[1];
    return `${src}:${m[2]}`;
  } catch {
    return null;
  }
}

/**
 * Load every memory in both tiers. When two files in one folder claim the same id, the
 * file named `<id>.md` (the name the CLI writes) wins; otherwise the first in name order.
 * @param {string} projectDir
 * @returns {Memory[]}
 */
export function loadMemories(projectDir) {
  /** @type {Memory[]} */
  const out = [];
  /** @type {Map<string, { at: number, dir: string }>} tier:id -> index in out and the folder it came from */
  const seen = new Map();
  for (const tier of /** @type {MemoryTier[]} */ (['shared', 'local'])) {
    for (const dir of readPaths(projectDir, tier)) {
      /** @type {string[]} */
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        const file = path.join(dir, name);
        try {
          const m = parseMemory(fs.readFileSync(file, 'utf8'), file, tier);
          if (!m) continue;
          const key = `${tier}:${m.id}`;
          const prev = seen.get(key);
          if (!prev) { seen.set(key, { at: out.length, dir }); out.push(m); }
          else if (prev.dir === dir && name === `${m.id}.md`) out[prev.at] = m; // the CLI's own file beats a shadow
        } catch {
          // unreadable file: skip it, never crash
        }
      }
    }
  }
  if (out.some((m) => m.guard)) {
    const counts = localStrikeCounts(projectDir);
    for (const m of out) if (counts.has(m.id)) m.localStrikes = counts.get(m.id);
  }
  return out;
}

// ---- guard strikes ---------------------------------------------------------------
// A strike is counted on this machine only, in `.claude/memory.local/strikes.jsonl`
// (one JSON line per strike, appended in one write), never in the committed memory
// file: a warning must not leave `git status` dirty or block a teammate who never
// broke the rule. The file is append-only, so parallel hooks cannot lose a strike.
// The `strikes:` value in a memory file is still read and added (a strike written by
// an older version, or one a team chose to commit).
// With NSIT_SHARED_STRIKES=1 (one person on several machines), a watch guard's first two
// strikes go into the committed memory file instead, so once it blocks on one machine
// it blocks on every machine that pulls. Two strikes is the cap: by then the guard
// blocks for good, so later strikes go to the local log and the file stops changing.

/** Local strike log, in the local tier folder. */
const STRIKES_FILE = 'strikes.jsonl';

/**
 * Absolute path to a file inside the local tier folder (`<localRoot>/.claude/memory.local/<name>`).
 * @param {string} projectDir
 * @param {string} name
 * @returns {string}
 */
export function localFile(projectDir, name) {
  return path.join(tierPath(projectDir, 'local'), name);
}

/**
 * @param {string} projectDir
 * @returns {string}
 */
export function strikesPath(projectDir) {
  return localFile(projectDir, STRIKES_FILE);
}

/** Committed strikes stop here: a watch guard blocks from its second strike on. */
const SHARED_STRIKE_CAP = 2;

/**
 * A plugin switch: `NSIT_<NAME>` when set, else the `/config` value Claude Code exports
 * to hooks as `CLAUDE_PLUGIN_OPTION_<NAME>` (plugin.json userConfig), else the default.
 * 0, false, off and no turn it off; any other non-empty value turns it on.
 * @param {'QUIET' | 'SHARED_STRIKES' | 'STOP_HOLD' | 'SECOND_LOOK'} name
 * @param {boolean} fallback
 * @returns {boolean}
 */
export function switchOn(name, fallback) {
  const raw = process.env[`NSIT_${name}`] || process.env[`CLAUDE_PLUGIN_OPTION_${name}`] || '';
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  return !['0', 'false', 'off', 'no'].includes(v);
}

/** @returns {boolean} NSIT_SHARED_STRIKES is on */
function sharedStrikesOn() {
  return switchOn('SHARED_STRIKES', false);
}

/**
 * Whether this strike goes into the committed memory file: shared strikes are on, the
 * guard is a watch guard below the cap, and the memory is this checkout's own
 * `.claude/memory/<id>.md` (never a CLAUDE.md rule, a private memory, or another
 * worktree's copy).
 * @param {string} projectDir
 * @param {Memory} memory
 * @returns {boolean}
 */
function sharedStrike(projectDir, memory) {
  if (!sharedStrikesOn() || memory.tier !== 'shared' || memory.guard?.mode !== 'watch') return false;
  if ((memory.strikes || 0) >= SHARED_STRIKE_CAP) return false;
  return path.resolve(memory.file) === path.resolve(projectDir, SHARED_DIR, `${memory.id}.md`);
}

/**
 * Strikes counted on this machine, by memory id.
 * @param {string} projectDir
 * @returns {Map<string, number>}
 */
export function localStrikeCounts(projectDir) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  let text = '';
  try { text = fs.readFileSync(strikesPath(projectDir), 'utf8'); } catch { return counts; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e.id === 'string') counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
    } catch { /* a damaged line: skip it */ }
  }
  return counts;
}

/**
 * Count one strike for a memory on this machine. Returns the memory with its
 * local strike count read back after the append, so strikes from parallel hooks count.
 * @param {string} projectDir
 * @param {Memory} memory
 * @returns {Memory}
 */
export function addStrike(projectDir, memory) {
  if (sharedStrike(projectDir, memory)) {
    try {
      const updated = updateMemory(memory, (m) => { m.strikes = Math.min((m.strikes || 0) + 1, SHARED_STRIKE_CAP); });
      return { ...updated, localStrikes: localStrikeCounts(projectDir).get(memory.id) ?? 0 };
    } catch { /* unwritable file: count it locally */ }
  }
  const file = strikesPath(projectDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalExcluded(projectDir);
  fs.appendFileSync(file, JSON.stringify({ id: memory.id, at: new Date().toISOString() }) + '\n');
  return { ...memory, localStrikes: localStrikeCounts(projectDir).get(memory.id) ?? 1 };
}

/**
 * All strikes of a memory: the committed value plus this machine's.
 * @param {Memory} memory
 * @returns {number}
 */
export function totalStrikes(memory) {
  return (memory.strikes || 0) + (memory.localStrikes || 0);
}

/**
 * The guard's mode in force: a watch guard blocks from its second strike on.
 * @param {Memory} memory
 * @returns {GuardMode | null}
 */
export function guardMode(memory) {
  if (!memory.guard) return null;
  return memory.guard.mode === 'block' || totalStrikes(memory) >= 2 ? 'block' : 'watch';
}

/**
 * Parse a frontmatter value: JSON when it parses as JSON, else the raw string.
 * @param {string} raw
 * @returns {JsonValue}
 */
function parseValue(raw) {
  const v = raw.trim();
  if (/^[[{"]/.test(v) || /^-?\d+(?:\.\d+)?$/.test(v) || v === 'true' || v === 'false' || v === 'null') {
    try {
      return /** @type {JsonValue} */ (JSON.parse(v));
    } catch {
      return v;
    }
  }
  return v;
}

/**
 * @param {JsonValue | undefined} v
 * @returns {string}
 */
function asString(v) {
  if (v === undefined || v === null) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/**
 * @param {JsonValue | undefined} v
 * @returns {v is { [key: string]: JsonValue }}
 */
function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * @param {JsonValue | undefined} v
 * @returns {string[]}
 */
function asStringArray(v) {
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string');
  if (typeof v === 'string' && v) return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

/**
 * @param {JsonValue | undefined} v
 * @returns {Scope}
 */
function asScope(v) {
  if (!isObject(v)) return { global: true };
  /** @type {Scope} */
  const scope = {};
  if (v.global === true) scope.global = true;
  for (const key of /** @type {const} */ (['paths', 'commands', 'prompts'])) {
    const list = asStringArray(v[key]);
    if (list.length) scope[key] = list;
  }
  if (!scope.paths && !scope.commands && !scope.prompts) scope.global = true;
  return scope;
}

/**
 * @param {JsonValue | undefined} v
 * @returns {Until | undefined}
 */
function asUntil(v) {
  if (!isObject(v)) return undefined;
  /** @type {Until} */
  const until = {};
  for (const key of /** @type {const} */ (['date', 'fileAbsent', 'fileExists', 'gitTag', 'gitBranchMerged', 'note'])) {
    if (typeof v[key] === 'string') {
      until[key] = /** @type {string} */ (v[key]);
      if (key === 'gitBranchMerged' && typeof v.base === 'string' && /^[0-9a-f]{40,64}$/.test(v.base)) until.base = v.base;
      return until;
    }
  }
  return undefined;
}

/**
 * @param {JsonValue | undefined} v
 * @returns {Guard | undefined}
 */
export function asGuard(v) {
  if (!isObject(v)) return undefined;
  const tool = v.tool;
  if (tool !== 'Bash' && tool !== 'Edit' && tool !== 'Write') return undefined;
  if (typeof v.pattern !== 'string' || !v.pattern) return undefined;
  /** @type {Guard} */
  const guard = {
    tool,
    pattern: v.pattern,
    mode: v.mode === 'block' ? 'block' : 'watch',
    instead: typeof v.instead === 'string' ? v.instead : '',
  };
  // a file guard may also test what is written ("never console.log in src/payment")
  if (tool !== 'Bash' && typeof v.content === 'string' && v.content) guard.content = v.content;
  return guard;
}

/**
 * Parse one memory file's text.
 * @param {string} text
 * @param {string} file absolute path
 * @param {MemoryTier} tier
 * @returns {Memory | null} null when the file is not a valid memory
 */
function parseMemory(text, file, tier) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  /** @type {Record<string, JsonValue>} */
  const fm = {};
  /** @type {Record<string, string>} */
  const extra = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):\s?(.*)$/.exec(line);
    if (!kv) continue;
    fm[kv[1]] = parseValue(kv[2]);
    if (!FIELD_ORDER.includes(kv[1])) extra[kv[1]] = kv[2];
  }
  const bodyLines = m[2].split(/\r?\n/);
  const ruleLines = bodyLines.filter((l) => !/^\s*Why:/i.test(l));
  const rule = ruleLines.join('\n').trim();
  const id = asString(fm.id) || path.basename(file, '.md');
  const kind = /** @type {MemoryKind} */ (KINDS.includes(/** @type {MemoryKind} */ (fm.kind)) ? fm.kind : 'rule');
  const status = /** @type {MemoryStatus} */ (STATUSES.includes(/** @type {MemoryStatus} */ (fm.status)) ? fm.status : 'active');
  let why = asString(fm.why);
  if (!why) {
    const w = bodyLines.find((l) => /^\s*Why:/i.test(l));
    if (w) why = w.replace(/^\s*Why:\s*/i, '').trim();
  }
  /** @type {Memory} */
  const memory = {
    id,
    kind,
    status,
    who: asString(fm.who),
    when: asString(fm.when),
    why,
    scope: asScope(fm.scope),
    strikes: typeof fm.strikes === 'number' ? fm.strikes : Number(fm.strikes) || 0,
    rule,
    tier,
    file,
  };
  if (fm.source !== undefined) memory.source = asString(fm.source);
  const until = asUntil(fm.until);
  if (until) memory.until = until;
  const anchors = asStringArray(fm.anchors);
  if (anchors.length) memory.anchors = anchors;
  const guard = asGuard(fm.guard);
  if (guard) memory.guard = guard;
  if (fm.verify !== undefined && fm.verify !== '') memory.verify = asString(fm.verify);
  if (fm.supersedes !== undefined && fm.supersedes !== '') memory.supersedes = asString(fm.supersedes);
  if (fm.beside !== undefined && fm.beside !== '') memory.beside = asString(fm.beside);
  if (fm.retiredReason !== undefined && fm.retiredReason !== '') memory.retiredReason = asString(fm.retiredReason);
  if (Object.keys(extra).length) memory.extra = extra;
  return memory;
}

/**
 * One frontmatter value: plain strings stay plain unless they would read back as
 * something else; everything else is compact JSON. Newlines are flattened.
 * @param {JsonValue} v
 * @returns {string}
 */
function formatValue(v) {
  if (typeof v === 'string') {
    const s = v.replace(/\s*\r?\n\s*/g, ' ').trim();
    const ambiguous = /^[[{"]/.test(s) || /^-?\d+(?:\.\d+)?$/.test(s) || ['true', 'false', 'null'].includes(s) || s === '';
    return ambiguous ? JSON.stringify(s) : s;
  }
  return JSON.stringify(v);
}

/**
 * Serialise a memory to file text (frontmatter + body + Why: line).
 * @param {Memory} memory
 * @returns {string}
 */
export function formatMemory(memory) {
  /** @type {Record<string, JsonValue | undefined>} */
  const fields = {
    id: memory.id,
    kind: memory.kind,
    status: memory.status,
    who: memory.who,
    when: memory.when,
    why: memory.why,
    source: memory.source,
    scope: /** @type {JsonValue} */ (/** @type {unknown} */ (memory.scope)),
    until: /** @type {JsonValue | undefined} */ (/** @type {unknown} */ (memory.until)),
    anchors: memory.anchors && memory.anchors.length ? memory.anchors : undefined,
    guard: /** @type {JsonValue | undefined} */ (/** @type {unknown} */ (memory.guard)),
    verify: memory.verify,
    strikes: memory.strikes,
    supersedes: memory.supersedes,
    beside: memory.beside,
    retiredReason: memory.retiredReason,
  };
  const lines = ['---'];
  for (const key of FIELD_ORDER) {
    const v = fields[key];
    if (v === undefined) continue;
    lines.push(`${key}: ${formatValue(v)}`);
  }
  for (const [k, raw] of Object.entries(memory.extra ?? {})) lines.push(`${k}: ${raw}`);
  lines.push('---');
  lines.push(memory.rule.trim());
  if (memory.why) lines.push(`Why: ${sentence(memory.why)}`);
  return lines.join('\n') + '\n';
}

/**
 * Atomic write: temp file in the same folder, then rename over the target.
 * @param {string} file
 * @param {string} text
 * @returns {void}
 */
export function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Create a new memory file without ever overwriting one: the file is linked into
 * place exclusively, and when another call took the id first the next free id is
 * used, so concurrent nsit remember calls each get their own id and file.
 * Sets memory.id and memory.file.
 * @param {string} projectDir
 * @param {Memory} memory
 * @returns {void}
 */
export function createMemory(projectDir, memory) {
  const dir = tierPath(projectDir, memory.tier);
  fs.mkdirSync(dir, { recursive: true });
  for (let tries = 0; tries < 1000; tries++) {
    const file = path.join(dir, `${memory.id}.md`);
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(tmp, formatMemory(memory));
    try {
      fs.linkSync(tmp, file); // atomic and exclusive: fails with EEXIST when another call took the id
      memory.file = file;
      return;
    } catch (e) {
      if (!(e && typeof e === 'object' && 'code' in e && e.code === 'EEXIST')) throw e;
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    memory.id = newId(projectDir, memory.rule);
  }
  throw new Error('could not find a free memory id');
}

/**
 * Re-read a memory from disk, apply a change, write it back. Re-reading keeps a
 * parallel hook's update (a strike, a retirement) from being overwritten with stale data.
 * @param {Memory} memory
 * @param {(m: Memory) => void} change
 * @returns {Memory}
 */
export function updateMemory(memory, change) {
  let fresh = memory;
  try {
    fresh = parseMemory(fs.readFileSync(memory.file, 'utf8'), memory.file, memory.tier) ?? memory;
  } catch {
    fresh = memory;
  }
  change(fresh);
  writeAtomic(fresh.file, formatMemory(fresh));
  if (memory.localStrikes) fresh.localStrikes = memory.localStrikes; // derived, never written
  return fresh;
}

/** Filler words left out of ids. Negations stay: "do-not-edit-..." must not read as "edit-...". */
const SLUG_SKIP = new Set(['a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'and', 'or', 'is', 'are', 'be', 'it', 'its', 'this', 'that', 'we', 'our', 'you', 'your', 'as', 'so', 'than', 'then', 'also', 'just', 's', 't']);

/**
 * Slug for a new memory id, unique across both tiers (retired files included).
 * @param {string} projectDir
 * @param {string} rule
 * @returns {string}
 */
export function newId(projectDir, rule) {
  const words = rule.toLowerCase().replace(/n't\b/g, ' not').match(/[a-z0-9]+/g) ?? [];
  const significant = words.filter((w) => !SLUG_SKIP.has(w)).slice(0, 6);
  let base = significant.join('-').slice(0, 48).replace(/-+$/, '') || 'memory';
  base = base.replace(/^-+/, '') || 'memory';
  const dirs = [...readPaths(projectDir, 'shared'), tierPath(projectDir, 'local')];
  const taken = (/** @type {string} */ id) => dirs.some((d) => fs.existsSync(path.join(d, `${id}.md`)));
  if (!taken(base)) return base;
  for (let n = 2; ; n++) if (!taken(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * Today's local date as YYYY-MM-DD.
 * @returns {string}
 */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Add `/.claude/memory.local/` to .git/info/exclude once, when the project is a git repo.
 * @param {string} projectDir
 * @returns {void}
 */
export function ensureLocalExcluded(projectDir) {
  try {
    const g = gitDirOf(projectDir);
    if (!g) return;
    const gitDir = g.linked ? commonDirOf(g.gitDir) : g.gitDir;
    const file = path.join(gitDir, 'info', 'exclude');
    const line = `/${LOCAL_DIR}/`;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
    if (text.split(/\r?\n/).some((l) => l.trim() === line)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n');
  } catch {
    // not a git repo: nothing to exclude
  }
}
