#!/usr/bin/env node
// @ts-check
// Noise benchmark: replay Claude Code transcripts on this machine through the plugin's real hook
// handlers and count what the handlers RETURN (nudges, Stop holds, lesson checks, steers,
// PreToolUse denials and warnings, context tokens). Not part of the plugin: nothing in solution/
// imports this. No model, no network.
//
//   node evals/flywheel/replay.mjs                                   # current plugin, all history
//   node evals/flywheel/replay.mjs --plugin /tmp/old/solution --label before --manifest ~/.nsit-flywheel/replay/current.json
//   node evals/flywheel/replay.mjs --compare ~/.nsit-flywheel/replay/before.json ~/.nsit-flywheel/replay/current.json
//   node evals/flywheel/replay.mjs --limit 30 --spawn                 # one process per hook, as Claude Code runs them
//
// Each session runs in its own throwaway git project with no memory, so every signal counted is
// the plugin reacting to prompts and commands alone. The report JSON carries the exact session
// set (path and byte length), so another plugin can be replayed on exactly the same input with
// --manifest. Prompts and commands never leave this machine: reports and samples go to
// ~/.nsit-flywheel/replay/, outside every repository.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { listSessions, readLines, promptOf, textOf, rng, shuffle, pluginEnv, adoptEnv, readSignal } from './lib.mjs';
import { neverRan, clip } from '../../solution/src/text.mjs';
import { runsNsitRemember } from '../../solution/src/match.mjs';
import { redact } from '../../solution/src/secrets.mjs';

/** @typedef {import('./lib.mjs').Line} Line */
/** @typedef {import('./lib.mjs').Block} Block */
/** @typedef {{ decision?: string, reason?: string, hookSpecificOutput?: { additionalContext?: string, permissionDecision?: string, permissionDecisionReason?: string } }} HookOut */
/** @typedef {(input: Record<string, unknown>, ctx: { projectDir: string, dataDir: string }) => Promise<HookOut | undefined>} Handler */

/**
 * The exact input of a run. Paths are relative to `root`; every file is read only up to `bytes`.
 * @typedef {object} Manifest
 * @property {string} root
 * @property {{ path: string, bytes: number, folder: string, projectRoot: string, rules: string | null, subagents: { path: string, bytes: number }[] }[]} sessions
 */

/**
 * @typedef {object} Counts
 * @property {number} sessions              sessions replayed (at least one prompt not seen before)
 * @property {number} sessionsDuplicate     skipped: every prompt was already replayed from another transcript (resumed or forked)
 * @property {number} sessionsEmpty         skipped: no prompt at all
 * @property {number} typed                 typed prompts (unique by uuid)
 * @property {number} toolSent              prompts a tool sent (task notifications, relays, briefs), unique by uuid
 * @property {number} duplicatePrompts      prompt lines skipped because their uuid was already replayed
 * @property {number} typedNudged           typed prompts that got any nudge
 * @property {number} typedStrong
 * @property {number} typedWeak
 * @property {number} typedNudgedSaved      typed prompts with a nudge where a real `nsit remember` ran later in that turn
 * @property {number} typedSaved            typed prompts in whose turn a real `nsit remember` ran (nudged or not)
 * @property {number} toolSentNudged
 * @property {number} toolSentStrong
 * @property {number} stops                 Stop events fired (one per end of a response)
 * @property {number} holds                 Stop holds in turns opened by a typed prompt, worst case: as if nothing was saved after them
 * @property {number} holdsToolSent         Stop holds in turns opened by a tool-sent prompt
 * @property {number} holdsRule
 * @property {number} holdsConflict
 * @property {number} holdsClearedBySave    holds after which a real `nsit remember` ran later in the same transcript turn
 * @property {number} compactions           SessionStart(compact) fired
 * @property {number} toolCalls             main-thread tool calls (PreToolUse fired)
 * @property {number} bash
 * @property {number} bashFailed            failed Bash calls that ran (PostToolUseFailure fired)
 * @property {number} bashNeverRan          failed Bash results for calls that never ran (denied, declined): no failure event
 * @property {number} otherFailed           failed non-Bash calls that ran
 * @property {number} lessons
 * @property {number} steersBash
 * @property {number} steersOther
 * @property {number} deniedSecret          PreToolUse denials: a secret into a kept file
 * @property {number} deniedGuard           PreToolUse denials: a guard (from CLAUDE.md or rules files; no memories exist)
 * @property {number} warned                PreToolUse guard warnings
 * @property {number} sessionsWithRules     sessions whose project had a CLAUDE.md or rules file copied in
 * @property {number} subagentFiles
 * @property {number} subagentPrompts       subagent briefs and prompts: not replayed (no UserPromptSubmit for subagents)
 * @property {number} subagentToolCalls
 * @property {number} subagentBash
 * @property {number} subagentBashFailed
 * @property {number} subagentLessons
 * @property {number} subagentSteers
 * @property {number} subagentDenied
 * @property {number} subagentWarned
 * @property {number} sessionStartChars     characters SessionStart put in front of the model (startup and compact)
 * @property {number} contextChars          all characters the hooks put in front of the model
 * @property {number} errors                handler crashes
 */

