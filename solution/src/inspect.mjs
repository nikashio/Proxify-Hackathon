// @ts-check
// `nsit status` and `nsit context` (docs/CONTRACT.md section 4): read-only views of the
// store, the history, the proposals and the learned files. Nothing here writes a file: no
// strike, no shown list, no history entry, no status change. `context` reuses the matchers
// the hooks use (match.mjs, rules-guard.mjs, learned.mjs, the secret write guard), so its
// answer cannot disagree with them; where a hook would write (a point-of-use status change,
// a strike), it says what would be written instead.

import fs from 'node:fs';
import path from 'node:path';
import { loadMemories, guardMode, totalStrikes } from './store.mjs';
import { memoriesForCommand, memoriesForRelPaths, memoriesForPrompt, firingGuards, relativeToProject, globMatch, bashWrites, bashPaths } from './match.mjs';
import { claudeMdGuards } from './rules-guard.mjs';
import { untilMet, brokenAnchor, waitingBranch } from './check.mjs';
import { readHistory } from './history.mjs';
import { pendingProposals, proposalId } from './proposals.mjs';
import { readLessons, readFailures, earlierFailures, repeatedFailure, currentShape, knownWords, lessonProposalText, failureProposalText, proposalState, day } from './learned.mjs';
import { contradicts, polarConflict } from './lint.mjs';
import { redact } from './secrets.mjs';
import { clip, durableSignal, extractUserPrompt, restates } from './text.mjs';
import { secretWriteDenial, REVERSAL_CUE } from './events.mjs';

/** @typedef {import('./types.mjs').Memory} Memory */

/** History types `nsit status` counts. */
const COUNTED = /** @type {const} */ (['saved', 'recalled', 'warned', 'blocked', 'repeated']);

/**
 * @typedef {object} ProjectStatus
 * @property {{ active: number, global: number, scoped: number, guarded: number, stale: number, needsReview: number, retired: number }} memories
 * @property {{ waiting: number, stated: number, inferred: number, learned: number }} proposals
 * @property {number} lessonCandidates  lesson candidates in lessons.jsonl seen in the last 30 days
 * @property {{ saved: number, recalled: number, warned: number, blocked: number, repeated: number }} history
 * @property {string | null} since  YYYY-MM-DD of the first history entry kept, null without history
 * @property {boolean} empty        nothing saved, waiting or recorded yet
 */

/**
 * @param {string} projectDir
 * @returns {ProjectStatus}
 */
export function projectStatus(projectDir) {
  const all = loadMemories(projectDir);
  const active = all.filter((m) => m.status === 'active');
  const proposals = pendingProposals(projectDir, all, contradicts);
  const inferred = proposals.filter((p) => p.source?.startsWith('inferred from')).length;
  const learned = proposals.filter((p) => p.source?.startsWith('seen in')).length;
  const entries = readHistory(projectDir);
  const history = { saved: 0, recalled: 0, warned: 0, blocked: 0, repeated: 0 };
  for (const e of entries) {
    const type = /** @type {typeof COUNTED[number]} */ (e.type);
    // a recall at session start names several rules in one entry: count the rules
    if (COUNTED.includes(type)) history[type] += Math.max(1, Array.isArray(e.ids) ? e.ids.length : 0);
  }
  const lessonCandidates = readLessons(projectDir).length;
  return {
    memories: {
      active: active.length,
      global: active.filter((m) => m.scope.global).length,
      scoped: active.filter((m) => !m.scope.global).length,
      guarded: active.filter((m) => !!m.guard).length,
      stale: all.filter((m) => m.status === 'stale').length,
      needsReview: active.filter((m) => waitingBranch(m, projectDir)).length,
      retired: all.filter((m) => m.status === 'retired').length,
    },
    proposals: { waiting: proposals.length, stated: proposals.length - inferred - learned, inferred, learned },
    lessonCandidates,
    history,
    since: entries.length ? day(entries[0].t) : null,
    empty: !all.length && !proposals.length && !entries.length && !lessonCandidates,
  };
}

/**
 * @param {number} n
 * @param {string} one
 * @param {string} [many]
 * @returns {string}
 */
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The text form of `nsit status`.
 * @param {ProjectStatus} s
 * @returns {string[]}
 */
