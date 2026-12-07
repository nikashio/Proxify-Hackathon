// @ts-check
// What failures teach across sessions (docs/CONTRACT.md section 3, PostToolUse and
// PostToolUseFailure). Two local files, both in the local tier's folder (the main
// checkout for a linked worktree, excluded from git):
//
// - `lessons.jsonl`: lesson candidates the hook writes itself when a failed command is
//   followed by a changed one that works. One line per pair of command shapes.
// - `failures.jsonl`: one signature per real failure (tool, shape, error key), appended.
//
// Neither holds a command or an error as typed: a command SHAPE is the program, up to two
// subcommand words and flag names only (no values, paths, quoted strings, env values or
// URLs), and an ERROR KEY is the plain words of the first meaningful error line. Both are
// built from text that was already redacted, and dropped when a secret pattern survives.
// Nothing here calls a model or the network, and every reader skips lines it does not know.

import fs from 'node:fs';
import path from 'node:path';
import { tierPath, ensureLocalExcluded, writeAtomic } from './store.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { parseCommand } from './shell.mjs';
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
const SHAPE_MAX = 80;
const KEY_MAX = 60;
/** Fewest plain words an error key needs to count as a signature. */
const KEY_MIN_WORDS = 3;
/** Longest proposal text: it must fit a history detail (160) with its `seen in NN sessions: "` prefix and closing quote. */
const PROPOSAL_TEXT_MAX = 134;

/**
 * @typedef {object} LessonCandidate
 * @property {string} t         ISO time it was last seen
 * @property {string} failed    shape of the command that failed
 * @property {string} worked    shape of the changed command that worked
 * @property {string} error     error key of the failure, '' when the error had none
 * @property {string[]} sessions short session ids it was seen in, oldest first
 */

/**
 * @typedef {object} FailureSignature
 * @property {string} t
 * @property {string} session  short session id
 * @property {string} tool
 * @property {string} shape
 * @property {string} error    error key
 */

const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'exec']);
/** Parts that move around or print: never the work, so never part of a shape. */
const NOT_THE_WORK = new Set(['cd', 'pushd', 'popd', 'echo', 'printf', 'pwd', 'sleep', 'export', 'source', '.', 'true', 'false', ':', 'set', 'unset', 'clear', 'date']);
/** Programs behind a pipe that only shape the output. */
const OUTPUT_FILTERS = new Set(['head', 'tail', 'cut', 'wc', 'sort', 'uniq', 'tee', 'less', 'more', 'column', 'nl', 'tr', 'fold', 'grep', 'rg', 'jq']);
const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
const SUBCOMMAND = /^[a-z][a-z0-9:_-]{0,30}$/;
/** `--long-name` or a short cluster of up to three letters (`-k`, `-rf`): never `-pVALUE`. */
const FLAG = /^(?:--[A-Za-z][A-Za-z0-9-]{0,30}|-[A-Za-z]{1,3})$/;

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
  let i = 0;
  for (;;) {
    const w = words[i];
    if (!w) return '';
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) { i++; continue; }
    if (w.text === 'timeout') {
      i++;
      while (words[i] && words[i].text.startsWith('-')) i += /^-[sk]$/.test(words[i].text) ? 2 : 1;
      if (words[i] && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i].text)) i++;
      continue;
    }
    if (WRAPPERS.has(w.text)) {
      i++;
      while (words[i] && words[i].text.startsWith('-')) i++;
      continue;
    }
    break;
  }
  const prog = words[i];
  if (prog.quoted) return null;
  const name = prog.text.replace(/^.*\//, '');
  if (!PROGRAM.test(name)) return null;
  if (NOT_THE_WORK.has(name)) return '';
  const out = [name];
  let subs = 0;
  let flags = 0;
  let positional = false;
  for (const w of words.slice(i + 1)) {
    const t = w.text;
    if (t === '--') { positional = true; continue; }
    if (t.startsWith('-') && !w.quoted) {
      positional = true;
      const flag = t.replace(/=[\s\S]*$/, '');
      if (FLAG.test(flag) && !out.includes(flag) && flags < 6) { out.push(flag); flags++; }
      continue;
    }
    if (!positional && !w.quoted && subs < 2 && SUBCOMMAND.test(t)) { out.push(t); subs++; continue; }
    positional = true; // a path, a value or a quoted string: what follows is never a subcommand
  }
  return out.join(' ');
}