const HERE = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
/** @param {string} name @returns {string | undefined} */
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const PLUGIN = path.resolve(opt('plugin') ?? path.join(HERE, '../../solution'));
const OUT = path.join(os.homedir(), '.nsit-flywheel', 'replay');
const RULES_STORE = path.join(OUT, 'rules');
const LABEL = (opt('label') ?? 'current').replace(/[^\w.-]/g, '_');
const LIMIT = Number(opt('limit') ?? Infinity);
const SEED = opt('seed') ?? 'nsit';
const SAMPLES = Number(opt('samples') ?? 25);
const SPAWN = args.includes('--spawn');
const ALLOW_DIFFERENT = args.includes('--allow-different-sessions');
const MANIFEST_FILE = opt('manifest');
const SINCE = (() => {
  const s = opt('since');
  if (!s) return 0;
  const m = /^(\d+)([hd])$/.exec(s);
  return m ? Date.now() - Number(m[1]) * (m[2] === 'h' ? 3600e3 : 86400e3) : Date.parse(s) || 0;
})();
const COMPARE = (() => {
  const i = args.indexOf('--compare');
  if (i < 0) return [];
  const files = [];
  for (const x of args.slice(i + 1)) { if (x.startsWith('--')) break; files.push(x); }
  return files.slice(0, 2);
})();

// ---- compare ---------------------------------------------------------------------------------

/** @param {Manifest} m @returns {Map<string, string>} path -> what was read from it */
function manifestKey(m) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const s of m.sessions) {
    out.set(s.path, `${s.bytes} rules:${s.rules ?? '-'}`);
    for (const a of s.subagents) out.set(a.path, String(a.bytes));
  }
  return out;
}

/**
 * @param {{ label: string, manifest?: Manifest, counts?: Record<string, number>, rates?: Record<string, number> }} base
 * @param {{ label: string, manifest?: Manifest, counts?: Record<string, number>, rates?: Record<string, number> }} next
 * @returns {number} exit code
 */
function compare(base, next) {
  if (!base.manifest || !next.manifest) {
    console.error(`cannot compare: ${!base.manifest ? base.label : next.label} has no manifest (made by an older replay.mjs). Rerun it with --manifest.`);
    return ALLOW_DIFFERENT ? 0 : 2;
  }
  const a = manifestKey(base.manifest);
  const b = manifestKey(next.manifest);
  let onlyA = 0, onlyB = 0, changed = 0;
  for (const [k, v] of a) { if (!b.has(k)) onlyA++; else if (b.get(k) !== v) changed++; }
  for (const k of b.keys()) if (!a.has(k)) onlyB++;
  if (onlyA + onlyB + changed) {
    const msg = `the two runs read different input: ${onlyA} files only in ${base.label}, ${onlyB} only in ${next.label}, ${changed} read to a different length or with different rules files. Replay one with --manifest <the other's json> so both read the same sessions.`;
    if (!ALLOW_DIFFERENT) { console.error(`refusing to compare: ${msg} (--allow-different-sessions to compare anyway)`); return 2; }
    console.error(`warning: ${msg}`);
  }
  console.log(`\n${base.label} -> ${next.label}${onlyA + onlyB + changed ? ' (DIFFERENT SESSIONS)' : `, same ${base.manifest.sessions.length} session transcripts`}:`);
  const rows = rowsOf(/** @type {Counts} */ (next.counts ?? {}), next.rates ?? {});
  const baseRows = rowsOf(/** @type {Counts} */ (base.counts ?? {}), base.rates ?? {});
  for (let i = 0; i < rows.length; i++) {
    const [name, cb, rb, unit] = rows[i];
    const [, ca, ra] = baseRows[i];
    const d = Math.round((rb - ra) * 10) / 10;
    console.log(`  ${name.padEnd(46)} ${String(ra).padStart(7)} -> ${String(rb).padStart(7)} ${unit.padEnd(25)} (${d >= 0 ? '+' : ''}${d})   counts ${ca} -> ${cb}`);
  }
  const keys = [...new Set([...Object.keys(base.counts ?? {}), ...Object.keys(next.counts ?? {})])];
  const differ = keys.filter((k) => (base.counts?.[k] ?? 0) !== (next.counts?.[k] ?? 0));
  console.log(differ.length ? `  raw counts that differ: ${differ.map((k) => `${k} ${base.counts?.[k] ?? 0} -> ${next.counts?.[k] ?? 0}`).join(', ')}` : `  all ${keys.length} raw counts identical`);
  return 0;
}

