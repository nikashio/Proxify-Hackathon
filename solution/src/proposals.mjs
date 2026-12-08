// @ts-check
// Proposed memories (docs/CONTRACT.md section 6): rules the user stated with a strong
// signal whose turn ended without `nsit remember`. They are read from the history's
// `missed` entries, which already hold the 90-character redacted clip, so no prompt
// text is kept anywhere new. A proposal is settled when it is accepted
// (`nsit remember --proposal ID`), dismissed (`nsit dismiss ID`), when an active memory
// now says the same thing (and does not contradict it), or when it was last said more
// than PROPOSAL_MAX_DAYS ago. A starter rule the first-run hint inferred from the repository
// (first-run.mjs) is a `suggested` entry and waits, lists and settles the same way, and so
// is a lesson or a repeated failure the hook saw in more than one session (learned.mjs).

import { readHistory } from './history.mjs';
import { restates, nearDuplicate, isMachinePrompt, fnv1a } from './text.mjs';

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').HistoryEntry} HistoryEntry */

/**
 * @typedef {object} Proposal
 * @property {string} id      `p-` and 7 hex characters, from the text
 * @property {string} text    the redacted clip of what the user said (at most 90 characters)
 * @property {number} count   sessions it was said in without being saved
 * @property {string} first   ISO time it was first missed
 * @property {string} last    ISO time it was last missed
 * @property {string} [source] `inferred from <file>` for a starter rule, `seen in N sessions` for one
 *   learned from failures; absent for a rule the user stated
 */

const PROPOSAL_MAX_DAYS = 30;
/** Session starts that mention a waiting proposal before it is left to `nsit proposals` and the review. */
export const PROPOSAL_REMINDERS = 3;
export const PROPOSAL_ID = /^p-[0-9a-f]{7}$/;
const MISSED_PREFIX = 'possible rule not saved: "';
const SUGGESTED = /^((?:inferred from|seen in) [^:"]+): "(.+)"$/;

/**
 * Stable id of a proposal: FNV-1a of its text, lowercased and with spaces collapsed.
 * @param {string} text
 * @returns {string}
 */
export function proposalId(text) {
  const norm = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return `p-${fnv1a(norm).toString(16).padStart(8, '0').slice(0, 7)}`;
}

/**
 * The clip inside a strong `missed` detail, or null for any other detail and for a clip
 * that starts with a tag or reads as sent by a tool or agent.
 * @param {string} detail
 * @returns {string | null}
 */
function clipOf(detail) {
  if (!detail.startsWith(MISSED_PREFIX)) return null;
  const text = detail.slice(MISSED_PREFIX.length).replace(/"$/, '').trim();
  // misses logged by an older version for an app note, a reminder or an agent's brief: not the user's rule
  if (!text || text.startsWith('<') || isMachinePrompt(text)) return null;
  return text;
}

/**
 * Text and source of a `suggested` entry's detail, or null for any other shape.
 * @param {string} detail
 * @returns {{ text: string, source: string } | null}
 */
function suggestionOf(detail) {
  const m = SUGGESTED.exec(detail);
  return m ? { text: m[2].trim(), source: m[1] } : null;
}

/**
 * Proposals still waiting, the most often said first, then the most recent. Never
 * throws: a history that cannot be read or holds odd lines gives fewer proposals, not
 * an error (it runs inside SessionStart).
 * @param {string} projectDir
 * @param {Memory[]} memories  the store (any status; only active memories settle a proposal)
 * @param {(rule: string, text: string) => boolean} contradicts  lint.mjs `contradicts`: an
 *   active memory that says the opposite does not settle a proposal
 * @param {number} [now]       ms since the epoch
 * @param {HistoryEntry[]} [historyEntries]  pre-loaded history (avoids re-reading history.jsonl)
 * @returns {Proposal[]}
 */
export function pendingProposals(projectDir, memories, contradicts, now = Date.now(), historyEntries) {
  try {
    const history = historyEntries ?? readHistory(projectDir);
    /** @type {Set<string>} */
    const settled = new Set();
    for (const e of history) {
      if ((e.type === 'accepted' || e.type === 'dismissed') && Array.isArray(e.ids)) for (const id of e.ids) if (typeof id === 'string') settled.add(id);
    }
    /** @type {Map<string, { id: string, text: string, sessions: Set<string>, first: string, last: string, source?: string }>} */
    const byId = new Map();
    for (const e of history) {
      if ((e.type !== 'missed' && e.type !== 'suggested') || typeof e.detail !== 'string' || Number.isNaN(Date.parse(e.t))) continue;
      const suggestion = e.type === 'suggested' ? suggestionOf(e.detail) : null;
      const text = suggestion ? suggestion.text : e.type === 'missed' ? clipOf(e.detail) : null;
      if (!text) continue;
      const id = proposalId(text);
      if (settled.has(id)) continue;
      const session = typeof e.session === 'string' ? e.session : '';
      const p = byId.get(id);
      if (!p) byId.set(id, { id, text, sessions: new Set([session]), first: e.t, last: e.t, ...(suggestion ? { source: suggestion.source } : {}) });
      else {
        if (suggestion) p.source = suggestion.source;
        p.sessions.add(session);
        if (Date.parse(e.t) < Date.parse(p.first)) p.first = e.t;
        if (Date.parse(e.t) > Date.parse(p.last)) p.last = e.t;
      }
    }
    if (!byId.size) return [];
    const cutoff = now - PROPOSAL_MAX_DAYS * 86400000;
    const active = memories.filter((m) => m.status === 'active');
    const saved = (/** @type {string} */ text) => active.some((m) => !contradicts(m.rule, text)
      && (nearDuplicate(m.rule, text) || restates(m.rule, text) || restates(text, m.rule)));
    return [...byId.values()]
      .filter((p) => Date.parse(p.last) >= cutoff && !saved(p.text))
      .map((p) => ({ id: p.id, text: p.text, count: p.sessions.size, first: p.first, last: p.last, ...(p.source ? { source: p.source } : {}) }))
      .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
  } catch {
    return [];
  }
}

/**
 * Ids of the proposals a session's own `missed` entries made and nothing settled yet.
 * The second look settles them when it saves the session's rule: the clip is the start
 * of the prompt, so the saved rule's wording alone often does not match it.
 * @param {string} projectDir
 * @param {string} session  short session id, as history entries carry it
 * @returns {string[]}
 */
export function sessionProposalIds(projectDir, session) {
  try {
    const history = readHistory(projectDir);
    /** @type {Set<string>} */
    const settled = new Set();
    for (const e of history) {
      if ((e.type === 'accepted' || e.type === 'dismissed') && Array.isArray(e.ids)) for (const id of e.ids) if (typeof id === 'string') settled.add(id);
    }
    /** @type {Set<string>} */
    const ids = new Set();
    for (const e of history) {
      if (e.type !== 'missed' || e.session !== session || typeof e.detail !== 'string') continue;
      const text = clipOf(e.detail);
      if (!text) continue;
      const id = proposalId(text);
      if (!settled.has(id)) ids.add(id);
    }
    return [...ids];
  } catch {
    return [];
  }
}