/**
 * Shape of a Bash command: program, up to two subcommand words and flag names, for each
 * part that does the work (at most three, joined with ` && `). Null when it cannot be built
 * safely or says nothing (only `cd`, `echo` ...).
 * @param {string} command  already redacted
 * @param {string} projectDir
 * @returns {string | null}
 */
export function commandShape(command, projectDir) {
  if (!command || typeof command !== 'string') return null;
  try {
    const parsed = parseCommand(stripHeredocs(command.length > 2000 ? command.slice(0, 2000) : command));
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
    return shape.length <= SHAPE_MAX && safe(shape, projectDir) ? shape : null;
  } catch {
    return null;
  }
}

/**
 * No secret pattern and no redaction marker in a text about to be stored.
 * @param {string} text
 * @param {string} projectDir
 * @returns {boolean}
 */
function safe(text, projectDir) {
  return !/redacted/i.test(text) && !findSecrets(text, projectDir).length;
}

/**
 * Normalised key of an error: the plain words of its first meaningful line, with numbers,
 * paths, URLs, hex, quoted strings and anything that is not a plain word stripped, lower-cased
 * and clipped to about 60 characters at a word. Null when no line gives at least three words.
 * @param {string} error   the raw error
 * @param {string} projectDir
 * @param {string} [command]  the command, so a secret it carries is removed from the error too
 * @returns {string | null}
 */
export function errorKey(error, projectDir, command = '') {
  if (!error || typeof error !== 'string') return null;
  const text = redact(error.slice(0, 2000), projectDir, command.slice(0, 1500));
  for (const line of text.split(/\r?\n/).slice(0, 12)) {
    if (/^\s*Exit code \d+\s*$/i.test(line)) continue;
    const cleaned = line
      .replace(/\[redacted\]/gi, ' ')
      .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*/g, ' ')
      .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ' ')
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
    return safe(key, projectDir) ? key : null;
  }
  return null;
}

/**
 * Shape of a tool call for a failure signature: the Bash command's shape; for the Agent
 * (or older Task) tool its name plus `subagent_type`; an MCP tool's own name. Nothing from
 * a prompt or a description. Null for any other tool (file tools fail per path, and a
 * shape without the path means nothing).
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @param {string} projectDir
 * @returns {string | null}
 */
export function toolShape(tool, ti, projectDir) {
  if (tool === 'Bash') return typeof ti.command === 'string' ? commandShape(redact(ti.command.slice(0, 2000), projectDir), projectDir) : null;
  if (tool === 'Agent' || tool === 'Task') {
    const type = typeof ti.subagent_type === 'string' ? ti.subagent_type.trim() : '';
    return /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,39}$/.test(type) && safe(type, projectDir) ? `${tool} ${type}` : tool;
  }
  if (/^mcp__[A-Za-z0-9_-]{1,80}$/.test(tool)) return tool;
  return null;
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
 * Lesson candidates seen in the last 30 days.
 * @param {string} projectDir
 * @param {number} [now]
 * @returns {LessonCandidate[]}
 */
export function readLessons(projectDir, now = Date.now()) {
  /** @type {LessonCandidate[]} */
  const out = [];
  for (const v of readJsonl(filePath(projectDir, LESSONS_FILE))) {
    const { t, failed, worked, error, sessions } = v;
    if (typeof t !== 'string' || typeof failed !== 'string' || typeof worked !== 'string' || !recent(t, now)) continue;
    const ids = Array.isArray(sessions) ? sessions.filter((s) => typeof s === 'string') : [];
    out.push({ t, failed, worked, error: typeof error === 'string' ? error : '', sessions: ids });
  }
  return out;
}