/** @param {string} file @returns {{ label: string, manifest?: Manifest, counts?: Record<string, number>, rates?: Record<string, number> }} */
const loadReport = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// ---- metrics -----------------------------------------------------------------------------------

/** @param {number} x @param {number} of @param {number} [per] @returns {number} one decimal */
const rate = (x, of, per = 100) => (of ? Math.round((x / of) * per * 10) / 10 : 0);

/** @param {Counts} c @returns {Record<string, number>} */
function ratesOf(c) {
  return {
    nudgeAnyPer100Typed: rate(c.typedNudged, c.typed),
    strongPer100Typed: rate(c.typedStrong, c.typed),
    weakPer100Typed: rate(c.typedWeak, c.typed),
    nudgedSavedPer100Nudged: rate(c.typedNudgedSaved, c.typedNudged),
    nudgePer100ToolSent: rate(c.toolSentNudged, c.toolSent),
    holdsPer100Typed: rate(c.holds, c.typed),
    holdsPer100ToolSent: rate(c.holdsToolSent, c.toolSent),
    holdsClearedPer100Holds: rate(c.holdsClearedBySave, c.holds + c.holdsToolSent),
    lessonsPer100FailedBash: rate(c.lessons, c.bashFailed),
    steersPer100FailedBash: rate(c.steersBash, c.bashFailed),
    steersPer100FailedOther: rate(c.steersOther, c.otherFailed),
    deniedPer1000ToolCalls: rate(c.deniedSecret + c.deniedGuard, c.toolCalls, 1000),
    warnedPer1000ToolCalls: rate(c.warned, c.toolCalls, 1000),
    subagentLessonsPer100FailedBash: rate(c.subagentLessons, c.subagentBashFailed),
    subagentDeniedPer1000ToolCalls: rate(c.subagentDenied, c.subagentToolCalls, 1000),
    sessionStartTokensPerSession: rate(Math.ceil(c.sessionStartChars / 4), c.sessions, 1),
    contextTokensPerSession: rate(Math.ceil(c.contextChars / 4), c.sessions, 1),
  };
}

/**
 * The report rows: name, count, rate, unit. The headline comes first.
 * @param {Counts} c
 * @param {Record<string, number>} r
 * @returns {[string, number, number, string][]}
 */
function rowsOf(c, r) {
  const n = (/** @type {number | undefined} */ x) => x ?? 0;
  return [
    ['typed prompts with any nudge (strong + weak)', n(c.typedNudged), n(r.nudgeAnyPer100Typed), '/100 typed prompts'],
    ['  strong nudges', n(c.typedStrong), n(r.strongPer100Typed), '/100 typed prompts'],
    ['  weak nudges', n(c.typedWeak), n(r.weakPer100Typed), '/100 typed prompts'],
    ['  nudged prompts where a real nsit remember ran', n(c.typedNudgedSaved), n(r.nudgedSavedPer100Nudged), '/100 nudged prompts'],
    ['tool-sent prompts with any nudge', n(c.toolSentNudged), n(r.nudgePer100ToolSent), '/100 tool-sent prompts'],
    ['Stop holds, worst case (no save after it)', n(c.holds), n(r.holdsPer100Typed), '/100 typed prompts'],
    ['  Stop holds after tool-sent prompts', n(c.holdsToolSent), n(r.holdsPer100ToolSent), '/100 tool-sent prompts'],
    ['  of those, cleared by a real nsit remember', n(c.holdsClearedBySave), n(r.holdsClearedPer100Holds), '/100 holds'],
    ['lesson checks', n(c.lessons), n(r.lessonsPer100FailedBash), '/100 failed Bash'],
    ['steers after a 3rd identical Bash failure', n(c.steersBash), n(r.steersPer100FailedBash), '/100 failed Bash'],
    ['steers after a 3rd identical other failure', n(c.steersOther), n(r.steersPer100FailedOther), '/100 failed other tools'],
    ['PreToolUse denials (secret + guard)', n(c.deniedSecret) + n(c.deniedGuard), n(r.deniedPer1000ToolCalls), '/1000 tool calls'],
    ['PreToolUse guard warnings', n(c.warned), n(r.warnedPer1000ToolCalls), '/1000 tool calls'],
    ['subagent lesson checks', n(c.subagentLessons), n(r.subagentLessonsPer100FailedBash), '/100 subagent failed Bash'],
    ['subagent PreToolUse denials', n(c.subagentDenied), n(r.subagentDeniedPer1000ToolCalls), '/1000 subagent tool calls'],
    ['SessionStart tokens', Math.ceil(n(c.sessionStartChars) / 4), n(r.sessionStartTokensPerSession), '/session'],
    ['all hook context tokens', Math.ceil(n(c.contextChars) / 4), n(r.contextTokensPerSession), '/session'],
  ];
}

