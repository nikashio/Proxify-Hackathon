// @ts-check
// Visibility: one short notice line per hook call (Claude Code shows a hook's
// `systemMessage` to the user and never to the model) and an append-only history,
// `<local root>/.claude/memory.local/history.jsonl`. Nothing here may change hook
// behaviour or CLI exit codes: every function swallows its own errors.

import fs from 'node:fs';
import path from 'node:path';
import { localRoot, LOCAL_DIR, ensureLocalExcluded, writeAtomic, switchOn } from './store.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { clip } from './text.mjs';

/** @typedef {import('./types.mjs').HistoryEntry} HistoryEntry */
/** @typedef {import('./types.mjs').HistoryType} HistoryType */
/** @typedef {import('./types.mjs').HookInput} HookInput */
/** @typedef {import('./types.mjs').HookOutput} HookOutput */

export const HISTORY_FILE = 'history.jsonl';
/** Above this size the file keeps only its newest half. */
export const HISTORY_MAX_BYTES = 512 * 1024;
const DETAIL_MAX = 160;
const NOTICE_MAX = 140;
export const NOTICE_PREFIX = 'memory: ';
/** The plugin's slash command that walks the user through waiting proposals; notices point at it. */
export const REVIEW_COMMAND = '/never-say-it-twice:review';

/** @type {HistoryType[]} */
export const HISTORY_TYPES = ['saved', 'superseded', 'refused', 'recalled', 'retired', 'stale', 'revived', 'warned', 'blocked', 'secret-blocked', 'held', 'nudged', 'lesson-asked', 'steered', 'deferred', 'missed', 'repeated', 'accepted', 'dismissed', 'first-run', 'suggested', 'reviewed', 'outdated', 'reminded', 'error'];

/**
 * @param {string} projectDir
 * @returns {string}
 */
export function historyPath(projectDir) {
  return path.join(localRoot(projectDir), LOCAL_DIR, HISTORY_FILE);
}

/**
 * Current size of the history file in bytes, 0 when it does not exist.
 * @param {string} projectDir
 * @returns {number}
 */
export function historySize(projectDir) {
  try {
    return fs.statSync(historyPath(projectDir)).size;
  } catch {
    return 0;
  }
}

/**
 * One entry as a safe JSON line: detail redacted and clipped, dropped if a secret survives.
 * @param {HistoryEntry} e
 * @param {string} projectDir
 * @returns {string}
 */
function lineFor(e, projectDir) {
  /** @type {HistoryEntry} */
  const safe = { t: e.t, session: e.session, via: e.via, event: e.event, type: e.type };
  if (e.ids && e.ids.length) safe.ids = e.ids.map((id) => clip(String(id), 80));
  if (e.detail) safe.detail = clip(redact(e.detail, projectDir), DETAIL_MAX);
  let line = JSON.stringify(safe);
  if (findSecrets(line, projectDir).length) {
    delete safe.detail;
    line = JSON.stringify(safe);
    if (findSecrets(line, projectDir).length) return '';
  }
  return line;
}

/**
 * Append entries (one write call), add the git exclude line on first write, keep the file bounded.
 * Never throws.
 * @param {string} projectDir
 * @param {HistoryEntry[]} entries
 * @returns {void}
 */
export function appendHistory(projectDir, entries) {
  try {
    const lines = entries.map((e) => lineFor(e, projectDir)).filter(Boolean);
    if (!lines.length) return;
    const file = historyPath(projectDir);
    const existed = fs.existsSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!existed) ensureLocalExcluded(projectDir);
    fs.appendFileSync(file, lines.join('\n') + '\n');
    if (fs.statSync(file).size > HISTORY_MAX_BYTES) {
      const all = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      writeAtomic(file, all.slice(Math.floor(all.length / 2)).join('\n') + '\n');
    }
  } catch {
    // history is best effort
  }
}

/**
 * Parse history entries, from a byte offset (default the start). Bad lines are skipped.
 * @param {string} projectDir
 * @param {number} [offset]
 * @returns {HistoryEntry[]}
 */
export function readHistory(projectDir, offset = 0) {
  try {
    const buf = fs.readFileSync(historyPath(projectDir));
    if (offset > buf.length) return [];
    /** @type {HistoryEntry[]} */
    const out = [];
    for (const line of buf.subarray(offset).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const v = JSON.parse(line);
        if (v && typeof v === 'object' && typeof v.type === 'string' && typeof v.t === 'string') out.push(/** @type {HistoryEntry} */ (v));
      } catch { /* skip */ }
    }
    return out;
  } catch {
    return [];
  }
}