/**
 * Record one fail-then-changed-success pair as a candidate (new, or seen again). The file is
 * rewritten atomically, without candidates older than 30 days, newest MAX_LESSONS kept.
 * Returns the candidate as stored, or null when nothing was written. Never throws.
 * @param {string} projectDir
 * @param {{ failed: string, worked: string, error: string }} pair  shapes and error key
 * @param {string} session  short session id
 * @returns {LessonCandidate | null}
 */
export function recordLesson(projectDir, pair, session) {
  try {
    if (!pair.failed || !pair.worked || pair.failed === pair.worked) return null;
    if (![pair.failed, pair.worked, pair.error].every((s) => !s || safe(s, projectDir))) return null;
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
    writeAtomic(file, kept.map((x) => JSON.stringify(x)).join('\n') + '\n');
    if (!existed) ensureLocalExcluded(projectDir);
    return c;
  } catch {
    return null;
  }
}

/**
 * Failure signatures seen in the last 30 days.
 * @param {string} projectDir
 * @param {number} [now]
 * @returns {FailureSignature[]}
 */
export function readFailures(projectDir, now = Date.now()) {
  /** @type {FailureSignature[]} */
  const out = [];
  for (const v of readJsonl(filePath(projectDir, FAILURES_FILE))) {
    const { t, session, tool, shape, error } = v;
    if (typeof t !== 'string' || typeof session !== 'string' || typeof tool !== 'string' || typeof shape !== 'string' || typeof error !== 'string' || !recent(t, now)) continue;
    out.push({ t, session, tool, shape, error });
  }
  return out;
}

/**
 * Append one failure signature (one write call); above FAILURES_MAX_BYTES keep the newest half. Never throws.
 * @param {string} projectDir
 * @param {FailureSignature} sig
 * @returns {void}
 */
export function recordFailure(projectDir, sig) {
  try {
    if (![sig.tool, sig.shape, sig.error].every((s) => safe(s, projectDir))) return;
    const file = filePath(projectDir, FAILURES_FILE);
    const existed = fs.existsSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!existed) ensureLocalExcluded(projectDir);
    fs.appendFileSync(file, JSON.stringify(sig) + '\n');
    if (fs.statSync(file).size > FAILURES_MAX_BYTES) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      writeAtomic(file, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n');
    }
  } catch {
    // best effort, like the history
  }
}

/**
 * Earlier sessions (not `session`) in which this tool and shape failed, grouped by error key.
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
 * Text of the proposal for a lesson candidate seen in two sessions, or null when it would not fit.
 * @param {LessonCandidate} c
 * @returns {string | null}
 */
export function lessonProposalText(c) {
  const base = `Run \`${c.worked}\` instead of \`${c.failed}\` here`;
  const withError = c.error ? `${base}; \`${c.failed}\` failed with: ${c.error}.` : `${base}.`;
  if (withError.length <= PROPOSAL_TEXT_MAX) return withError;
  return base.length + 1 <= PROPOSAL_TEXT_MAX ? `${base}.` : null;
}

/**
 * Text of the proposal for a failure seen again in a later session, or null when it would not fit.
 * @param {string} shape
 * @param {string} error
 * @returns {string | null}
 */
export function failureProposalText(shape, error) {
  const words = error.split(' ');
  // a long key loses its last words first; it never drops below the words a key needs
  for (let n = words.length; n >= KEY_MIN_WORDS; n--) {
    const text = `Do not retry \`${shape}\` unchanged: it keeps failing here with ${words.slice(0, n).join(' ')}.`;
    if (text.length <= PROPOSAL_TEXT_MAX) return text;
  }
  return null;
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