if (COMPARE.length === 2) process.exit(compare(loadReport(COMPARE[0]), loadReport(COMPARE[1])));

// ---- the input: a frozen manifest, or a listing (optionally a seeded sample) ------------------

/** @param {string} dir @returns {string} the folder the plugin would use: the nearest one with .git */
function projectRootOf(dir) {
  let cur = dir;
  for (let i = 0; i < 40 && cur; i++) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return dir;
}

/**
 * Snapshot the project's rule files (what the plugin's CLAUDE.md guards read) outside the repo,
 * keyed by content, so a later run with the same manifest replays the same rules.
 * @param {string} root
 * @returns {string | null}
 */
function snapshotRules(root) {
  if (!root || !fs.existsSync(root)) return null;
  /** @type {Record<string, string>} */
  const files = {};
  for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
    try { files[name] = fs.readFileSync(path.join(root, name), 'utf8'); } catch { /* absent */ }
  }
  /** @param {string} dir */
  const walk = (dir) => {
    /** @type {fs.Dirent[]} */
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((x, y) => x.name.localeCompare(y.name))) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.md')) {
        try { files[path.relative(root, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8'); } catch { /* unreadable */ }
      }
    }
  };
  walk(path.join(root, '.claude', 'rules'));
  if (!Object.keys(files).length) return null;
  const json = JSON.stringify(files);
  const sha = createHash('sha256').update(json).digest('hex').slice(0, 16);
  fs.mkdirSync(RULES_STORE, { recursive: true });
  const dest = path.join(RULES_STORE, `${sha}.json`);
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, json);
  return sha;
}

/** @returns {Manifest} */
function buildManifest() {
  const root = path.resolve(opt('root') ?? path.join(os.homedir(), '.claude', 'projects'));
  let list = listSessions(root, SINCE);
  if (Number.isFinite(LIMIT) && LIMIT < list.length) {
    // a seeded uniform sample, capped per project folder so one busy folder cannot fill it
    const cap = Math.max(2, Math.ceil(LIMIT / 10));
    /** @type {Map<string, number>} */
    const per = new Map();
    /** @type {typeof list} */
    const picked = [];
    for (const s of shuffle(list, rng(SEED))) {
      if ((per.get(s.folder) ?? 0) >= cap) continue;
      per.set(s.folder, (per.get(s.folder) ?? 0) + 1);
      picked.push(s);
      if (picked.length >= LIMIT) break;
    }
    list = picked.sort((x, y) => x.rel.localeCompare(y.rel));
  }
  return {
    root,
    sessions: list.map((s) => {
      const projectRoot = projectRootOf(s.cwd);
      return { path: s.rel, bytes: s.bytes, folder: s.folder, projectRoot, rules: snapshotRules(projectRoot), subagents: s.subagents.map((a) => ({ path: a.rel, bytes: a.bytes })) };
    }),
  };
}

/** @type {Manifest} */
const manifest = (() => {
  if (!MANIFEST_FILE) return buildManifest();
  const j = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  const m = j.manifest ?? j;
  if (!m || !Array.isArray(m.sessions)) { console.error(`${MANIFEST_FILE}: no manifest in it`); process.exit(2); }
  return /** @type {Manifest} */ (m);
})();

// ---- the plugin, in the same environment in both modes -----------------------------------------

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-replay-'));
process.on('exit', () => { try { fs.rmSync(WORK, { recursive: true, force: true }); } catch { /* ignore */ } });
const HOME = path.join(WORK, 'home');
fs.mkdirSync(HOME);
const ENV = pluginEnv(HOME, PLUGIN);
if (!SPAWN) adoptEnv(ENV); // the plugin code in this process now sees what a spawned hook sees

