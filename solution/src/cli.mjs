// @ts-check
// nsit command line: argument parsing and the subcommand table.

import fs from 'node:fs';
import path from 'node:path';
import { runContext } from './context.mjs';
import { loadMemories, createMemory, updateMemory, newId, today, ensureLocalExcluded, asGuard, formatMemory, KINDS, addStrike, totalStrikes, guardMode } from './store.mjs';
import { findSecrets, redact } from './secrets.mjs';
import { nearDuplicate, looksLikeProgress } from './text.mjs';
import { safeRegExp, bashGuardMatches } from './match.mjs';
import { runCheck, waitingBranch } from './check.mjs';
import { lint, find, conflictsFor, replacementConflict } from './lint.mjs';

/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').MemoryKind} MemoryKind */
/** @typedef {import('./types.mjs').Scope} Scope */
/** @typedef {import('./types.mjs').Until} Until */
/** @typedef {import('./types.mjs').JsonValue} JsonValue */

/**
 * @typedef {object} ParsedArgs
 * @property {string} command
 * @property {string[]} positionals
 * @property {Record<string, string[]>} flags  every value given for a flag, in order; boolean flags get "true"
 * @property {string[]} errors   unknown flags, missing values
 * @property {boolean} help      --help or -h was given
 */

/**
 * @typedef {object} Subcommand
 * @property {string} usage
 * @property {string[]} booleans   flags that take no value
 * @property {string[]} values     flags that take a value
 * @property {Record<string, string>} [aliases]  accepted spellings mapped to the canonical flag
 * @property {(args: ParsedArgs, ctx: RunContext) => number} run  returns the exit code
 */

/** Printed above instruction lines a new memory contradicts. */
export const CONFLICT_HEADING = 'These instruction lines now contradict this memory. Replace each one in place now with the Edit tool (do not append a second line, do not ask), keeping the file short:';

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;
export const EXIT_REFUSED = 3;
export const EXIT_NOT_IMPLEMENTED = 64;

