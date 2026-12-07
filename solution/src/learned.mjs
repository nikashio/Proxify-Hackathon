// @ts-check
// What failures teach across sessions (docs/CONTRACT.md section 3, PostToolUse and
// PostToolUseFailure). Two local files, both in the local tier's folder (the main
// checkout for a linked worktree, excluded from git):
//
// - `lessons.jsonl`: lesson candidates the hook writes itself when a failed command is
//   followed by a changed one that works. One line per pair of command shapes.
// - `failures.jsonl`: one signature per real failure (tool, shape, error hash), appended.
//
// Neither holds free text from a command or an error. A command SHAPE keeps only words that
// cannot be a secret: the program name, at most one plain lowercase subcommand (a script or
// module name after a known runner) and flag names without values. An ERROR is kept only as
// the first 12 hex characters of the SHA-256 of its normalised first line. A finished shape
// still goes through the secret detection before it is written. Nothing here calls a model
// or the network, and every reader skips lines it does not know (older formats included).

import fs from 'node:fs';
import path from 'node:path';
import { tierPath, ensureLocalExcluded, writeAtomic } from './store.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { parseCommand, commandHeads } from './shell.mjs';
import { stripHeredocs } from './text.mjs';
import { readHistory } from './history.mjs';
import { proposalId } from './proposals.mjs';

export const LESSONS_FILE = 'lessons.jsonl';
export const FAILURES_FILE = 'failures.jsonl';
/** A candidate or a failure not seen for this long no longer counts and is dropped on the next write. */
export const LEARNED_MAX_DAYS = 30;
/** Lesson candidates kept, newest first. */
const MAX_LESSONS = 100;
/** Above this size failures.jsonl keeps only its newest half. */
export const FAILURES_MAX_BYTES = 64 * 1024;
/** Sessions remembered per candidate. */
const MAX_SESSIONS = 10;
/** Format of the lines written now; a line without it (an older format that kept error words) is ignored. */
const FORMAT = 2;
const SHAPE_MAX = 80;
/** A longer command gives no shape: a cut could leave half a word that looks like a name. */
const COMMAND_MAX = 2000;
const KEY_MAX = 60;
/** Fewest plain words an error line needs to count as a signature. */
const KEY_MIN_WORDS = 3;
/** An error as stored: the first 12 hex characters of a SHA-256. */
const ERROR_HASH = /^[0-9a-f]{12}$/;
/** Earlier sessions a failure needs before it is called a repeat (still failing in each). */
export const REPEAT_SESSIONS = 2;
/** Longest proposal text: it must fit a history detail (160) with its `seen in NN sessions: "` prefix and closing quote. */
const PROPOSAL_TEXT_MAX = 134;

/**
 * @typedef {object} LessonCandidate
 * @property {string} t         ISO time it was last seen
 * @property {string} failed    shape of the command that failed
 * @property {string} worked    shape of the changed command that worked
 * @property {string} error     error hash of the failure, '' when the error had none
 * @property {string[]} sessions short session ids it was seen in, oldest first
 */

/**
 * @typedef {object} FailureSignature
 * @property {string} t
 * @property {string} session  short session id
 * @property {string} tool
 * @property {string} shape
 * @property {string} error    error hash
 */