export function statusLines(s) {
  if (s.empty) return ['nothing saved yet: no memories, proposals or history in this project'];
  const m = s.memories;
  const p = s.proposals;
  const h = s.history;
  const from = [p.stated ? `${p.stated} stated by the user` : '', p.inferred ? `${p.inferred} inferred from the repository` : '', p.learned ? `${p.learned} learned from failures` : ''].filter(Boolean).join(', ');
  return [
    `memories: ${m.active} active (${m.global} global, ${m.scoped} scoped, ${m.guarded} guarded); ${m.stale} stale, ${m.needsReview} need${m.needsReview === 1 ? 's' : ''} review; ${m.retired} retired`,
    `proposals: ${p.waiting} waiting${from ? ` (${from})` : ''}`,
    `lesson candidates: ${s.lessonCandidates}`,
    `${s.since ? `since ${s.since}` : 'history'}: ${h.saved} saved, ${h.recalled} recalled, ${h.warned} warned, ${h.blocked} blocked, ${count(h.repeated, 'rule', 'rules')} you had to say twice`,
  ];
}

/**
 * @typedef {object} Injection
 * @property {string} id
 * @property {string} rule
 * @property {string} reason  why it matches: the glob, command pattern or keyword
 */

/**
 * @typedef {object} GuardHit
 * @property {string} id
 * @property {'memory' | 'instruction file'} from
 * @property {string} where             for an instruction-file guard, the file and line of its rule
 * @property {string} tool
 * @property {string} pattern
 * @property {string} [content]
 * @property {'warn' | 'block'} action  what this call would get
 * @property {number} strike            the strike this call would count
 * @property {string} rule
 * @property {string} instead
 */

/**
 * @typedef {object} Skipped
 * @property {string} id
 * @property {string} reason  retired, stale, or what the point-of-use check would write instead of firing
 */

/**
 * @typedef {object} Explanation
 * @property {'path' | 'command' | 'prompt'} kind
 * @property {string} subject          redacted and clipped
 * @property {string} [note]           e.g. outside the project, or the secret write guard's denial
 * @property {Injection[]} inject
 * @property {GuardHit[]} guards
 * @property {string[]} learned        lines recalled from failures of earlier sessions
 * @property {Skipped[]} skipped
 * @property {number} globals          active global memories, which arrive at session start, not here
 * @property {string} [signal]         prompt only: strong or weak
 * @property {string} [restated]       prompt only: id of the active memory the prompt restates
 */

/**
 * What the point-of-use check would do to an active memory, or null when it stays active.
 * Same tests as check.mjs `stillActive`, without the write.
 * @param {Memory} m
 * @param {string} projectDir
 * @returns {string | null}
 */
function wouldDrop(m, projectDir) {
  const met = m.until ? untilMet(m.until, projectDir) : null;
  if (met) return `would be retired at that moment instead (${met})`;
  const broken = m.anchors && m.anchors.length ? brokenAnchor(m.anchors, projectDir) : null;
  return broken ? `would be marked stale at that moment instead (${broken.reason})` : null;
}

/**
 * Split matched memories (matched as if every memory were active) into those that fire and those that do not.
 * @param {Memory[]} matched  clones with status active
 * @param {Map<Memory, Memory>} original  clone -> memory as stored
 * @param {string} projectDir
 * @returns {{ live: Memory[], skipped: Skipped[] }}
 */
function partition(matched, original, projectDir) {
  /** @type {Memory[]} */
  const live = [];
  /** @type {Skipped[]} */
  const skipped = [];
  for (const c of matched) {
    const m = original.get(c) ?? c;
    if (m.status === 'retired') skipped.push({ id: m.id, reason: `retired (${m.retiredReason || 'no reason recorded'})` });
    else if (m.status === 'stale') skipped.push({ id: m.id, reason: 'stale: an anchor is broken; it needs review' });
    else {
      const drop = wouldDrop(m, projectDir);
      if (drop) skipped.push({ id: m.id, reason: drop });
      else live.push(m);
    }
  }
  return { live, skipped };
}

/**
 * The store with every memory made active for matching, and the way back to each stored memory.
 * @param {Memory[]} all
 * @returns {{ clones: Memory[], original: Map<Memory, Memory> }}
 */
function asActive(all) {
  /** @type {Map<Memory, Memory>} */
  const original = new Map();
  const clones = all.map((m) => {
    const c = { ...m, status: /** @type {const} */ ('active') };
    original.set(c, m);
    return c;
  });
  return { clones, original };
}