/** @returns {boolean} */
export function quiet() {
  return switchOn('QUIET', false);
}

/**
 * One notice line from its parts, or undefined (nothing happened, or NSIT_QUIET).
 * @param {string[]} parts
 * @param {string} projectDir
 * @returns {string | undefined}
 */
export function noticeLine(parts, projectDir) {
  if (!parts.length || quiet()) return undefined;
  try {
    const text = clip(redact(NOTICE_PREFIX + parts.join('; '), projectDir), NOTICE_MAX);
    return findSecrets(text, projectDir).length ? undefined : text;
  } catch {
    return undefined;
  }
}

/** A memory id as shown in notices and the viewer. */
export const tag = (/** @type {string} */ id) => `[${id}]`;

/**
 * Notice parts for entries the nsit CLI wrote (saved, superseded, retired, stale).
 * A refusal produces no notice.
 * @param {HistoryEntry[]} entries
 * @returns {string[]}
 */
export function cliNoticeParts(entries) {
  /** @type {string[]} */
  const parts = [];
  for (const e of entries) {
    const id = e.ids?.[0] ?? '';
    if (e.type === 'saved') {
      const old = entries.find((x) => x.type === 'superseded' && x.detail === `by ${id}`);
      const replaced = old?.ids?.[0] ? `, replaced ${tag(old.ids[0])}` : '';
      let rule = e.detail ?? '';
      // keep the replaced id visible: shorten the quoted rule so the whole line fits
      const room = NOTICE_MAX - NOTICE_PREFIX.length - `saved ${tag(id)} `.length - replaced.length;
      if (replaced && rule.length > room) rule = `"${clip(rule.replace(/^"|"$/g, ''), Math.max(20, room - 2))}"`;
      parts.push(`saved ${tag(id)}${rule ? ` ${rule}` : ''}${replaced}`);
    } else if (e.type === 'retired') parts.push(`retired ${tag(id)}${e.detail ? ` (${clip(e.detail, 60)})` : ''}`);
    else if (e.type === 'stale') parts.push(`marked ${tag(id)} stale${e.detail ? ` (${clip(e.detail.replace(/:.*$/, ''), 60)})` : ''}`);
  }
  return parts;
}

/**
 * Collects what one hook call or CLI run did: history entries and notice parts.
 */
export class Journal {
  /**
   * @param {string} projectDir
   * @param {'hook' | 'cli'} via
   * @param {string} event
   * @param {string} session
   */
  constructor(projectDir, via, event, session) {
    this.projectDir = projectDir;
    this.via = via;
    this.event = event;
    this.session = session;
    /** @type {HistoryEntry[]} */
    this.entries = [];
    /** @type {string[]} */
    this.parts = [];
  }

  /**
   * Record a history entry.
   * @param {HistoryType} type
   * @param {string[]} [ids]
   * @param {string} [detail]
   * @returns {void}
   */
  log(type, ids, detail) {
    /** @type {HistoryEntry} */
    const e = { t: new Date().toISOString(), session: this.session, via: this.via, event: this.event, type };
    if (ids && ids.length) e.ids = ids;
    if (detail) e.detail = detail;
    this.entries.push(e);
  }

  /**
   * Add one part to the notice line.
   * @param {string} text
   * @returns {void}
   */
  say(text) {
    if (text) this.parts.push(text);
  }

  /**
   * Write the entries; return the notice line, if any. Never throws.
   * @returns {string | undefined}
   */
  flush() {
    if (this.entries.length) appendHistory(this.projectDir, this.entries);
    this.entries = [];
    return noticeLine(this.parts, this.projectDir);
  }
}

/**
 * The session id as stored in history: its first 8 characters.
 * @param {HookInput} input
 * @returns {string}
 */
export function shortSession(input) {
  const s = typeof input.session_id === 'string' ? input.session_id : '';
  return s.slice(0, 8) || 'unknown';
}

/**
 * Add a notice to a hook output (creating one when needed). Never throws.
 * @param {HookOutput | undefined} out
 * @param {string | undefined} notice
 * @returns {HookOutput | undefined}
 */
export function withNotice(out, notice) {
  if (!notice) return out;
  return { ...(out ?? {}), systemMessage: notice };
}