/** Words commandHeads reports in front of the program that are wrappers, not runners. */
const WRAPPER_HEADS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'exec', 'timeout']);
/** Parts that move around or print: never the work, so never part of a shape. */
const NOT_THE_WORK = new Set(['cd', 'pushd', 'popd', 'echo', 'printf', 'pwd', 'sleep', 'export', 'source', '.', 'true', 'false', ':', 'set', 'unset', 'clear', 'date']);
/** Programs behind a pipe that only shape the output. */
const OUTPUT_FILTERS = new Set(['head', 'tail', 'cut', 'wc', 'sort', 'uniq', 'tee', 'less', 'more', 'column', 'nl', 'tr', 'fold', 'grep', 'rg', 'jq']);
const PROGRAM = /^[A-Za-z][A-Za-z0-9._+-]{0,30}$/;
/** The one subcommand word: lowercase letters and hyphens only. */
const SUBCOMMAND = /^[a-z][a-z-]{1,19}$/;
/** A script, binary, module or target name after a known runner. */
const NAME = /^[A-Za-z][A-Za-z0-9:._-]{0,30}$/;
const SHORT_FLAG = /^-[A-Za-z]{1,3}$/;
const LONG_FLAG = /^--[a-z][a-z0-9-]{0,30}$/;
const MAX_FLAGS = 6;
/** A program run from a script file (`deploy.sh`): its first word is an argument, not a subcommand. */
const SCRIPT_FILE = /\.[A-Za-z]+$/;
/** Programs whose first word is a target or task name, which may hold digits, `:`, `_` or `.`. */
const NAMED_FIRST = new Set(['make', 'cargo', 'go', 'dotnet', 'gradle', 'gradlew', 'mvn', 'mvnw', 'rake', 'just', 'task']);
/** Runners whose first plain word is the binary they run. */
const BIN_FIRST = new Set(['npx', 'pnpx', 'bunx', 'uvx']);

/**
 * What the word after `<program> <first word>` is: a script name (nothing after it but flags),
 * a binary (shaped as its own program, one level), or a subcommand.
 * @type {Record<string, Record<string, 'script' | 'bin' | 'sub'>>}
 */
const RUNNER_FORMS = {
  npm: { run: 'script', exec: 'bin' },
  pnpm: { run: 'script', exec: 'bin' },
  yarn: { run: 'script', exec: 'bin' },
  bun: { run: 'script', exec: 'bin' },
  poetry: { run: 'bin' },
  uv: { run: 'bin' },
  pipenv: { run: 'bin' },
  hatch: { run: 'bin' },
  pdm: { run: 'bin' },
  bundle: { exec: 'bin' },
  docker: { compose: 'sub' },
};

/**
 * A name that could be a random token rather than a word: upper case and digits together, or four digits.
 * @param {string} s
 * @returns {boolean}
 */
function tokenLike(s) {
  return (/[A-Z]/.test(s) && /\d/.test(s)) || /\d\D*\d\D*\d\D*\d/.test(s) || /[A-Z][^A-Z]*[A-Z][^A-Z]*[A-Z][^A-Z]*[A-Z]/.test(s);
}

/**
 * @param {import('./shell.mjs').Word | undefined} w
 * @param {RegExp} re
 * @returns {string | null}
 */
function plainWord(w, re) {
  if (!w || w.quoted || !re.test(w.text) || tokenLike(w.text)) return null;
  return w.text;
}

/**
 * A flag's name without its value, or null when the word is not a plain flag name.
 * @param {import('./shell.mjs').Word} w
 * @returns {string | null}
 */
function flagName(w) {
  if (w.quoted) return null;
  const t = w.text;
  if (t.startsWith('--')) {
    const f = t.replace(/=[\s\S]*$/, '');
    return LONG_FLAG.test(f) ? f : null;
  }
  // `-p` or `-rf`; `-psecret` (a value glued to the flag) is dropped whole
  return SHORT_FLAG.test(t.replace(/=[\s\S]*$/, '')) ? t.replace(/=[\s\S]*$/, '') : null;
}

/**
 * Shape of one program and what follows it: the name, at most one subcommand (or a runner's
 * script, binary, module or target, the binary shaped again one level down) and flag names.
 * @param {import('./shell.mjs').Word[]} words  redirects already removed
 * @param {number} i  index of the program word
 * @param {boolean} nested  a binary a runner runs: no runner form is followed again
 * @param {number} [binAt]  where the runner's binary is, when shell.mjs knows the runner and
 *   its options that take a value (`npx -p pkg tool`, `uv run --with x pytest`, `python -m`); -1 otherwise
 * @returns {string[] | null}
 */