/**
 * @param {Memory} m
 * @param {string} reason
 * @returns {Injection}
 */
const injection = (m, reason) => ({ id: m.id, rule: clip(m.rule, 160), reason });

/**
 * A guard as this call would meet it: the hook counts a strike first, then blocks when the mode is block.
 * @param {Memory} m
 * @param {'memory' | 'instruction file'} from
 * @returns {GuardHit}
 */
function guardHit(m, from) {
  const strike = totalStrikes(m) + 1;
  const block = guardMode({ ...m, localStrikes: (m.localStrikes || 0) + 1 }) === 'block';
  const g = m.guard ?? { tool: 'Bash', pattern: '', mode: 'watch', instead: '' };
  /** @type {GuardHit} */
  const hit = { id: m.id, from, where: from === 'memory' ? '' : m.who, tool: g.tool, pattern: g.pattern, action: block ? 'block' : 'warn', strike, rule: clip(m.rule, 160), instead: clip(g.instead, 160) };
  if (g.content) hit.content = g.content;
  return hit;
}

/**
 * Guards that fire, the memory guards first and the instruction-file guards only when none does (as the hook).
 * @param {Memory[]} clones
 * @param {Map<Memory, Memory>} original
 * @param {Memory[]} docGuards
 * @param {string} tool
 * @param {{ command?: string, rel?: string, writes?: string[], exists?: (rel: string) => boolean, projectDir?: string, cwd?: string, ignoreContent?: boolean }} subject
 * @param {string} projectDir
 * @returns {{ hits: GuardHit[], skipped: Skipped[] }}
 */
function guardsFor(clones, original, docGuards, tool, subject, projectDir) {
  const { live, skipped } = partition(firingGuards(clones, tool, subject), original, projectDir);
  if (live.length) return { hits: live.map((m) => guardHit(m, 'memory')), skipped };
  return { hits: firingGuards(docGuards, tool, subject).map((m) => guardHit(m, 'instruction file')), skipped };
}

/**
 * @param {string} projectDir
 * @param {string} cwd  the folder a relative path or the command is read from
 * @param {string} given
 * @returns {Explanation}
 */
function explainPath(projectDir, cwd, given) {
  const rel = relativeToProject(path.resolve(cwd, given), projectDir);
  const all = loadMemories(projectDir);
  const globals = all.filter((m) => m.status === 'active' && m.scope.global).length;
  /** @type {Explanation} */
  const r = { kind: 'path', subject: clip(redact(rel ?? given, projectDir), 200), inject: [], guards: [], learned: [], skipped: [], globals };
  if (rel === null) {
    r.note = 'outside the project: nothing comes up for it';
    return r;
  }
  const { clones, original } = asActive(all);
  const active = all.filter((m) => m.status === 'active');
  const guards = guardsFor(clones, original, claudeMdGuards(projectDir, active), 'Edit', { rel, exists: (r) => fs.existsSync(path.join(projectDir, r)), projectDir, ignoreContent: true }, projectDir);
  r.guards = guards.hits;
  // the hook leaves a rule out only where its guard fires and warns instead: a guard on the path alone
  // fires at the first edit, one on content only when the edit adds that content (and a Read never fires one)
  const contentGuard = new Set(clones.filter((m) => m.guard?.content).map((m) => m.id));
  const guardIds = new Set(guards.hits.map((g) => g.id).filter((id) => !contentGuard.has(id)));
  const scoped = partition(memoriesForRelPaths(clones, [rel]).filter((m) => !m.scope.global), original, projectDir);
  r.inject = scoped.live.filter((m) => !guardIds.has(m.id)).map((m) => injection(m, `paths glob ${(m.scope.paths ?? []).find((g) => globMatch(rel, g))}`));
  r.skipped = dedupe([...guards.skipped, ...scoped.skipped]);
  return r;
}

/**
 * @param {Skipped[]} list
 * @returns {Skipped[]}
 */
function dedupe(list) {
  const seen = new Set();
  return list.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
}

/**
 * Why a memory matches a command: its command pattern, or a path the command names.
 * @param {Memory} m
 * @param {string} command
 * @param {string[]} rels
 * @returns {string}
 */