const { handlers } = /** @type {{ handlers: Record<string, Handler> }} */ (await import(pathToFileURL(path.join(PLUGIN, 'src', 'events.mjs')).href));

// ---- replay ------------------------------------------------------------------------------------

/** @returns {Counts} */
const zero = () => ({
  sessions: 0, sessionsDuplicate: 0, sessionsEmpty: 0, typed: 0, toolSent: 0, duplicatePrompts: 0, typedNudged: 0, typedStrong: 0, typedWeak: 0, typedNudgedSaved: 0, typedSaved: 0, toolSentNudged: 0, toolSentStrong: 0,
  stops: 0, holds: 0, holdsToolSent: 0, holdsRule: 0, holdsConflict: 0, holdsClearedBySave: 0, compactions: 0, toolCalls: 0, bash: 0, bashFailed: 0, bashNeverRan: 0, otherFailed: 0,
  lessons: 0, steersBash: 0, steersOther: 0, deniedSecret: 0, deniedGuard: 0, warned: 0, sessionsWithRules: 0, subagentFiles: 0, subagentPrompts: 0,
  subagentToolCalls: 0, subagentBash: 0, subagentBashFailed: 0, subagentLessons: 0, subagentSteers: 0, subagentDenied: 0, subagentWarned: 0,
  sessionStartChars: 0, contextChars: 0, errors: 0,
});
const counts = zero();
/** @type {Record<string, string[]>} */
const samples = { strong: [], weak: [], toolSentNudged: [], held: [], lessons: [], steered: [], denied: [], warned: [], errors: [] };
/** @param {string} kind @param {string} text */
const sample = (kind, text) => { if (samples[kind].length < 2000) samples[kind].push(text); };
/** uuids of lines already replayed, across transcripts: a resumed or forked transcript repeats them */
const seen = new Set();

/**
 * Lines of the session and its subagents, merged in time order (a subagent's tool calls happen
 * during the parent's turn). Lines without a timestamp keep their place in their own file.
 * @param {string} root
 * @param {Manifest['sessions'][number]} s
 * @returns {AsyncGenerator<{ o: Line, sub: boolean }>}
 */
async function* merged(root, s) {
  const sources = [{ it: readLines(path.join(root, s.path), s.bytes), sub: false }, ...s.subagents.map((a) => ({ it: readLines(path.join(root, a.path), a.bytes), sub: true }))];
  /** @type {{ o: Line, t: number, sub: boolean, i: number }[]} */
  const heads = [];
  const last = sources.map(() => 0);
  /** @param {number} i */
  const pull = async (i) => {
    const r = await sources[i].it.next();
    if (r.done) return;
    const t = Date.parse(r.value.o.timestamp ?? '');
    if (!Number.isNaN(t)) last[i] = t;
    heads.push({ o: r.value.o, t: last[i], sub: sources[i].sub, i });
  };
  for (let i = 0; i < sources.length; i++) await pull(i);
  while (heads.length) {
    let k = 0;
    for (let j = 1; j < heads.length; j++) if (heads[j].t < heads[k].t || (heads[j].t === heads[k].t && heads[j].i < heads[k].i)) k = j;
    const [h] = heads.splice(k, 1);
    yield { o: h.o, sub: h.sub };
    await pull(h.i);
  }
}

/**
 * Map the real project folder to the throwaway one in every string of a tool input, so path
 * rules (CLAUDE.md guards, kept files) see project-relative paths as they did in the session.
 * @param {unknown} v
 * @param {string} from
 * @param {string} to
 * @returns {unknown}
 */
function remap(v, from, to) {
  if (!from || from === '/') return v;
  if (typeof v === 'string') return v.includes(from) ? v.replace(new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'g'), to) : v;
  if (Array.isArray(v)) return v.map((x) => remap(x, from, to));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x, from, to)]));
  return v;
}

/**
 * Replay one session (and its subagents) through the handlers.
 * @param {Manifest['sessions'][number]} s
 * @param {number} n
 * @returns {Promise<void>}
 */