function programShape(words, i, nested, binAt = -1) {
  const prog = words[i];
  if (!prog || prog.quoted) return null;
  const name = prog.text.replace(/^.*\//, '');
  if (!(nested ? NAME : PROGRAM).test(name) || tokenLike(name)) return null;
  const out = [name];
  let flags = 0;
  let sawFlag = false;
  /** a flag came after the word that opened the binary slot: a later word may be its value */
  let flagInSlot = false;
  const python = /^python[0-9.]*$/.test(name);
  /** @type {'first' | 'script' | 'bin' | 'sub' | 'none'} what the next plain word may be */
  let slot = 'first';
  if (nested || SCRIPT_FILE.test(name)) slot = nested && !SCRIPT_FILE.test(name) && !python ? 'first' : 'none';
  else if (python) slot = binAt > i ? 'bin' : 'none';
  else if (BIN_FIRST.has(name)) slot = 'bin';
  for (let k = i + 1; k < words.length; k++) {
    const w = words[k];
    if (w.text === '--' && !w.quoted) { sawFlag = true; flagInSlot = true; continue; }
    if (w.text.startsWith('-') && !w.quoted) {
      sawFlag = true;
      flagInSlot = true;
      const f = flagName(w);
      if (f && !out.includes(f) && flags < MAX_FLAGS) { out.push(f); flags++; }
      continue;
    }
    if (slot === 'first') {
      const word = sawFlag ? null : plainWord(w, NAMED_FIRST.has(name) ? NAME : SUBCOMMAND);
      slot = 'none';
      if (!word) continue;
      out.push(word);
      if (!nested && RUNNER_FORMS[name]?.[word]) { slot = RUNNER_FORMS[name][word]; flagInSlot = false; }
      continue;
    }
    if (slot === 'script' || slot === 'sub') {
      const word = plainWord(w, NAME);
      slot = 'none';
      if (word) out.push(word);
      continue;
    }
    if (slot === 'bin') {
      // a known runner's binary is where shell.mjs says; for another, only a word right after the runner
      if (binAt > i ? k !== binAt : flagInSlot) { if (binAt > i && k < binAt) continue; slot = 'none'; continue; }
      slot = 'none';
      if (!plainWord(w, NAME)) continue;
      const inner = programShape(words, k, true);
      if (!inner) continue;
      for (const part of inner) if (!(part.startsWith('-') && out.includes(part))) out.push(part);
      return out;
    }
    // any other plain word (a value, a path, a second positional) is dropped
  }
  return out;
}

/**
 * Shape of one part of a command, or '' when the part is not the work, or null when it cannot be read.
 * @param {import('./shell.mjs').Word[]} raw
 * @returns {string | null}
 */
function partShape(raw) {
  /** @type {import('./shell.mjs').Word[]} */
  const words = [];
  for (let k = 0; k < raw.length; k++) {
    if (raw[k].op) { k++; continue; } // a redirect and its target
    words.push(raw[k]);
  }
  const { heads, program } = commandHeads(words);
  // a runner in front (npx, uv run, python -m) is where the shape starts; wrappers are skipped
  let start = program;
  for (const h of heads) if (!WRAPPER_HEADS.has(words[h].text)) { start = h; break; }
  if (start === -1) return '';
  if (!words[start].quoted && NOT_THE_WORK.has(words[start].text.replace(/^.*\//, ''))) return '';
  const shape = programShape(words, start, false, program > start ? program : -1);
  return shape ? shape.join(' ') : null;
}

/**
 * Shape of a Bash command: for each part that does the work (at most three, joined with
 * ` && `), the program, at most one subcommand (or a known runner's script, binary or module)
 * and flag names. Pure: no file, no git, no redaction; null when it cannot be built safely
 * or says nothing (only `cd`, `echo` ...). Before it is written it goes through `storable`.
 * @param {string} command
 * @returns {string | null}
 */
export function commandShape(command) {
  if (!command || typeof command !== 'string' || command.length > COMMAND_MAX) return null;
  try {
    const parsed = parseCommand(stripHeredocs(command));
    /** @type {string[]} */
    const shapes = [];
    let afterPipe = false;
    for (const part of parsed.parts) {
      const s = partShape(part.words);
      if (s === null) return null;
      if (s && !(afterPipe && OUTPUT_FILTERS.has(s.split(' ')[0]))) shapes.push(s);
      afterPipe = part.sep === '|';
    }
    if (!shapes.length || shapes.length > 3) return null;
    const shape = shapes.join(' && ');
    return shape.length <= SHAPE_MAX ? shape : null;
  } catch {
    return null;
  }
}

/**
 * The last gate before a shape is written: no secret pattern, no project env value, no
 * redaction marker, and nothing the command's own secrets would redact.
 * @param {string} text
 * @param {string} projectDir
 * @param {string} [source]  the command the text was built from
 * @returns {boolean}
 */
function storable(text, projectDir, source = '') {
  if (!text) return true;
  return !/redacted/i.test(text) && !findSecrets(text, projectDir).length && redact(text, projectDir, source.slice(0, COMMAND_MAX)) === text;
}

/**
 * Hash of an error: its first meaningful line, with numbers, paths, URLs, hex, quoted
 * strings and anything that is not a plain word stripped, lower-cased and clipped at a word
 * to about 60 characters; then the first 12 hex characters of its SHA-256. Null when no line
 * gives at least three words. The words themselves are never kept.
 * @param {string} error  the raw error
 * @returns {Promise<string | null>}
 */
export async function errorKey(error) {
  const key = errorWords(error);
  if (!key) return null;
  const { createHash } = await import('node:crypto'); // loaded here only: it adds 10 ms to every hook otherwise
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

/**
 * The normalised words an error hash is made from, or null.
 * @param {string} error
 * @returns {string | null}
 */
function errorWords(error) {
  if (!error || typeof error !== 'string') return null;
  for (const line of error.slice(0, 2000).split(/\r?\n/).slice(0, 12)) {
    if (/^\s*Exit code \d+\s*$/i.test(line)) continue;
    const cleaned = line
      .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*/g, ' ')
      // a quote opens only where no letter or digit stands before it: `can't` is one word
      .replace(/(?<![A-Za-z0-9])(?:"[^"]*"|'[^']*'|`[^`]*`)/g, ' ')
      .replace(/\S*[/\\]\S*/g, ' ')
      .replace(/\b0x[0-9a-f]+\b/gi, ' ');
    /** @type {string[]} */
    const words = [];
    for (const raw of cleaned.split(/\s+/)) {
      const w = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toLowerCase(); // a word with a digit in it is dropped whole
      if (w && w.length <= 24 && /^[a-z][a-z'_-]*$/.test(w)) words.push(w);
    }
    if (words.length < KEY_MIN_WORDS) continue;
    let key = '';
    for (const w of words) {
      if (key && key.length + 1 + w.length > KEY_MAX) break;
      key = key ? `${key} ${w}` : w;
    }
    return key;
  }
  return null;
}

/**
 * Shape of a tool call for a failure signature: the Bash command's shape; for the Agent
 * (or older Task) tool its name plus `subagent_type`; an MCP tool's own name. Nothing from
 * a prompt or a description. Null for any other tool (file tools fail per path, and a
 * shape without the path means nothing). Pure: safe to call on every PreToolUse.
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @returns {string | null}
 */
export function toolShape(tool, ti) {
  if (tool === 'Bash') return typeof ti.command === 'string' ? commandShape(ti.command) : null;
  if (tool === 'Agent' || tool === 'Task') {
    const type = typeof ti.subagent_type === 'string' ? ti.subagent_type.trim() : '';
    return /^[A-Za-z][A-Za-z0-9:_.-]{0,39}$/.test(type) && !tokenLike(type) ? `${tool} ${type}` : tool;
  }
  if (/^mcp__[A-Za-z0-9_-]{1,80}$/.test(tool)) return tool;
  return null;
}

/**
 * The text a tool's shape was built from, for the last gate (`storable`).
 * @param {import('./types.mjs').ToolInput} ti
 * @returns {string}
 */
export function shapeSource(ti) {
  return typeof ti.command === 'string' ? ti.command : typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
}

/**
 * @param {string} projectDir
 * @param {string} name
 * @returns {string}
 */
function filePath(projectDir, name) {
  return path.join(tierPath(projectDir, 'local'), name);
}

/**
 * Lines of a JSONL file, parsed; missing file or bad lines give fewer entries, never an error.
 * @param {string} file
 * @returns {Record<string, unknown>[]}
 */
function readJsonl(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  /** @type {Record<string, unknown>[]} */
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
    } catch { /* skip */ }
  }
  return out;
}

/**
 * @param {string} t
 * @param {number} now
 * @returns {boolean}
 */
function recent(t, now) {
  const at = Date.parse(t);
  return !Number.isNaN(at) && now - at <= LEARNED_MAX_DAYS * 86400000;
}

/**
 * Lesson candidates seen in the last 30 days, in the current format only.
 * @param {string} projectDir
 * @param {number} [now]
 * @returns {LessonCandidate[]}
 */
export function readLessons(projectDir, now = Date.now()) {
  /** @type {LessonCandidate[]} */
  const out = [];
  for (const v of readJsonl(filePath(projectDir, LESSONS_FILE))) {
    const { t, failed, worked, error, sessions } = v;
    if (v.v !== FORMAT || typeof t !== 'string' || typeof failed !== 'string' || typeof worked !== 'string' || !recent(t, now)) continue;
    if (error !== '' && !(typeof error === 'string' && ERROR_HASH.test(error))) continue;
    const ids = Array.isArray(sessions) ? sessions.filter((s) => typeof s === 'string') : [];
    out.push({ t, failed, worked, error, sessions: ids });
  }
  return out;
}

/**
 * Record one fail-then-changed-success pair as a candidate (new, or seen again). The file is
 * rewritten atomically, without candidates older than 30 days or in an older format, newest
 * MAX_LESSONS kept. Returns the candidate as stored, or null when nothing was written. Never throws.
 * @param {string} projectDir
 * @param {{ failed: string, worked: string, error: string }} pair  shapes and error hash
 * @param {string} session  short session id
 * @param {string} [source]  the two commands, for the last gate
 * @returns {LessonCandidate | null}
 */
export function recordLesson(projectDir, pair, session, source = '') {
  try {
    if (!pair.failed || !pair.worked || pair.failed === pair.worked) return null;
    if (pair.error && !ERROR_HASH.test(pair.error)) return null;
    if (![pair.failed, pair.worked].every((s) => storable(s, projectDir, source))) return null;
    const now = Date.now();
    const all = readLessons(projectDir, now);
    const t = new Date(now).toISOString();
    let c = all.find((x) => x.failed === pair.failed && x.worked === pair.worked);
    if (c) {
      c.t = t;
      if (pair.error) c.error = pair.error;
      if (!c.sessions.includes(session)) c.sessions = [...c.sessions, session].slice(-MAX_SESSIONS);
    } else {
      c = { t, failed: pair.failed, worked: pair.worked, error: pair.error, sessions: [session] };
      all.push(c);
    }
    const kept = all.sort((a, b) => b.t.localeCompare(a.t)).slice(0, MAX_LESSONS);
    const file = filePath(projectDir, LESSONS_FILE);
    const existed = fs.existsSync(file);
    writeAtomic(file, kept.map((x) => JSON.stringify({ ...x, v: FORMAT })).join('\n') + '\n');
    if (!existed) ensureLocalExcluded(projectDir);
    return c;
  } catch {
    return null;
  }
}

/**
 * Lines of failures.jsonl: the signatures still counting, and how many lines the file holds.
 * @param {string} projectDir
 * @param {number} now
 * @returns {{ sigs: FailureSignature[], lines: number }}
 */
function loadFailures(projectDir, now) {
  /** @type {FailureSignature[]} */
  const sigs = [];
  let lines = 0;
  for (const v of readJsonl(filePath(projectDir, FAILURES_FILE))) {
    lines++;
    const { t, session, tool, shape, error } = v;
    if (v.v !== FORMAT || typeof t !== 'string' || typeof session !== 'string' || typeof tool !== 'string' || typeof shape !== 'string' || typeof error !== 'string' || !ERROR_HASH.test(error) || !recent(t, now)) continue;
    sigs.push({ t, session, tool, shape, error });
  }
  return { sigs, lines };
}

/**
 * Failure signatures seen in the last 30 days, in the current format only.
 * @param {string} projectDir
 * @param {number} [now]
 * @returns {FailureSignature[]}
 */
export function readFailures(projectDir, now = Date.now()) {
  return loadFailures(projectDir, now).sigs;
}

/**
 * Rewrite failures.jsonl atomically with these signatures only.
 * @param {string} projectDir
 * @param {FailureSignature[]} sigs
 * @returns {void}
 */
function writeFailures(projectDir, sigs) {
  writeAtomic(filePath(projectDir, FAILURES_FILE), sigs.map((x) => JSON.stringify({ ...x, v: FORMAT }) + '\n').join(''));
}

/**
 * Append one failure signature (one write call); above FAILURES_MAX_BYTES keep the newest
 * half, and a file still holding lines of an older format is rewritten without them. Never throws.
 * @param {string} projectDir
 * @param {FailureSignature} sig
 * @param {string} [source]  the text the shape was built from, for the last gate
 * @returns {void}
 */
export function recordFailure(projectDir, sig, source = '') {
  try {
    if (!ERROR_HASH.test(sig.error) || ![sig.tool, sig.shape].every((s) => storable(s, projectDir, source))) return;
    const file = filePath(projectDir, FAILURES_FILE);
    const existed = fs.existsSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!existed) ensureLocalExcluded(projectDir);
    // a last line cut short (a crash mid-write) must not swallow this one
    const torn = existed && !fs.readFileSync(file, 'utf8').endsWith('\n') && fs.statSync(file).size > 0;
    fs.appendFileSync(file, (torn ? '\n' : '') + JSON.stringify({ ...sig, v: FORMAT }) + '\n');
    const { sigs, lines } = loadFailures(projectDir, Date.now());
    if (fs.statSync(file).size > FAILURES_MAX_BYTES) writeFailures(projectDir, sigs.slice(Math.floor(sigs.length / 2)));
    else if (sigs.length < lines) writeFailures(projectDir, sigs);
  } catch {
    // best effort, like the history
  }
}

/**
 * The command works here now: drop every recorded failure of this tool and shape, in all
 * sessions. Reads nothing when there is no failures file. Never throws.
 * @param {string} projectDir
 * @param {string} tool
 * @param {string} shape
 * @returns {void}
 */
export function forgetFailures(projectDir, tool, shape) {
  try {
    if (!fs.existsSync(filePath(projectDir, FAILURES_FILE))) return;
    const { sigs, lines } = loadFailures(projectDir, Date.now());
    const kept = sigs.filter((f) => f.tool !== tool || f.shape !== shape);
    if (kept.length < lines) writeFailures(projectDir, kept);
  } catch {
    // best effort
  }
}

/**
 * Either learned file exists: checked before anything else is read on PreToolUse.
 * @param {string} projectDir
 * @returns {boolean}
 */
export function hasLearned(projectDir) {
  return fs.existsSync(filePath(projectDir, LESSONS_FILE)) || fs.existsSync(filePath(projectDir, FAILURES_FILE));
}

/**
 * Earlier sessions (not `session`) in which this tool and shape failed, grouped by error hash.
 * A success of the shape removes its failures (`forgetFailures`), so every session counted
 * here ended with it still failing.
 * @param {FailureSignature[]} all
 * @param {string} tool
 * @param {string} shape
 * @param {string} session
 * @returns {Map<string, { sessions: Set<string>, last: string }>}
 */
export function earlierFailures(all, tool, shape, session) {
  /** @type {Map<string, { sessions: Set<string>, last: string }>} */
  const byKey = new Map();
  for (const f of all) {
    if (f.tool !== tool || f.shape !== shape || f.session === session) continue;
    const g = byKey.get(f.error) ?? { sessions: new Set(), last: f.t };
    g.sessions.add(f.session);
    if (f.t > g.last) g.last = f.t;
    byKey.set(f.error, g);
  }
  return byKey;
}

/**
 * The error hash that failed in the most earlier sessions, when that is at least REPEAT_SESSIONS.
 * @param {Map<string, { sessions: Set<string>, last: string }>} byKey
 * @returns {{ error: string, n: number, last: string } | null}
 */
export function repeatedFailure(byKey) {
  /** @type {{ error: string, n: number, last: string } | null} */
  let worst = null;
  for (const [error, g] of byKey) {
    if (g.sessions.size >= REPEAT_SESSIONS && (!worst || g.sessions.size > worst.n)) worst = { error, n: g.sessions.size, last: g.last };
  }
  return worst;
}

/**
 * Text of the proposal for a lesson candidate seen in two sessions, or null when it would not fit.
 * @param {LessonCandidate} c
 * @returns {string | null}
 */
export function lessonProposalText(c) {
  const text = `Run \`${c.worked}\` instead of \`${c.failed}\` here.`;
  return text.length <= PROPOSAL_TEXT_MAX ? text : null;
}

/**
 * Text of the proposal for a failure seen again in later sessions, or null when it would not fit.
 * @param {string} shape
 * @returns {string | null}
 */
export function failureProposalText(shape) {
  const text = `Do not retry \`${shape}\` unchanged: it keeps failing here with the same error.`;
  return text.length <= PROPOSAL_TEXT_MAX ? text : null;
}

/**
 * Proposal ids already queued (`suggested`) and already settled (accepted or dismissed), from
 * the history. Read only when a candidate or a signature matched, never on every call.
 * @param {string} projectDir
 * @returns {{ queued: Set<string>, settled: Set<string> }}
 */
export function proposalState(projectDir) {
  /** @type {Set<string>} */
  const queued = new Set();
  /** @type {Set<string>} */
  const settled = new Set();
  for (const e of readHistory(projectDir)) {
    if (!Array.isArray(e.ids)) continue;
    const into = e.type === 'suggested' ? queued : e.type === 'accepted' || e.type === 'dismissed' ? settled : null;
    if (into) for (const id of e.ids) if (typeof id === 'string') into.add(id);
  }
  return { queued, settled };
}

/**
 * The history detail of a learned proposal (proposals.mjs reads it back as a `suggested` entry).
 * @param {string} text
 * @param {number} sessions
 * @returns {{ id: string, detail: string }}
 */
export function learnedSuggestion(text, sessions) {
  return { id: proposalId(text), detail: `seen in ${sessions} sessions: "${text}"` };
}

/**
 * Short stable key for the once-per-session shown list (FNV-1a), prefixed by what it is.
 * A memory id never holds a colon, so these never collide with one.
 * @param {'lesson' | 'failed'} kind
 * @param {string[]} parts
 * @returns {string}
 */
export function learnedKey(kind, parts) {
  const text = parts.join('\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${kind}:${h.toString(16)}`;
}

/**
 * YYYY-MM-DD of an ISO time (UTC, as stored).
 * @param {string} t
 * @returns {string}
 */
export function day(t) {
  return t.slice(0, 10);
}