function commandReason(m, command, rels) {
  const pattern = (m.scope.commands ?? []).find((src) => memoriesForCommand([{ ...m, scope: { commands: [src] } }], command).length);
  if (pattern !== undefined) return `command pattern ${pattern}`;
  for (const g of m.scope.paths ?? []) {
    const hit = rels.find((r) => globMatch(r, g));
    if (hit) return `paths glob ${g} (the command names ${hit})`;
  }
  return 'scope';
}

/**
 * Lines the hook would recall from failures of earlier sessions for this command (events.mjs
 * `learnedRecall`, read only). From the CLI no session is running, so every earlier session counts.
 * @param {string} projectDir
 * @param {string} command
 * @param {boolean} lessons  false when an active memory already covers the command
 * @returns {string[]}
 */
function learnedFor(projectDir, command, lessons) {
  const candidates = readLessons(projectDir);
  const failures = readFailures(projectDir);
  // compared the way the hook compares: a name counts when a stored shape holds it
  const shape = currentShape('Bash', { command }, knownWords([...candidates.map((c) => c.failed), ...failures.filter((f) => f.tool === 'Bash').map((f) => f.shape)]));
  if (!shape) return [];
  /** @type {{ line: string, proposal: string | null }[]} */
  const hits = [];
  const fixes = candidates.filter((c) => c.failed === shape);
  if (lessons) {
    for (const c of fixes) hits.push({ line: `lesson candidate: earlier here (${day(c.t)}) \`${c.failed}\` failed and \`${c.worked}\` worked`, proposal: lessonProposalText(c) });
  }
  const worst = fixes.length ? null : repeatedFailure(earlierFailures(failures, 'Bash', shape, ''));
  if (worst) hits.push({ line: `repeated failure: \`${shape}\` failed with the same error in ${worst.n} earlier sessions, last on ${day(worst.last)}; Claude is told not to retry it unchanged`, proposal: failureProposalText(shape) });
  if (!hits.length) return [];
  const { settled } = proposalState(projectDir);
  return hits.filter((h) => !h.proposal || !settled.has(proposalId(h.proposal))).map((h) => h.line);
}

/**
 * @param {string} projectDir
 * @param {string} cwd
 * @param {string} command
 * @returns {Explanation}
 */
function explainCommand(projectDir, cwd, command) {
  const all = loadMemories(projectDir);
  const active = all.filter((m) => m.status === 'active');
  /** @type {Explanation} */
  const r = { kind: 'command', subject: clip(redact(command, projectDir), 200), inject: [], guards: [], learned: [], skipped: [], globals: active.filter((m) => m.scope.global).length };
  const denied = secretWriteDenial('Bash', { command }, { projectDir, dataDir: '' }, cwd);
  if (denied) {
    r.note = `denied by the secret write guard: it would keep a secret (${denied.kind}) in ${denied.where === 'an nsit command' ? 'memory' : denied.where}`;
    return r;
  }
  const { clones, original } = asActive(all);
  const guards = guardsFor(clones, original, claudeMdGuards(projectDir, active), 'Bash', { command, writes: bashWrites(command, projectDir, cwd), exists: (r) => fs.existsSync(path.join(projectDir, r)), projectDir, cwd }, projectDir);
  r.guards = guards.hits;
  r.skipped = guards.skipped;
  if (guards.hits.some((g) => g.action === 'block')) {
    r.note = 'the call would be denied, so nothing else comes up';
    return r;
  }
  const rels = bashPaths(command, projectDir, cwd);
  const matched = [...new Set([...memoriesForCommand(clones, command), ...memoriesForRelPaths(clones, rels)])].filter((m) => !m.scope.global);
  const scoped = partition(matched, original, projectDir);
  const guardIds = new Set(guards.hits.map((g) => g.id));
  r.inject = scoped.live.filter((m) => !guardIds.has(m.id)).map((m) => injection(m, commandReason(m, command, rels)));
  r.skipped = dedupe([...r.skipped, ...scoped.skipped]);
  // only a memory that stays active at this call takes over from a lesson candidate
  r.learned = learnedFor(projectDir, command, !memoriesForCommand(active, command).some((m) => !wouldDrop(m, projectDir)));
  return r;
}

/**
 * Why a memory matches a prompt: a keyword, or (a scoped lesson) its command, anchor or path named in the prompt.
 * @param {Memory} m
 * @param {string} prompt
 * @returns {string}
 */