/** @param {string} s */
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
/** @param {string} s */
const err = (s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n');

/**
 * Last value of a flag, or undefined.
 * @param {ParsedArgs} args
 * @param {string} name
 * @returns {string | undefined}
 */
function flag(args, name) {
  const v = args.flags[name];
  return v && v.length ? v[v.length - 1] : undefined;
}

/**
 * Every value of a repeatable list flag, each split on commas.
 * @param {ParsedArgs} args
 * @param {string} name
 * @returns {string[]}
 */
function listFlag(args, name) {
  return (args.flags[name] ?? []).flatMap((v) => v.split(',')).map((s) => s.trim()).filter((s) => s && s !== 'true');
}

/**
 * @param {ParsedArgs} args
 * @returns {boolean}
 */
const wantsJson = (args) => flag(args, 'json') === 'true';

/**
 * @param {string} msg
 * @returns {number}
 */
function usageError(msg) {
  err(`nsit: ${msg}`);
  return EXIT_USAGE;
}

/**
 * @param {string} msg
 * @returns {number}
 */
function refuse(msg) {
  err(`nsit: refused: ${msg}`);
  return EXIT_REFUSED;
}

/**
 * @param {string} raw
 * @returns {JsonValue | undefined}
 */
function parseJson(raw) {
  try {
    return /** @type {JsonValue} */ (JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * @param {RunContext} ctx
 * @param {string} id
 * @returns {Memory | undefined}
 */
function byId(ctx, id) {
  return loadMemories(ctx.projectDir).find((m) => m.id === id);
}

/**
 * @param {Scope} scope
 * @returns {string}
 */
function scopeSummary(scope) {
  if (scope.global) return 'global';
  const parts = [];
  if (scope.paths) parts.push(`paths ${scope.paths.join(',')}`);
  if (scope.commands) parts.push(`commands ${scope.commands.join(',')}`);
  if (scope.prompts) parts.push(`prompts ${scope.prompts.join(',')}`);
  return parts.join('; ');
}

/**
 * Memory as plain JSON (no derived absolute path).
 * @param {RunContext} ctx
 * @param {Memory} m
 * @returns {Record<string, unknown>}
 */
function memoryJson(ctx, m) {
  const { file, extra, ...rest } = m;
  void extra;
  const json = { ...rest, strikes: totalStrikes(m), file: path.relative(ctx.projectDir, file).split(path.sep).join('/') };
  if (m.guard) json.guard = { ...m.guard, mode: guardMode(m) ?? m.guard.mode }; // the mode in force, strikes included
  return json;
}

/** Words that say a rule is limited to one place. */
const ONLY_HERE = /\b(?:only (?:in|within|inside|under)|only appl(?:y|ies) to|appl(?:y|ies) only to|for files (?:in|under))\b/i;
/** A path-like token. */
const PATH_TOKEN = /(?:\.{0,2}\/)?[\w.-]+(?:\/[\w.*-]+)*\/?/;

/**
 * An existing project path for a path-like token, or null.
 * @param {string} projectDir
 * @param {string} token
 * @returns {string | null}
 */
function existingPath(projectDir, token) {
  const cleaned = token.replace(/^\.\//, '').replace(/\/\*\*?$|\/\*\*\/.*$/, '').replace(/[/.]+$/, '');
  if (!cleaned || cleaned.startsWith('..') || /[*]/.test(cleaned)) return null;
  try {
    return fs.existsSync(path.join(projectDir, cleaned)) ? cleaned : null;
  } catch {
    return null;
  }
}

/**
 * Does the rule text restrict itself to a place? Returns the reason and the place, or null.
 * A bare mention of a path is not a restriction.
 * @param {string} projectDir
 * @param {string} rule
 * @returns {{ reason: string, place: string | null } | null}
 */
function restriction(projectDir, rule) {
  const lead = new RegExp(`^\\s*(?:in|under|for|within|inside)\\s+(${PATH_TOKEN.source})\\s*[,:]`, 'i').exec(rule);
  if (lead) {
    const place = existingPath(projectDir, lead[1]);
    if (place) return { reason: `opens with "${lead[0].trim()}"`, place };
  }
  const under = new RegExp(`\\beverything (?:under|in|inside)\\s+(${PATH_TOKEN.source})`, 'i').exec(rule);
  if (under) {
    const place = existingPath(projectDir, under[1]);
    if (place) return { reason: `says "${under[0].trim()}"`, place };
  }
  const only = ONLY_HERE.exec(rule);
  if (only) {
    const after = new RegExp(`^\\s*(${PATH_TOKEN.source})`).exec(rule.slice((only.index ?? 0) + only[0].length));
    return { reason: `says "${only[0]}"`, place: after ? existingPath(projectDir, after[1]) : null };
  }
  return null;
}

/**
 * A glob suggestion for the refusal message.
 * @param {string} projectDir
 * @param {string | null} place
 * @returns {string}
 */
function globFor(projectDir, place) {
  if (!place) return 'src/area/**';
  try {
    return fs.statSync(path.join(projectDir, place)).isDirectory() ? `${place}/**` : place;
  } catch {
    return place;
  }
}

/**
 * Two scopes overlap: both global, or a shared path glob, command regex or prompt keyword.
 * @param {Scope} a
 * @param {Scope} b
 * @returns {boolean}
 */
function scopesOverlap(a, b) {
  if (a.global && b.global) return true;
  /** @param {string[] | undefined} x @param {string[] | undefined} y */
  const share = (x, y) => (x ?? []).some((v) => (y ?? []).includes(v));
  return share(a.paths, b.paths) || share(a.commands, b.commands) || share((a.prompts ?? []).map((p) => p.toLowerCase()), (b.prompts ?? []).map((p) => p.toLowerCase()));
}

/**
 * Does a regex apply a repeat to a group that itself holds a repeat (`(a+)+`, `(\w*)*`, `(a+|b)*`)?
 * Such patterns can take exponential time to match.
 * @param {string} source
 * @returns {boolean}
 */
export function nestedRepeat(source) {
  /** @type {{ inner: boolean }[]} */
  const stack = [];
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { stack.push({ inner: false }); continue; }
    const quant = c === '+' || c === '*' || (c === '{' && /^\{\d*,?\d*\}/.test(source.slice(i)));
    if (c === ')') {
      const g = stack.pop();
      const next = source[i + 1];
      const repeated = next === '+' || next === '*' || (next === '{' && /^\{\d*,\d*\}/.test(source.slice(i + 1)));
      if (g && g.inner && repeated) return true;
      if (g && g.inner && stack.length) stack[stack.length - 1].inner = true;
      if (repeated && stack.length) stack[stack.length - 1].inner = true;
      continue;
    }
    if (quant && stack.length) stack[stack.length - 1].inner = true;
  }
  return false;
}

/** @type {Subcommand['run']} */
function cmdRemember(args, ctx) {
  const kind = flag(args, 'kind');
  const rule = flag(args, 'rule');
  const why = flag(args, 'why');
  const who = flag(args, 'who');
  const source = flag(args, 'source');
  if (!kind || !KINDS.includes(/** @type {MemoryKind} */ (kind))) return usageError(`--kind must be one of ${KINDS.join(', ')}`);
  if (!rule || rule === 'true') return usageError('--rule TEXT is required');
  if (!why || why === 'true') return refuse('--why is required: say the reason behind the rule');
  if (!who || who === 'true') return refuse('--who is required: say who said or decided it');
  if (rule.trim().length > 400) return refuse('--rule is longer than 400 characters: shorten it to one or two sentences');
  if (why.trim().length > 300) return refuse('--why is longer than 300 characters: shorten it to one or two sentences');

  const paths = listFlag(args, 'paths');
  const commands = listFlag(args, 'commands');
  const prompts = listFlag(args, 'prompts');
  const anchors = listFlag(args, 'anchors');
  let confirmedGlobal = false;
  const scopeRaw = flag(args, 'scope');
  if (scopeRaw !== undefined) {
    const t = scopeRaw.trim();
    if (t.startsWith('{')) {
      const v = parseJson(t);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return usageError('--scope JSON must be an object like {"paths":["src/checkout/**"]}');
      if (v.global === true) confirmedGlobal = true;
      for (const [key, list] of /** @type {[string, string[]][]} */ ([['paths', paths], ['commands', commands], ['prompts', prompts]])) {
        const raw = v[key];
        const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
        for (const x of items) if (typeof x === 'string' && x.trim()) list.push(x.trim());
      }
    } else if (/^global$/i.test(t)) confirmedGlobal = true;
    else paths.push(...t.split(',').map((x) => x.trim()).filter(Boolean));
  }

  // secrets: never echo the value
  for (const [name, value] of /** @type {[string, string][]} */ ([['rule', rule], ['why', why], ['who', who], ['source', source ?? ''], ['anchors', anchors.join(' ')], ['until', flag(args, 'until') ?? ''], ['guard', flag(args, 'guard') ?? '']])) {
    const hits = findSecrets(value, ctx.projectDir);
    if (hits.length) return refuse(`--${name} holds a secret (${hits[0].kind}). Record where it lives (for example the env variable name), never the value.`);
  }

  for (const c of commands) if (!safeRegExp(c)) return usageError(`--commands: invalid regex "${c}"`);
  for (const c of commands) if (nestedRepeat(c)) return usageError(`--commands "${c}": the pattern repeats a group that holds a repeat, so it can take too long to match; simplify it`);

  /** @type {Until | undefined} */
  let until;
  const untilRaw = flag(args, 'until');
  if (untilRaw) {
    const v = parseJson(untilRaw);
    const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
    const allowed = ['date', 'fileAbsent', 'fileExists', 'gitTag', 'gitBranchMerged', 'note'];
    if (!v || typeof v !== 'object' || Array.isArray(v) || keys.length !== 1 || !allowed.includes(keys[0]) || typeof v[keys[0]] !== 'string') {
      return usageError(`--until must be JSON with exactly one of ${allowed.join(', ')}, e.g. {"gitTag":"v2.0"}`);
    }
    if (keys[0] === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v.date))) return usageError('--until date must be YYYY-MM-DD');
    if ((keys[0] === 'gitTag' || keys[0] === 'gitBranchMerged') && String(v[keys[0]]).startsWith('-')) return usageError(`--until ${keys[0]} must not start with "-"`);
    until = /** @type {Until} */ ({ [keys[0]]: String(v[keys[0]]) });
  }

  const guardRaw = flag(args, 'guard');
  const guard = guardRaw ? asGuard(parseJson(guardRaw)) : undefined;
  if (guardRaw && !guard) return usageError('--guard must be JSON like {"tool":"Bash","pattern":"regex","mode":"watch","instead":"..."} with tool Bash, Edit or Write');
  if (guard && !safeRegExp(guard.pattern)) return usageError(`--guard pattern is not a valid regex`);
  if (guard && !guard.instead.trim()) return refuse('--guard needs a non-empty "instead": a block must say what to do instead');
  if (guard && nestedRepeat(guard.pattern)) return usageError('--guard pattern repeats a group that holds a repeat, so it can take too long to match; simplify it');
  if (guard && guard.tool === 'Bash') {
    const spans = [...guard.instead.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if ((spans.length ? spans : [guard.instead]).some((cmd) => bashGuardMatches(guard.pattern, cmd))) {
      return refuse('the guard would block its own instead: change the pattern or the instead so the suggested command can run');
    }
  }
  if (guardRaw) {
    const g = parseJson(guardRaw);
    if (g && typeof g === 'object' && !Array.isArray(g) && g.mode !== undefined && g.mode !== 'watch' && g.mode !== 'block') return usageError('--guard mode must be watch or block');
  }

  if (!until && looksLikeProgress(rule)) {
    return refuse('this reads like a progress or status note, not a durable rule. Add --until (e.g. {"gitBranchMerged":"name"} or {"date":"YYYY-MM-DD"}) so it retires itself, or leave it out of memory.');
  }

  const isPrivate = flag(args, 'private') === 'true';
  if ((kind === 'rule' || kind === 'decision') && !isPrivate && !paths.length && !commands.length && !prompts.length && !confirmedGlobal && !guard) {
    const r = restriction(ctx.projectDir, rule);
    if (r) {
      return refuse(`the rule ${r.reason}, but no scope was given, so it would apply everywhere. Pass --paths "${globFor(ctx.projectDir, r.place)}" to scope it, or --scope global to confirm it applies everywhere.`);
    }
  }

  const supersedes = flag(args, 'supersedes');
  const all = loadMemories(ctx.projectDir);
  const old = supersedes ? all.find((m) => m.id === supersedes) : undefined;
  if (supersedes && !old) return refuse(`--supersedes ${supersedes}: no memory with that id (see nsit list --all)`);
  if (old && old.status === 'retired') {
    return refuse(`--supersedes ${old.id}: that memory is already retired (${old.retiredReason || 'no reason recorded'}). Supersede the memory that replaced it, or record this one without --supersedes.`);
  }

  const newScope = { global: !paths.length && !commands.length && !prompts.length, paths, commands, prompts };
  for (const m of all) {
    if (m.status !== 'active' || m.id === supersedes) continue;
    if (!scopesOverlap(newScope, m.scope)) continue;
    if (replacementConflict(rule, m.rule) || replacementConflict(m.rule, rule)) {
      return refuse(`this contradicts active memory ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). If it replaces it, run again with --supersedes ${m.id}.`);
    }
  }

  for (const m of all) {
    if (m.status !== 'active' || m.id === supersedes) continue;
    if (nearDuplicate(m.rule, rule)) {
      return refuse(`an active memory already says nearly the same thing: ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). Update it with --supersedes ${m.id}, or retire it first.`);
    }
  }
  const tier = flag(args, 'private') === 'true' ? 'local' : 'shared';
  /** @type {Scope} */
  const scope = {};
  if (paths.length) scope.paths = paths;
  if (commands.length) scope.commands = commands;
  if (prompts.length) scope.prompts = prompts;
  if (!paths.length && !commands.length && !prompts.length) scope.global = true;

  /** @type {Memory} */
  const memory = {
    id: newId(ctx.projectDir, rule),
    kind: /** @type {MemoryKind} */ (kind),
    status: 'active',
    who,
    when: today(),
    why,
    scope,
    strikes: 0,
    rule: rule.trim(),
    tier,
    file: '',
  };
  if (source && source !== 'true') memory.source = source;
  else if (kind === 'decision' || kind === 'rule') memory.source = 'user message';
  if (until) memory.until = until;
  if (anchors.length) memory.anchors = anchors;
  if (guard) memory.guard = guard;
  if (old) memory.supersedes = old.id;

  createMemory(ctx.projectDir, memory);
  if (tier === 'local') ensureLocalExcluded(ctx.projectDir);
  if (old) updateMemory(old, (m) => { m.status = 'retired'; m.retiredReason = `superseded by ${memory.id}`; });

  const conflicts = conflictsFor(ctx.projectDir, memory.rule).map((c) => ({ ...c, text: redact(c.text, ctx.projectDir) }));
  if (wantsJson(args)) {
    out(JSON.stringify({ id: memory.id, file: path.relative(ctx.projectDir, memory.file), tier, supersedes: old?.id ?? null, conflicts }));
  } else {
    out(memory.id);
    if (conflicts.length) {
      out(`${CONFLICT_HEADING}\n${conflicts.map((c) => `${c.file}:${c.line}: ${c.text}`).join('\n')}`);
    }
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdRetire(args, ctx) {
  const id = args.positionals[0];
  const reason = flag(args, 'reason');
  if (!id) return usageError('retire needs an ID');
  if (!reason || reason === 'true') return usageError('retire needs --reason TEXT');
  if (findSecrets(reason, ctx.projectDir).length) return refuse('--reason holds a secret');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  updateMemory(m, (x) => { x.status = 'retired'; x.retiredReason = reason; });
  if (wantsJson(args)) out(JSON.stringify({ id, status: 'retired', retiredReason: reason }));
  else out(`${id}: ${m.status} -> retired (${reason})`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdList(args, ctx) {
  const showAll = flag(args, 'all') === 'true';
  const list = loadMemories(ctx.projectDir).filter((m) => showAll || m.status === 'active');
  if (wantsJson(args)) {
    out(JSON.stringify(list.map((m) => memoryJson(ctx, m))));
    return EXIT_OK;
  }
  for (const m of list) {
    const status = showAll ? `${m.status}, ` : '';
    const guard = m.guard ? `, guard ${guardMode(m)}` : '';
    out(redact(`${m.id} [${status}${m.kind}, ${m.tier}, ${scopeSummary(m.scope)}${guard}] ${m.rule.replace(/\s+/g, ' ')}`, ctx.projectDir));
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdShow(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('show needs an ID');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  if (wantsJson(args)) out(JSON.stringify(memoryJson(ctx, m)));
  else {
    const local = m.localStrikes ? `\nlocal strikes: ${m.localStrikes} (this machine), guard now ${guardMode(m)}` : '';
    out(redact(`file: ${path.relative(ctx.projectDir, m.file)}\ntier: ${m.tier}${local}\n${formatMemory(m)}`, ctx.projectDir));
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdStrike(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('strike needs an ID');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  const updated = addStrike(ctx.projectDir, m);
  if (wantsJson(args)) out(JSON.stringify({ id, strikes: totalStrikes(updated), mode: guardMode(updated) }));
  else out(`${id}: strikes ${totalStrikes(updated)}${updated.guard ? `, guard ${guardMode(updated)}` : ''}`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdCheck(args, ctx) {
  const { changes, memories } = runCheck(ctx.projectDir);
  const waiting = memories.map((m) => ({ id: m.id, branch: waitingBranch(m, ctx.projectDir) })).filter((w) => w.branch);
  if (wantsJson(args)) out(JSON.stringify({ changes, waiting }));
  else {
    for (const c of changes) out(redact(`${c.id}: ${c.from} -> ${c.to} (${c.reason})`, ctx.projectDir));
    for (const w of waiting) out(`${w.id}: waits for branch ${w.branch}, which does not exist here`);
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdLint(args, ctx) {
  const findings = lint(ctx.projectDir).map((f) => redact(f, ctx.projectDir));
  if (wantsJson(args)) out(JSON.stringify(findings));
  else for (const f of findings) out(f);
  return findings.length ? EXIT_FINDINGS : EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdFind(args, ctx) {
  const text = args.positionals.join(' ').trim();
  if (!text) return usageError('find needs TEXT');
  const hits = find(ctx.projectDir, text);
  if (wantsJson(args)) out(JSON.stringify(hits.map((h) => ({ ...h, text: redact(h.text, ctx.projectDir) }))));
  else for (const h of hits) out(redact(`${h.file}:${h.line}: ${h.text}`, ctx.projectDir));
  return EXIT_OK;
}

const LIST_ALIASES = { path: 'paths', command: 'commands', prompt: 'prompts', anchor: 'anchors' };

/** @type {Record<string, Subcommand>} */
export const subcommands = {
  remember: {
    usage: 'remember --kind K --rule TEXT --why TEXT --who TEXT [--source TEXT] [--paths a,b] [--commands re1,re2] [--prompts k1,k2] [--scope global] [--until JSON] [--anchors a,b] [--guard JSON] [--private] [--supersedes ID] [--json]',
    booleans: ['private', 'json'],
    values: ['kind', 'rule', 'why', 'who', 'source', 'paths', 'commands', 'prompts', 'scope', 'until', 'anchors', 'guard', 'supersedes'],
    aliases: { ...LIST_ALIASES, reason: 'why' },
    run: cmdRemember,
  },
  retire: { usage: 'retire ID --reason TEXT [--json]', booleans: ['json'], values: ['reason'], run: cmdRetire },
  list: { usage: 'list [--all] [--json]', booleans: ['all', 'json'], values: [], run: cmdList },
  show: { usage: 'show ID [--json]', booleans: ['json'], values: [], run: cmdShow },
  strike: { usage: 'strike ID [--json]', booleans: ['json'], values: [], run: cmdStrike },
  check: { usage: 'check [--json]', booleans: ['json'], values: [], run: cmdCheck },
  lint: { usage: 'lint [--json]', booleans: ['json'], values: [], run: cmdLint },
  find: { usage: 'find TEXT [--json]', booleans: ['json'], values: [], run: cmdFind },
};

/**
 * Edit distance, for "did you mean" suggestions.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function distance(a, b) {
  /** @type {number[]} */
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Closest known flag, or null when nothing is close.
 * @param {string} name
 * @param {string[]} known
 * @returns {string | null}
 */
function closest(name, known) {
  let best = null;
  let bestD = Infinity;
  for (const k of known) {
    const d = k.startsWith(name) || name.startsWith(k) ? 1 : distance(name, k);
    if (d < bestD) { best = k; bestD = d; }
  }
  return best !== null && bestD <= Math.max(2, Math.floor(name.length / 3)) ? best : null;
}

/**
 * Parse argv (without node and script). `--flag value`, `--flag=value`, repeated
 * flags accumulate; flags listed in `booleans` take no value.
 * @param {string[]} argv
 * @returns {ParsedArgs}
 */
export function parseArgs(argv) {
  const [command = '', ...rest] = argv;
  const sub = subcommands[command];
  const booleans = sub?.booleans ?? [];
  const values = sub?.values ?? [];
  const aliases = sub?.aliases ?? {};
  const known = [...booleans, ...values];
  /** @type {ParsedArgs} */
  const parsed = { command, positionals: [], flags: {}, errors: [], help: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue; }
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=');
      const given = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const name = aliases[given] ?? given;
      if (!known.includes(name)) {
        const hint = closest(given, known);
        parsed.errors.push(`unknown flag --${given}${hint ? ` (did you mean --${hint}?)` : ''}`);
        if (eq === -1 && i + 1 < rest.length && !rest[i + 1].startsWith('--')) i++;
        continue;
      }
      /** @type {string} */
      let value;
      if (booleans.includes(name)) value = eq === -1 ? 'true' : arg.slice(eq + 1);
      else if (eq !== -1) value = arg.slice(eq + 1);
      else {
        const next = rest[i + 1];
        const nextIsFlag = next !== undefined && /^--[A-Za-z][\w-]*(?:=|$)/.test(next) && (known.includes(next.slice(2).split('=')[0]) || next.slice(2).split('=')[0] in aliases || next === '--help');
        if (next === undefined || nextIsFlag) {
          parsed.errors.push(`--${given} needs a value`);
          continue;
        }
        value = rest[++i];
      }
      (parsed.flags[name] ??= []).push(value);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}

/** @returns {string} */
function usage() {
  return ['usage: nsit <command> [options]', '', ...Object.values(subcommands).map((s) => `  nsit ${s.usage}`)].join('\n') + '\n';
}

/**
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  const args = parseArgs(argv);
  if (!args.command || args.command === 'help' || args.command === '--help' || args.command === '-h') {
    process.stdout.write(usage());
    return args.command ? EXIT_OK : EXIT_USAGE;
  }
  const sub = subcommands[args.command];
  if (!sub) {
    process.stderr.write(`nsit: unknown command "${args.command}"\n` + usage());
    return EXIT_USAGE;
  }
  if (args.help) {
    process.stdout.write(`usage: nsit ${sub.usage}\n`);
    return EXIT_OK;
  }
  if (args.errors.length) {
    process.stderr.write(`nsit ${args.command}: ${args.errors[0]}\nusage: nsit ${sub.usage}\n`);
    return EXIT_USAGE;
  }
  return sub.run(args, runContext());
}
