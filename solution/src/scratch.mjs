// @ts-check
// Session scratch: `$CLAUDE_PLUGIN_DATA/<session_id>/state.json`, never inside the
// project. Everything stored here is redacted by the caller before it is written.
// Deleted at SessionEnd.

import fs from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './store.mjs';

/**
 * @typedef {object} FailureRecord
 * @property {number} seq      tool-call counter value when it failed
 * @property {string} command  redacted
 * @property {string} error    redacted, short
 * @property {boolean} [used]  a lesson was already asked for
 */

/**
 * @typedef {object} PendingFlag
 * @property {'decision' | 'lesson'} kind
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
 * @property {boolean} userAskedLift  whether the current turn's prompt asked to retire or lift a rule/guard
 */

/** @returns {SessionState} */
function emptyState() {
  return { seq: 0, injected: [], failures: [], pending: [], written: [], conflictBlocked: [], failCounts: {}, signal: '', remembered: false, lessonsAsked: [], missed: [], cliOffsets: {}, userAskedLift: false };
}

/**
 * @param {unknown} v
 * @returns {string[]}
 */
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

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
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {SessionState}
 */
export function loadState(dataDir, sessionId) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(sessionDir(dataDir, sessionId), 'state.json'), 'utf8'));
    const s = emptyState();
    if (raw && typeof raw === 'object') {
      if (typeof raw.seq === 'number') s.seq = raw.seq;
      if (Array.isArray(raw.injected)) s.injected = raw.injected.filter((/** @type {unknown} */ x) => typeof x === 'string');
      if (Array.isArray(raw.failures)) s.failures = raw.failures;
      if (Array.isArray(raw.pending)) s.pending = raw.pending;
      if (Array.isArray(raw.written)) s.written = raw.written.filter((/** @type {unknown} */ x) => typeof x === 'string');
      if (raw.failCounts && typeof raw.failCounts === 'object' && !Array.isArray(raw.failCounts)) {
        for (const [k, v] of Object.entries(raw.failCounts)) if (typeof v === 'number') s.failCounts[k] = v;
      }
      if (Array.isArray(raw.conflictBlocked)) s.conflictBlocked = raw.conflictBlocked.filter((/** @type {unknown} */ x) => typeof x === 'string');
      if (typeof raw.signal === 'string') s.signal = raw.signal;
      if (typeof raw.remembered === 'boolean') s.remembered = raw.remembered;
      s.lessonsAsked = strings(raw.lessonsAsked);
      s.missed = strings(raw.missed);
      if (raw.cliOffsets && typeof raw.cliOffsets === 'object' && !Array.isArray(raw.cliOffsets)) {
        for (const [k, v] of Object.entries(raw.cliOffsets)) if (typeof v === 'number') s.cliOffsets[k] = v;
      }
      if (raw.userAskedLift === true) s.userAskedLift = true;
    }
    return s;
  } catch {
    return emptyState();
  }
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {SessionState} state
 * @returns {void}
 */
export function saveState(dataDir, sessionId, state) {
  writeAtomic(path.join(sessionDir(dataDir, sessionId), 'state.json'), JSON.stringify(state));
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {void}
 */
export function deleteState(dataDir, sessionId) {
  fs.rmSync(sessionDir(dataDir, sessionId), { recursive: true, force: true });
}
