// @ts-check
// Session scratch: `$CLAUDE_PLUGIN_DATA/<session_id>/`, never inside the project.
// Everything stored here is redacted by the caller before it is written. Deleted at SessionEnd; a session that never ended is removed by a
// later SessionStart once it has not changed for a day (`removeStaleSessions`).
//
// Hooks of one session run in parallel (Claude Code fires PreToolUse for every tool
// call of a turn at once), so the state is never rewritten as a whole: each hook
// appends only what it changed to `events.jsonl`, one JSON line per change, in a
// single write. The state is the replay of that log. Every so often a hook writes
// `snapshot.json` (the state plus the log offset it covers), so a long session reads
// only the tail of the log. Appends never overwrite each other, and two snapshots
// written at once are each consistent with their own offset, so nothing is lost.

import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './store.mjs';

/**
 * @typedef {object} FailureRecord
 * @property {string} [id]     unique per failure, so a parallel hook can mark it used
 * @property {number} seq      tool-call counter value when it failed
 * @property {string} command  redacted
 * @property {string} [error]  redacted, short: for the lesson check of this session only
 * @property {string} [key]    error hash (learned.mjs `errorKey`): 12 hex characters, no error text
 * @property {boolean} [used]  a lesson was already asked for
 * @property {boolean} [wrongName]  the error said a script, subcommand or target does not exist
 * @property {boolean} [tests]  a test run whose exit code was piped away said tests failed: only a run that shows them passing settles it
 */

/**
 * @typedef {object} PendingFlag
 * @property {'decision'} kind
 * @property {string} detail   redacted, short
 */

/**
 * @typedef {object} SessionState
 * @property {number} seq             tool calls seen (PostToolUse + PostToolUseFailure)
 * @property {string[]} injected      ids of scoped memories already injected this session
 * @property {FailureRecord[]} failures
 * @property {PendingFlag[]} pending  things worth recording this turn
 * @property {string[]} written       ids written by `nsit remember` this turn
 * @property {string[]} conflictBlocked ids whose instruction-file conflicts already blocked Stop
 * @property {Record<string, number>} failCounts identical failures, keyed by a hash of tool and normalised command or file
 * @property {string} signal          this turn's durable-decision signal: the quoted redacted 90-character clip when strong, "weak" when weak (no prompt text), '' when none
 * @property {boolean} remembered     `nsit remember` was attempted this turn
 * @property {string[]} lessonsAsked  lesson-check pairs asked this turn (redacted)
 * @property {string[]} missed        memory ids already logged as "recalled but the command still failed"
 * @property {Record<string, number>} cliOffsets history size before a Bash call that runs nsit, keyed by a hash of the command
 * @property {string[]} liftIds      ids of guarded memories the current turn's prompt asked to retire or lift (ids only, never prompt text)
 */

/**
 * One line of the event log.
 * @typedef {{op: 'seq', n: number}
 *   | {op: 'injectedReset'}
 *   | {op: 'injected', id: string}
 *   | {op: 'failure', rec: FailureRecord}
 *   | {op: 'used', id: string}
 *   | {op: 'pendingReset'}
 *   | {op: 'pending', item: PendingFlag}
 *   | {op: 'writtenReset'}
 *   | {op: 'written', id: string}
 *   | {op: 'conflict', id: string}
 *   | {op: 'failCount', key: string, n: number}
 *   | {op: 'lift', v: string[]}
 *   | {op: 'signal', v: string}
 *   | {op: 'remembered', v: boolean}
 *   | {op: 'lessonsReset'}
 *   | {op: 'lesson', pair: string}
 *   | {op: 'missed', id: string}
 *   | {op: 'cliOffset', key: string, v: number | null}} StateEvent
 */

const LOG = 'events.jsonl';
const SNAPSHOT = 'snapshot.json';
/** Log lines past the snapshot after which a hook writes a new snapshot. */
const SNAPSHOT_EVERY = 200;
/** Failures kept in the replayed state (handlers look back 20 tool calls). */
const MAX_FAILURES = 40;

/** State as loaded, kept beside the object handed out, so saveState can append only the changes. */
/** @type {WeakMap<SessionState, SessionState>} */
const loadedAs = new WeakMap();