function promptReason(m, prompt) {
  const kw = (m.scope.prompts ?? []).find((k) => memoriesForPrompt([{ ...m, kind: 'rule', scope: { prompts: [k] } }], prompt).length);
  return kw !== undefined ? `keyword "${kw}"` : 'a lesson whose command, anchor or path the prompt names';
}

/**
 * @param {string} projectDir
 * @param {string} given
 * @returns {Explanation}
 */
function explainPrompt(projectDir, given) {
  const prompt = extractUserPrompt(given);
  const all = loadMemories(projectDir);
  const active = all.filter((m) => m.status === 'active');
  /** @type {Explanation} */
  const r = { kind: 'prompt', subject: clip(redact(prompt, projectDir), 200), inject: [], guards: [], learned: [], skipped: [], globals: active.filter((m) => m.scope.global).length };
  const { clones, original } = asActive(all);
  const scoped = partition(memoriesForPrompt(clones, prompt), original, projectDir);
  r.inject = scoped.live.map((m) => injection(m, promptReason(m, prompt)));
  r.skipped = scoped.skipped;
  const text = prompt.slice(0, 4000);
  const signal = durableSignal(text);
  if (signal) r.signal = signal;
  const again = signal && !REVERSAL_CUE.test(text)
    ? active.find((m) => restates(m.rule, text) && !contradicts(m.rule, text) && !polarConflict(m.rule, text) && !wouldDrop(m, projectDir))
    : undefined;
  if (again) r.restated = again.id;
  return r;
}

/**
 * @typedef {object} ContextQuery
 * @property {string} [path]
 * @property {string} [command]
 * @property {string} [prompt]
 */

/**
 * What the hooks would do for each subject given, without doing it.
 * @param {string} projectDir
 * @param {string} cwd
 * @param {ContextQuery} q
 * @returns {Explanation[]}
 */
export function explainContext(projectDir, cwd, q) {
  /** @type {Explanation[]} */
  const out = [];
  if (q.path !== undefined) out.push(explainPath(projectDir, cwd, q.path));
  if (q.command !== undefined) out.push(explainCommand(projectDir, cwd, q.command));
  if (q.prompt !== undefined) out.push(explainPrompt(projectDir, q.prompt));
  return out;
}

/**
 * The text form of `nsit context`, redacted.
 * @param {Explanation[]} list
 * @param {string} projectDir
 * @returns {string[]}
 */
export function contextLines(list, projectDir) {
  /** @type {string[]} */
  const lines = [];
  for (const r of list) {
    lines.push(`${r.kind} ${r.subject}`);
    if (r.note) lines.push(`  ${r.note}`);
    for (const g of r.guards) {
      const on = r.kind === 'path' ? (g.content ? `an edit of it adding ${g.content}` : 'an edit of it') : 'it';
      const what = g.action === 'block' ? `would block ${on} (strike ${g.strike})` : `would warn on ${on} (strike ${g.strike}; the next match is blocked)`;
      lines.push(`  guard [${g.id}] ${what}: ${g.from === 'memory' ? `${g.tool} pattern ${g.pattern}` : `the rule at ${g.where}, ${g.tool} pattern ${g.pattern}`}`);
      lines.push(`    "${g.rule}"${g.instead ? ` Instead: ${g.instead}` : ''}`);
    }
    for (const i of r.inject) {
      lines.push(`  brings up [${i.id}] (once per session): ${i.reason}`);
      lines.push(`    "${i.rule}"`);
    }
    for (const l of r.learned) lines.push(`  ${l}`);
    if (r.restated) lines.push(`  the prompt restates active memory [${r.restated}]: Claude is told it was not followed`);
    else if (r.signal) lines.push(`  ${r.signal} rule signal: Claude is asked to save it with nsit remember if it is a lasting rule`);
    for (const s of r.skipped) lines.push(`  does not fire [${s.id}]: ${s.reason}`);
    if (!r.note && !r.guards.length && !r.inject.length && !r.learned.length && !r.signal) lines.push('  nothing comes up here');
    if (r.globals) lines.push(`  ${count(r.globals, 'global memory', 'global memories')} come${r.globals === 1 ? 's' : ''} at session start, not here`);
  }
  return lines.map((l) => redact(l, projectDir));
}