async function replay(s, n) {
  const projectDir = path.join(WORK, `p${n}`);
  const dataDir = path.join(WORK, `d${n}`);
  fs.mkdirSync(projectDir, { recursive: true });
  // a real git root, so neither mode's project lookup walks up into a parent repository
  spawnSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', projectDir], { env: ENV, stdio: 'ignore' });
  if (s.rules) {
    try {
      /** @type {Record<string, string>} */
      const files = JSON.parse(fs.readFileSync(path.join(RULES_STORE, `${s.rules}.json`), 'utf8'));
      for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(projectDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(projectDir, rel), text);
      }
    } catch { /* snapshot gone: replay without rules */ }
  }
  const ctx = { projectDir, dataDir };
  const session = `replay-${n}`;
  const where = s.folder.slice(0, 40);
  /** @type {Map<string, { name: string, input: Record<string, unknown>, denied: boolean, sub: boolean }>} */
  const tools = new Map();
  let started = false;
  let sawSeen = false;
  let rules = false;
  let turnOpen = false;
  let stopsThisTurn = 0;
  let holdOpen = false;      // a hold that no later Stop has answered yet
  let holdUnsaved = false;   // a hold with no nsit remember after it yet
  let turnToolSent = false;
  let turnNudged = false;
  let turnSaved = false;
  let compactPending = false;
  /** @type {Set<string>} assistant message ids that already ended a response */
  const ended = new Set();

  /** @param {string} event @param {Record<string, unknown>} extra @returns {Promise<HookOut | undefined>} */
  const fire = async (event, extra) => {
    try {
      const input = { hook_event_name: event, session_id: session, cwd: projectDir, ...extra };
      /** @type {HookOut | undefined} */
      let out;
      if (SPAWN) {
        const r = spawnSync(process.execPath, [path.join(PLUGIN, 'hooks', 'hook.mjs')], {
          input: JSON.stringify(input), encoding: 'utf8', timeout: 20000, cwd: projectDir,
          env: { ...ENV, CLAUDE_PROJECT_DIR: projectDir, CLAUDE_PLUGIN_DATA: dataDir },
        });
        if (r.error || /never-say-it-twice hook error/.test(r.stderr ?? '')) throw new Error((r.error?.message ?? r.stderr ?? '').trim().slice(0, 200));
        out = r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') : undefined;
      } else {
        out = await handlers[event](input, ctx);
      }
      return out;
    } catch (e) {
      counts.errors++;
      sample('errors', `${where} ${event}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
      return undefined;
    }
  };
  /** @param {string} event @param {HookOut | undefined} out */
  const signal = (event, out) => {
    const sig = readSignal(event, out);
    counts.contextChars += sig.contextChars;
    if (event === 'SessionStart') counts.sessionStartChars += sig.contextChars;
    return sig;
  };
  const start = async (/** @type {string} */ source) => {
    started = true;
    rules = !!s.rules;
    signal('SessionStart', await fire('SessionStart', { source }));
  };
  /** The end of a response: Stop, with stop_hook_active once a Stop hook already made Claude go on. */
  const stop = async () => {
    counts.stops++;
    const active = stopsThisTurn > 0;
    stopsThisTurn++;
    holdOpen = false;
    const sig = signal('Stop', await fire('Stop', { stop_hook_active: active, last_assistant_message: '' }));
    if (sig.hold) {
      if (turnToolSent) counts.holdsToolSent++; else counts.holds++;
      if (sig.hold === 'rule') counts.holdsRule++; else counts.holdsConflict++;
      holdOpen = true;
      holdUnsaved = true;
      sample('held', `${where}: ${sig.hold}${turnToolSent ? ' (tool-sent prompt)' : ''}`);
    }
  };
  const endTurn = async () => {
    // a hold that the transcript never answered (it had no hold): Claude Code would fire Stop
    // again with stop_hook_active once Claude answered it
    if (turnOpen && holdOpen) await fire('Stop', { stop_hook_active: true, last_assistant_message: '' });
    if (turnOpen && !turnToolSent && turnSaved) { counts.typedSaved++; if (turnNudged) counts.typedNudgedSaved++; }
    turnOpen = false;
    turnNudged = false;
    turnSaved = false;
    holdOpen = false;
    holdUnsaved = false;
    stopsThisTurn = 0;
  };

  for await (const { o, sub } of merged(path.resolve(manifest.root), s)) {
    if (o.uuid) {
      if (seen.has(o.uuid)) {
        if (!sub && promptOf(o)) counts.duplicatePrompts++;
        sawSeen = true;
        continue;
      }
    }
    const content = o.message?.content;
    if (!sub && ((o.type === 'system' && o.subtype === 'compact_boundary') || o.isCompactSummary)) {
      if (started) compactPending = true; // a compaction before the first new prompt is part of a resumed prefix
      if (o.uuid) seen.add(o.uuid);
      continue;
    }

    const prompt = promptOf(o);
    if (prompt) {
      if (o.uuid) seen.add(o.uuid);
      if (sub) { if (started) counts.subagentPrompts++; continue; }
      await endTurn();
      if (!started) await start(sawSeen ? 'resume' : 'startup');
      if (compactPending) {
        compactPending = false;
        counts.compactions++;
        signal('SessionStart', await fire('SessionStart', { source: 'compact' }));
      }
      if (prompt.toolSent) counts.toolSent++; else counts.typed++;
      turnOpen = true;
      turnToolSent = prompt.toolSent;
      const sig = signal('UserPromptSubmit', await fire('UserPromptSubmit', { prompt: prompt.text }));
      if (sig.nudge) {
        const clipText = clip(redact(prompt.text.slice(0, 2000), projectDir).replace(/\s+/g, ' '), 160);
        if (prompt.toolSent) {
          counts.toolSentNudged++;
          if (sig.nudge === 'strong') counts.toolSentStrong++;
          sample('toolSentNudged', `${where} (${sig.nudge}): ${clipText}`);
        } else {
          turnNudged = true;
          counts.typedNudged++;
          if (sig.nudge === 'strong') { counts.typedStrong++; sample('strong', `${where}: ${clipText}`); }
          else { counts.typedWeak++; sample('weak', `${where}: ${clipText}`); }
        }
      }
      continue;
    }
    if (!started) continue; // nothing before the first new prompt was ever replayed
    if (o.uuid) seen.add(o.uuid);

    if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type !== 'tool_use' || !b.id || !b.name || tools.has(b.id)) continue;
        const input = /** @type {Record<string, unknown>} */ (remap(b.input ?? {}, s.projectRoot, projectDir));
        if (sub) counts.subagentToolCalls++; else counts.toolCalls++;
        const sig = signal('PreToolUse', await fire('PreToolUse', { tool_name: b.name, tool_input: input, tool_use_id: b.id }));
        if (sig.deny) {
          if (sub) counts.subagentDenied++; else if (sig.deny === 'secret') counts.deniedSecret++; else counts.deniedGuard++;
          sample('denied', `${where}${sub ? ' (subagent)' : ''}: ${sig.deny} ${b.name}`);
        }
        if (sig.warn) { if (sub) counts.subagentWarned++; else counts.warned++; sample('warned', `${where}${sub ? ' (subagent)' : ''}: ${b.name}`); }
        tools.set(b.id, { name: b.name, input, denied: !!sig.deny, sub });
      }
      // the end of a response, once per message (a message is written one block per line)
      const reason = o.message?.stop_reason;
      if (!sub && turnOpen && (reason === 'end_turn' || reason === 'stop_sequence') && !ended.has(o.message?.id ?? o.uuid ?? '')) {
        ended.add(o.message?.id ?? o.uuid ?? '');
        await stop();
      }
      continue;
    }
    if (o.type !== 'user' || !Array.isArray(content)) continue;
    for (const r of content) {
      if (r?.type !== 'tool_result') continue;
      const tool = tools.get(r.tool_use_id ?? '');
      if (!tool || tool.denied) continue; // a call the replayed plugin denied would never have run
      tools.delete(r.tool_use_id ?? '');
      const text = textOf(r.content).slice(0, 4000);
      const command = tool.name === 'Bash' && typeof tool.input.command === 'string' ? tool.input.command : '';
      if (tool.name === 'Bash') { if (tool.sub) counts.subagentBash++; else counts.bash++; }
      if (r.is_error && neverRan(text)) { if (tool.name === 'Bash' && !tool.sub) counts.bashNeverRan++; continue; }
      if (r.is_error) {
        if (tool.name === 'Bash') { if (tool.sub) counts.subagentBashFailed++; else counts.bashFailed++; }
        else if (!tool.sub) counts.otherFailed++;
        const sig = signal('PostToolUseFailure', await fire('PostToolUseFailure', { tool_name: tool.name, tool_input: tool.input, tool_use_id: r.tool_use_id, error: text }));
        if (sig.steer) {
          if (tool.sub) counts.subagentSteers++; else if (tool.name === 'Bash') counts.steersBash++; else counts.steersOther++;
          sample('steered', `${where}${tool.sub ? ' (subagent)' : ''}: ${tool.name}`);
        }
      } else {
        const out = await fire('PostToolUse', { tool_name: tool.name, tool_input: tool.input, tool_use_id: r.tool_use_id, tool_response: { stdout: text, stderr: '', interrupted: false, isImage: false } });
        const sig = signal('PostToolUse', out);
        if (sig.lesson) {
          if (tool.sub) counts.subagentLessons++; else counts.lessons++;
          // the plugin's own text, already redacted by it
          sample('lessons', `${where}${tool.sub ? ' (subagent)' : ''}: ${clip((out?.hookSpecificOutput?.additionalContext ?? '').replace(/\s+/g, ' '), 400)}`);
        }
      }
      if (command && runsNsitRemember(command)) {
        turnSaved = true;
        if (holdUnsaved) { counts.holdsClearedBySave++; holdUnsaved = false; }
      }
    }
  }
  if (started) {
    await endTurn();
    await fire('SessionEnd', { reason: 'other' });
    counts.sessions++;
    if (rules) counts.sessionsWithRules++;
    counts.subagentFiles += s.subagents.length;
  } else if (sawSeen) {
    counts.sessionsDuplicate++;
  } else {
    counts.sessionsEmpty++;
  }
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
}

const t0 = Date.now();
for (let i = 0; i < manifest.sessions.length; i++) {
  await replay(manifest.sessions[i], i);
  if (process.stderr.isTTY && (i + 1) % 10 === 0) process.stderr.write(`\r${i + 1}/${manifest.sessions.length} sessions`);
}
if (process.stderr.isTTY) process.stderr.write('\n');
const seconds = Math.round((Date.now() - t0) / 1000);

const rates = ratesOf(counts);
const folders = new Set(manifest.sessions.map((s) => s.folder)).size;
const result = {
  label: LABEL, plugin: PLUGIN, generated: new Date().toISOString(), seconds, mode: SPAWN ? 'spawn' : 'in-process',
  input: MANIFEST_FILE ? `manifest from ${MANIFEST_FILE}` : Number.isFinite(LIMIT) ? `sample of ${LIMIT}, seed ${SEED}` : 'all sessions',
  counts, rates, manifest,
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify(result, null, 1) + '\n');
fs.writeFileSync(path.join(OUT, `${LABEL}.samples.json`), JSON.stringify(samples, null, 1) + '\n');

const rows = rowsOf(counts, rates);
/** @param {string[]} xs @returns {string[]} evenly spread picks, so one long session does not fill the list */
const spread = (xs) => (xs.length <= SAMPLES ? xs : Array.from({ length: SAMPLES }, (_, i) => xs[Math.floor((i * xs.length) / SAMPLES)]));
const summary = `${counts.sessions} sessions from ${folders} project folders (${counts.sessionsDuplicate} skipped as already replayed, ${counts.sessionsEmpty} with no prompt), ${counts.typed} typed prompts, ${counts.toolSent} tool-sent prompts (${counts.duplicatePrompts} duplicate prompt lines skipped), ${counts.toolCalls} tool calls, ${counts.bash} Bash (${counts.bashFailed} failed, ${counts.bashNeverRan} never ran), ${counts.typedSaved} typed turns with a real nsit remember, ${counts.stops} Stops, ${counts.compactions} compactions, ${counts.subagentFiles} subagent transcripts (${counts.subagentToolCalls} tool calls, ${counts.subagentBashFailed} failed Bash, ${counts.subagentPrompts} prompts not replayed), ${counts.sessionsWithRules} sessions with project rule files. ${counts.errors} hook errors. ${result.mode}, ${seconds} s.`;
const md = [
  `# Noise replay: ${LABEL}`,
  '',
  `Plugin: \`${PLUGIN}\`. Input: ${result.input}.`,
  '',
  summary,
  '',
  'No memories exist in the replay, so every signal is the plugin reacting to prompts and commands alone. Counts come from what the hook handlers returned.',
  '',
  '| what | count | rate | per |',
  '|---|---|---|---|',
  ...rows.map(([k, c, r, u]) => `| ${k.trim()} | ${c} | ${r} | ${u.replace(/^\//, '')} |`),
  '',
  ...Object.entries(samples).filter(([, v]) => v.length).flatMap(([k, v]) => [`## ${k} (${v.length >= 2000 ? '2000+' : v.length}, ${Math.min(SAMPLES, v.length)} shown)`, '', ...spread(v).map((x) => `- ${x.replace(/\s+/g, ' ').slice(0, 300)}`), '']),
].join('\n');
fs.writeFileSync(path.join(OUT, `${LABEL}.md`), md);

console.log(rows.map(([k, c, r, u]) => `${k.padEnd(46)} ${String(c).padStart(7)}   ${String(r).padStart(7)} ${u}`).join('\n'));
console.log(summary);
console.log(`report: ${path.join(OUT, `${LABEL}.md`)}`);
if (COMPARE.length === 1) process.exitCode = compare(loadReport(COMPARE[0]), result);