/** @returns {SessionState} */
function emptyState() {
  return { seq: 0, injected: [], failures: [], pending: [], written: [], conflictBlocked: [], failCounts: {}, signal: '', remembered: false, lessonsAsked: [], missed: [], cliOffsets: {}, liftIds: [] };
}

/**
 * @param {SessionState} s
 * @returns {SessionState}
 */
function clone(s) {
  return /** @type {SessionState} */ (JSON.parse(JSON.stringify(s)));
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {string}
 */
export function sessionDir(dataDir, sessionId) {
  const safe = String(sessionId || 'unknown').replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '_') || 'unknown';
  return path.join(dataDir, safe);
}

/**
 * Keep only well-formed values from a snapshot or a hand-edited file.
 * @param {unknown} raw
 * @returns {SessionState}
 */
function sanitize(raw) {
  const s = emptyState();
  if (!raw || typeof raw !== 'object') return s;
  const r = /** @type {Record<string, unknown>} */ (raw);
  const strings = (/** @type {unknown} */ v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  if (typeof r.seq === 'number') s.seq = r.seq;
  s.injected = strings(r.injected);
  if (Array.isArray(r.failures)) s.failures = r.failures.filter((f) => f && typeof f === 'object' && typeof f.command === 'string');
  if (Array.isArray(r.pending)) s.pending = r.pending.filter((p) => p && typeof p === 'object' && typeof p.detail === 'string');
  s.written = strings(r.written);
  s.conflictBlocked = strings(r.conflictBlocked);
  if (r.failCounts && typeof r.failCounts === 'object' && !Array.isArray(r.failCounts)) {
    for (const [k, v] of Object.entries(r.failCounts)) if (typeof v === 'number') s.failCounts[k] = v;
  }
  if (typeof r.signal === 'string') s.signal = r.signal;
  s.remembered = r.remembered === true;
  s.lessonsAsked = strings(r.lessonsAsked);
  s.missed = strings(r.missed);
  if (r.cliOffsets && typeof r.cliOffsets === 'object' && !Array.isArray(r.cliOffsets)) {
    for (const [k, v] of Object.entries(r.cliOffsets)) if (typeof v === 'number') s.cliOffsets[k] = v;
  }
  s.liftIds = strings(r.liftIds);
  return s;
}

/**
 * Apply one log line to the state.
 * @param {SessionState} s
 * @param {StateEvent} e
 * @returns {void}
 */
function apply(s, e) {
  switch (e.op) {
    case 'seq': if (typeof e.n === 'number') s.seq += e.n; break;
    case 'injectedReset': s.injected = []; break;
    case 'injected': if (typeof e.id === 'string' && !s.injected.includes(e.id)) s.injected.push(e.id); break;
    case 'failure':
      if (e.rec && typeof e.rec.command === 'string') {
        s.failures.push(e.rec);
        if (s.failures.length > MAX_FAILURES) s.failures = s.failures.slice(-MAX_FAILURES);
      }
      break;
    case 'used': for (const f of s.failures) if (f.id === e.id) f.used = true; break;
    case 'pendingReset': s.pending = []; break;
    case 'pending': if (e.item && typeof e.item.detail === 'string') s.pending.push(e.item); break;
    case 'writtenReset': s.written = []; break;
    case 'written': if (typeof e.id === 'string' && !s.written.includes(e.id)) s.written.push(e.id); break;
    case 'conflict': if (typeof e.id === 'string' && !s.conflictBlocked.includes(e.id)) s.conflictBlocked.push(e.id); break;
    case 'failCount': if (typeof e.key === 'string' && typeof e.n === 'number') s.failCounts[e.key] = (s.failCounts[e.key] ?? 0) + e.n; break;
    case 'lift': s.liftIds = Array.isArray(e.v) ? e.v.filter((x) => typeof x === 'string') : []; break;
    case 'signal': if (typeof e.v === 'string') s.signal = e.v; break;
    case 'remembered': s.remembered = e.v === true; break;
    case 'lessonsReset': s.lessonsAsked = []; break;
    case 'lesson': if (typeof e.pair === 'string') s.lessonsAsked.push(e.pair); break;
    case 'missed': if (typeof e.id === 'string' && !s.missed.includes(e.id)) s.missed.push(e.id); break;
    case 'cliOffset':
      if (typeof e.key !== 'string') break;
      if (typeof e.v === 'number') s.cliOffsets[e.key] = e.v;
      else delete s.cliOffsets[e.key];
      break;
    default: break; // an unknown line (newer version, hand edit): ignore it
  }
}

/**
 * Read the snapshot and the log lines after it.
 * @param {string} dir
 * @returns {{state: SessionState, end: number, tail: number}} end = log offset covered, tail = lines replayed
 */
function replay(dir) {
  let state = emptyState();
  let offset = 0;
  try {
    const snap = JSON.parse(fs.readFileSync(path.join(dir, SNAPSHOT), 'utf8'));
    if (snap && typeof snap.offset === 'number' && snap.offset >= 0) {
      state = sanitize(snap.state);
      offset = snap.offset;
    }
  } catch { /* no snapshot yet */ }
  /** @type {Buffer} */
  let buf = Buffer.alloc(0);
  try {
    const fd = fs.openSync(path.join(dir, LOG), 'r');
    try {
      const size = fs.fstatSync(fd).size;
      if (size < offset) { state = emptyState(); offset = 0; } // log replaced under us: start over
      buf = Buffer.alloc(size - offset);
      if (buf.length) fs.readSync(fd, buf, 0, buf.length, offset);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { state, end: offset, tail: 0 };
  }
  // only whole lines: a line still being appended is read next time
  const last = buf.lastIndexOf(0x0a);
  if (last === -1) return { state, end: offset, tail: 0 };
  let tail = 0;
  for (const line of buf.subarray(0, last).toString('utf8').split('\n')) {
    if (!line) continue;
    try {
      apply(state, /** @type {StateEvent} */ (JSON.parse(line)));
      tail++;
    } catch { /* a damaged line: skip it */ }
  }
  return { state, end: offset + last + 1, tail };
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {SessionState}
 */
export function loadState(dataDir, sessionId) {
  const dir = sessionDir(dataDir, sessionId);
  const { state, end, tail } = replay(dir);
  if (tail >= SNAPSHOT_EVERY) {
    try { writeAtomic(path.join(dir, SNAPSHOT), JSON.stringify({ offset: end, state })); } catch { /* the log alone is enough */ }
  }
  loadedAs.set(state, clone(state));
  return state;
}

/**
 * Items added at the end of `now` that are not in `base`, or null when `now` no longer
 * starts with `base` (the list was reset).
 * @template T
 * @param {T[]} base
 * @param {T[]} now
 * @returns {T[] | null}
 */
function appended(base, now) {
  if (now.length < base.length) return null;
  for (let i = 0; i < base.length; i++) if (JSON.stringify(base[i]) !== JSON.stringify(now[i])) return null;
  return now.slice(base.length);
}

/**
 * The log lines that turn `base` into `now`.
 * @param {SessionState} base
 * @param {SessionState} now
 * @returns {StateEvent[]}
 */
function changes(base, now) {
  /** @type {StateEvent[]} */
  const ev = [];
  if (now.seq !== base.seq) ev.push({ op: 'seq', n: now.seq - base.seq });
  // cleared after a compaction or /clear, so scoped memories come up again
  if (now.injected.length < base.injected.length || base.injected.some((id) => !now.injected.includes(id))) {
    ev.push({ op: 'injectedReset' }, ...now.injected.map((id) => /** @type {StateEvent} */ ({ op: 'injected', id })));
  } else {
    for (const id of now.injected) if (!base.injected.includes(id)) ev.push({ op: 'injected', id });
  }
  const known = new Map(base.failures.filter((f) => f.id).map((f) => [f.id, f]));
  for (const f of now.failures) {
    const before = f.id ? known.get(f.id) : undefined;
    if (!before) {
      if (!f.id) f.id = `${process.pid.toString(36)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      ev.push({ op: 'failure', rec: { ...f, used: false } });
      if (f.used) ev.push({ op: 'used', id: f.id });
    } else if (f.used && !before.used) {
      ev.push({ op: 'used', id: /** @type {string} */ (f.id) });
    }
  }
  const pend = appended(base.pending, now.pending);
  if (pend === null) ev.push({ op: 'pendingReset' }, ...now.pending.map((item) => /** @type {StateEvent} */ ({ op: 'pending', item })));
  else for (const item of pend) ev.push({ op: 'pending', item });
  const wr = appended(base.written, now.written);
  if (wr === null) ev.push({ op: 'writtenReset' }, ...now.written.map((id) => /** @type {StateEvent} */ ({ op: 'written', id })));
  else for (const id of wr) ev.push({ op: 'written', id });
  for (const id of now.conflictBlocked) if (!base.conflictBlocked.includes(id)) ev.push({ op: 'conflict', id });
  for (const [key, n] of Object.entries(now.failCounts)) {
    const d = n - (base.failCounts[key] ?? 0);
    if (d) ev.push({ op: 'failCount', key, n: d });
  }
  if (JSON.stringify(now.liftIds) !== JSON.stringify(base.liftIds)) ev.push({ op: 'lift', v: now.liftIds });
  if (now.signal !== base.signal) ev.push({ op: 'signal', v: now.signal });
  if (now.remembered !== base.remembered) ev.push({ op: 'remembered', v: now.remembered });
  const lessons = appended(base.lessonsAsked, now.lessonsAsked);
  if (lessons === null) ev.push({ op: 'lessonsReset' }, ...now.lessonsAsked.map((pair) => /** @type {StateEvent} */ ({ op: 'lesson', pair })));
  else for (const pair of lessons) ev.push({ op: 'lesson', pair });
  for (const id of now.missed) if (!base.missed.includes(id)) ev.push({ op: 'missed', id });
  for (const [key, v] of Object.entries(now.cliOffsets)) if (base.cliOffsets[key] !== v) ev.push({ op: 'cliOffset', key, v });
  for (const key of Object.keys(base.cliOffsets)) if (!(key in now.cliOffsets)) ev.push({ op: 'cliOffset', key, v: null });
  return ev;
}

/**
 * Append what changed since loadState to the session log, in one write.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {SessionState} state
 * @returns {void}
 */
export function saveState(dataDir, sessionId, state) {
  const base = loadedAs.get(state) ?? emptyState();
  const ev = changes(base, state);
  if (!ev.length) return;
  const dir = sessionDir(dataDir, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, LOG), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  loadedAs.set(state, clone(state));
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {void}
 */
export function deleteState(dataDir, sessionId) {
  fs.rmSync(sessionDir(dataDir, sessionId), { recursive: true, force: true });
}

/** A session folder untouched for this long belongs to a session that never reached SessionEnd. */
export const STALE_SESSION_MS = 24 * 3600 * 1000;
/** The only files a session folder holds: a folder with anything else was not made here. */
const OWN_FILES = new Set([LOG, SNAPSHOT]);

/**
 * Remove the scratch folders of other sessions that have not been modified for a day. Only
 * direct subfolders of the data folder that hold nothing but this module's own files, never
 * a symlink, never the current session's. Never throws.
 * @param {string} dataDir
 * @param {string} currentSessionId
 * @param {number} [maxAgeMs]
 * @param {number} [now]
 * @returns {void}
 */
export function removeStaleSessions(dataDir, currentSessionId, maxAgeMs = STALE_SESSION_MS, now = Date.now()) {
  try {
    const current = sessionDir(dataDir, currentSessionId);
    for (const e of fs.readdirSync(dataDir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      const dir = path.join(dataDir, e.name);
      if (dir === current) continue;
      const st = fs.lstatSync(dir);
      if (!st.isDirectory()) continue;
      const files = fs.readdirSync(dir, { withFileTypes: true });
      if (!files.every((f) => f.isFile() && OWN_FILES.has(f.name))) continue;
      let newest = st.mtimeMs;
      for (const f of files) newest = Math.max(newest, fs.lstatSync(path.join(dir, f.name)).mtimeMs);
      if (now - newest < maxAgeMs) continue;
      for (const f of files) fs.unlinkSync(path.join(dir, f.name));
      fs.rmdirSync(dir);
    }
  } catch {
    // best effort: a folder in use or unreadable stays
  }
}
