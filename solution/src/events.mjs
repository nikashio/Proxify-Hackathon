// @ts-check
// One handler per hook event. Each returns the JSON to print, or undefined for
// "say nothing". Every string that leaves a handler or lands in scratch is redacted.

import fs from 'node:fs';
import path from 'node:path';
import { loadMemories, addStrike, guardMode, strikesPath, totalStrikes, asGuard, SHARED_DIR, LOCAL_DIR, switchOn } from './store.mjs';
import { memoriesForCommand, memoriesForRelPaths, globMatch, bashDirs, memoriesForPrompt, firingGuards, relativeToProject, bashWrites, bashWritesAnywhere, bashInlineCodeFiles, bashInlineCodeWrites, bashGuardCount, bashPaths, bashGuardMatches, runsNsitRemember, runsNsit, nsitGuardTamperIds, ownNsit, foldsCase } from './match.mjs';
import { loadState, saveState, deleteState, removeStaleSessions, STALE_SESSION_MS } from './scratch.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { durableSignal, extractUserPrompt, isMachinePrompt, stripHeredocs, similarCommands, commandParts, comparisonOnly, exploratoryFailure, neverRan, clip, restates, sameTopic, wrongName, hiddenFailure, hiddenCannotRun, hiddenTestFailure, testsFailedLine, testsPassed, fallbackCannotRun, echoedFailure, fixesWrongName, asksWhatExists, sameWorkRerun, escapeRegExp, fnv1a, sentence, relatedScore } from './text.mjs';
import { Journal, shortSession, withNotice, historySize, readHistory, cliNoticeParts, tag, REVIEW_COMMAND } from './history.mjs';
import { claudeMdGuards } from './rules-guard.mjs';
import { startSecondLook } from './second-look.mjs';
import { pendingProposals, proposalId, PROPOSAL_REMINDERS } from './proposals.mjs';
import { commandShape, errorKey, toolShape, currentShape, knownWords, toolLabel, agentLabel, shapeSource, readLessons, recordLesson, readFailures, recordFailure, forgetFailures, hasLearned, earlierFailures, repeatedFailure, REPEAT_SESSIONS, lessonProposalText, failureProposalText, proposalState, learnedSuggestion, learnedKey, day, purgeOldLearned } from './learned.mjs';

/** @typedef {import('./types.mjs').HookInput} HookInput */
/** @typedef {import('./types.mjs').HookOutput} HookOutput */
/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {(input: HookInput, ctx: RunContext, j: Journal) => HookOutput | undefined | Promise<HookOutput | undefined>} Handler */
/** @typedef {(input: HookInput, ctx: RunContext) => Promise<HookOutput | undefined>} WrappedHandler */

// check.mjs (git, anchors) and lint.mjs (instruction files) load only on the paths that need them.
/** @returns {Promise<typeof import('./check.mjs')>} */
const loadCheck = () => import('./check.mjs');
/** @returns {Promise<typeof import('./lint.mjs')>} */
const loadLint = () => import('./lint.mjs');
/** @returns {Promise<typeof import('./first-run.mjs')>} */
const loadFirstRun = () => import('./first-run.mjs');

const RECENT_TOOL_CALLS = 20;
/** Margin kept past a clip point, so a secret straddling the cut is still found and redacted. */
const CLIP_MARGIN = 1024;

/**
 * The first n characters plus a margin: long input is cut before it is scanned (bounded time).
 * @param {string} text
 * @param {number} n
 * @returns {string}
 */
function head(text, n) {
  return text.length > n + CLIP_MARGIN ? text.slice(0, n + CLIP_MARGIN) : text;
}

/** A ready-made save command for a strong prompt: Claude fills in the rule, the hook never writes it. */
const SAVE_SKELETON = 'To save it: `nsit remember --kind rule --rule "<the full rule, in the user\'s words>" --why "<their reason>" --who "<who said it>" [--paths a,b|--scope global]`. A "use X, never Y" rule stays global, with Y in `--guard \'{"tool":"Bash","pattern":"^Y","mode":"watch","instead":"use X"}\'`, not in --commands. Put the rule in single quotes when it holds a backtick or a `$`. Run it as a Bash call of its own, with nothing chained, so it needs no approval.';

/** Words that say a rule ends by itself, at something the plugin can check: a tag, a merge, a version, a date. ("until I say so" is not.) */
const NAMES_AN_END = /\b(?:until|till|once|after|when|while|as long as)\b[^.!?]{0,80}?\b(?:tag(?:ged)?|releas(?:e|ed)|ship(?:s|ped)?|merg(?:e|ed|es)|lands?|upgrad(?:e|ed|es)|migrat(?:e|ed|ion)|v?\d+\.\d+(?:\.\d+)?|pinned|(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|june|july|august|september|october|november|december|\d{4}-\d\d-\d\d|next (?:week|month|sprint|release)|end of (?:the )?(?:week|month|sprint|quarter|year))\b|\b(?:freeze|frozen|pinned to)\b|\b(?:until|till)\b[^.!?]{0,80}?\b(?:launch(?:es|ed)?|audit|sign[- ]?off|go(?:es)? live|cutover|tomorrow|v\d+)\b|\b(?:we(?:'re|’re| are)|is)\s+(?:still\s+|currently\s+)?on\s+[A-Za-z][\w@./-]*\s+v?\d+\b/i;
const EXPIRY_HINT = 'It names its own end: add `--until \'{"gitTag":"v1.2.0"}\'` (or `{"date":"YYYY-MM-DD"}`, `{"gitBranchMerged":"name"}`, `{"fileExists":"path"}`) so the memory retires itself; for "while we are on <package> <version>" add `--anchors dep:<package>@<major>` (`@<major>.<minor>` when pinned to it).';

const PROTOCOL = 'When the user states a lasting rule or decision, or a failed command teaches one, record it with `nsit remember`.';

/**
 * @param {string} event
 * @param {string} text
 * @returns {HookOutput | undefined}
 */
function context(event, text) {
  if (!text) return undefined;
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

/** Most recent memories first. */
const byWhen = (/** @type {Memory} */ x, /** @type {Memory} */ y) => (y.when || '').localeCompare(x.when || '');

/**
 * One line for a memory: rule and why, optionally who and when.
 * @param {Memory} m
 * @param {boolean} withWho
 * @returns {string}
 */
function memoryLine(m, withWho) {
  const who = withWho ? ` (${[m.who, m.when].filter(Boolean).join(', ')}) [${m.id}]` : '';
  const until = m.until?.note ? ` Until: ${m.until.note}.` : '';
  return `- ${sentence(clip(m.rule, 300))} Why: ${sentence(clip(m.why, 200))}${until}${who}`;
}

/** Places named in the scoped-memory hint at session start; the rest are counted. */
const HINT_MAX_PLACES = 5;

/**
 * One line saying that scoped memories exist and where, without their text: each still comes up
 * once, at its first match. Folders first (a glob is cut to its folder), then a word for command
 * and prompt scopes. Empty when there are none.
 * @param {Memory[]} memories
 * @returns {string}
 */
function scopedHint(memories) {
  const scoped = memories.filter((m) => m.status === 'active' && !m.scope.global).sort(byWhen);
  if (!scoped.length) return '';
  /** @type {string[]} */
  const places = [];
  for (const m of scoped) {
    for (const g of m.scope.paths ?? []) {
      const segs = g.replace(/\\/g, '/').replace(/^\.\//, '').split('/');
      const wild = segs.findIndex((x) => /[*?]/.test(x));
      const folder = (wild < 0 ? segs : segs.slice(0, wild)).join('/').replace(/\/+$/, '') || g;
      if (!places.includes(folder)) places.push(folder);
    }
  }
  const named = places.slice(0, HINT_MAX_PLACES).map((p) => clip(p, 60));
  if (places.length > named.length) named.push(`${places.length - named.length} more`);
  const words = [scoped.some((m) => m.scope.commands?.length) ? 'some commands' : '', scoped.some((m) => m.scope.prompts?.length) ? 'some prompts' : ''].filter(Boolean);
  const where = [named.length ? `under ${named.join(', ')}` : '', words.length ? `to ${words.join(' and ')}` : ''].filter(Boolean).join('; and ');
  const n = scoped.length;
  return `- ${n} more ${n === 1 ? 'memory applies' : 'memories apply'} only ${where} (not shown here; each comes up when you work there).`;
}

/**
 * Key of a memory in the session's shown list. A subagent's hooks carry the main
 * session's id plus `agent_id`, so its key is qualified by the agent; a newline cannot
 * occur in a memory id (one frontmatter line), so the two never collide.
 * @param {HookInput} input
 * @param {string} id
 * @returns {string}
 */
function shownKey(input, id) {
  return typeof input.agent_id === 'string' && input.agent_id ? `${input.agent_id}\n${id}` : id;
}

/**
 * Was this memory already shown to the agent that fired this hook, this session?
 * @param {import('./scratch.mjs').SessionState} state
 * @param {HookInput} input
 * @param {string} id
 * @returns {boolean}
 */
function wasShown(state, input, id) {
  return state.injected.includes(shownKey(input, id));
}

/**
 * Record a memory as shown to the agent that fired this hook.
 * @param {import('./scratch.mjs').SessionState} state
 * @param {HookInput} input
 * @param {string} id
 * @returns {void}
 */
function markShown(state, input, id) {
  const key = shownKey(input, id);
  if (!state.injected.includes(key)) state.injected.push(key);
}

/**
 * Lines for scoped memories, most recent first, within the per-call budget; the ones
 * shown are marked as injected for this agent, the rest stay unshown for the next matching call.
 * @param {Memory[]} list
 * @param {import('./scratch.mjs').SessionState} state
 * @param {HookInput} input
 * @returns {{ lines: string[], shown: string[], deferred: string[] }}
 */
function injectWithinBudget(list, state, input) {
  if (!list.length) return { lines: [], shown: [], deferred: [] };
  const sorted = [...list].sort(byWhen);
  const lines = ['Project memory:'];
  let used = 100;
  for (const m of sorted) {
    const line = memoryLine(m, false);
    if (lines.length > 1 && used + line.length + 1 > INJECT_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
    markShown(state, input, m.id);
  }
  const more = sorted.length - (lines.length - 1);
  if (more > 0) lines.push(`- ${more} more memories match; they come up at the next matching call.`);
  const shown = sorted.slice(0, lines.length - 1 - (more > 0 ? 1 : 0)).map((m) => m.id);
  return { lines, shown, deferred: sorted.slice(shown.length).map((m) => m.id) };
}

/**
 * Log and announce what was injected for one subject. The subject is worked out only when
 * something was recalled or deferred (a command's strict shape reads the repository).
 * @param {Journal} j
 * @param {{ shown: string[], deferred: string[] }} r
 * @param {string | (() => string)} what  "this prompt", a relative path, a command's strict shape or a checked subagent type
 * @returns {void}
 */
function noteRecalled(j, r, what) {
  if (!r.shown.length && !r.deferred.length) return;
  const subject = typeof what === 'function' ? what() : what;
  if (r.shown.length) {
    j.log('recalled', r.shown, `for ${subject}`);
    j.say(`recalled ${r.shown.map(tag).join(', ')} for ${subject}`);
  }
  if (r.deferred.length) j.log('deferred', r.deferred, `for ${subject}`);
}

/**
 * A status change written by a check, logged and announced.
 * @param {Journal} j
 * @returns {(m: Memory, to: 'retired' | 'stale' | 'active', reason: string) => void}
 */
function noteStatus(j) {
  return (m, to, reason) => {
    if (to === 'retired') {
      j.log('retired', [m.id], reason);
      j.say(`retired ${tag(m.id)} (${clip(reason, 60)})`);
    } else if (to === 'stale') {
      j.log('stale', [m.id], reason);
      j.say(`marked ${tag(m.id)} stale (${clip(reason.replace(/:.*$/, ''), 60)})`);
    } else {
      j.log('revived', [m.id], reason);
    }
  };
}

/**
 * Deny reason for a guard: "<rule>. Why: <why>. Instead: <instead>".
 * @param {Memory} m
 * @returns {string}
 */
function denyReason(m) {
  // an inferred guard with no alternative of its own carries the rule again: do not say it twice
  // nor when the rule already ends with it ("... Always add a new revision instead.")
  const alt = sentence(m.guard?.instead ?? '');
  const same = alt && sentence(m.rule).toLowerCase().endsWith(alt.toLowerCase());
  // "Instead: regenerate it instead." says it twice: drop the trailing word; an instead that says it elsewhere needs no label
  const bare = alt.replace(/[,\s]+instead([.!?])$/i, '$1');
  const instead = !alt || same ? '' : /\binstead\b/i.test(bare) ? ` ${bare}` : ` Instead: ${bare}`;
  return `${sentence(m.rule)} Why: ${sentence(m.why)}${instead} [${m.id}]`;
}

const SESSION_START_MAX_CHARS = 800 * 4; // the contract allows 1,500 tokens; stay well under
/** Stale and needs-review lines shown at session start, most recent first. */
const MAX_REVIEW_LINES = 10;
/** Memories injected by one PreToolUse or UserPromptSubmit call (the contract allows 1,500 tokens; stay well under). */
const INJECT_MAX_CHARS = 800 * 4;

/**
 * How long another session's scratch may sit untouched before SessionStart removes it: a day,
 * or NSIT_SCRATCH_MAX_HOURS (0 and up) when set.
 * @returns {number}
 */
function staleScratchMs() {
  const h = Number((process.env.NSIT_SCRATCH_MAX_HOURS ?? '').trim() || NaN);
  return Number.isFinite(h) && h >= 0 ? h * 3600 * 1000 : STALE_SESSION_MS;
}

/** @type {Handler} Run `check`, then inject the capture protocol, global memories and review lines (bounded). */
async function onSessionStart(input, ctx, j) {
  // scratch of sessions that never reached SessionEnd, untouched for a day; and learned lines of an older format
  removeStaleSessions(ctx.dataDir, input.session_id, staleScratchMs());
  purgeOldLearned(ctx.projectDir);
  const { runCheck, brokenAnchor, waitingBranch } = await loadCheck();
  if (input.source === 'clear') {
    // a cleared conversation starts over: its scratch (shown list, recent failures, counts) goes
    deleteState(ctx.dataDir, input.session_id);
  } else if (input.source === 'compact') {
    const state = loadState(ctx.dataDir, input.session_id);
    if (state.injected.length) {
      state.injected = [];
      saveState(ctx.dataDir, input.session_id, state);
    }
  }
  const { memories, changes } = runCheck(ctx.projectDir, false);
  // first-run hint, only where the plugin has never kept anything (no memory, no history);
  // written now, so the proposal read below already sees its starter rule
  const firstRun = input.source === 'startup' && !memories.length && !historySize(ctx.projectDir) && (await loadFirstRun()).firstRunHint(ctx.projectDir, j);
  if (firstRun) j.flush();
  const globals = memories.filter((m) => m.status === 'active' && m.scope.global).sort(byWhen);
  const review = memories.filter((m) => m.status === 'stale' || waitingBranch(m, ctx.projectDir)).sort(byWhen);
  const hint = redact(scopedHint(memories), ctx.projectDir);
  let used = PROTOCOL.length + 200 + hint.length;
  /** @type {string[]} */
  const memLines = [];
  for (const m of globals) {
    const line = redact(memoryLine(m, true), ctx.projectDir);
    if (used + line.length + 1 > SESSION_START_MAX_CHARS) break;
    memLines.push(line);
    used += line.length + 1;
  }
  /** @type {string[]} */
  const reviewLines = [];
  for (const m of review.slice(0, MAX_REVIEW_LINES)) {
    const branch = m.status === 'stale' ? null : waitingBranch(m, ctx.projectDir);
    const broken = !branch && m.anchors ? brokenAnchor(m.anchors, ctx.projectDir, true) : null;
    const what = branch ? `waits for branch ${branch}, which does not exist here` : broken ? broken.reason : 'an anchor is broken';
    const line = redact(`- ${branch ? 'Needs review' : 'Stale, needs review'} (not true until verified; supersede or retire it) [${m.id}]: "${clip(m.rule, 120)}", ${what}.`, ctx.projectDir);
    if (used + line.length + 1 > SESSION_START_MAX_CHARS) break;
    reviewLines.push(line);
    used += line.length + 1;
  }
  const lines = [PROTOCOL];
  if (memLines.length) lines.push('', 'Project memories:', ...memLines);
  if (memLines.length < globals.length) lines.push(`- ${globals.length - memLines.length} more active memories not shown; run \`nsit list\` to see them.`);
  if (hint) lines.push(...(memLines.length ? [] : ['']), hint);
  if (reviewLines.length) lines.push('', ...reviewLines);
  if (reviewLines.length < review.length) lines.push(`- ${review.length - reviewLines.length} more memories need review; run \`nsit list --all\`.`);
  if (memLines.length) {
    const shown = globals.slice(0, memLines.length).map((m) => m.id);
    j.log('recalled', shown, `${shown.length} at session start${reviewLines.length ? `, ${reviewLines.length} need review` : ''}`);
    j.say(`recalled ${shown.length} project rule${shown.length === 1 ? '' : 's'}${reviewLines.length ? `, ${reviewLines.length} need review` : ''}`);
  } else if (reviewLines.length) {
    j.say(`${reviewLines.length} project rule${reviewLines.length === 1 ? ' needs' : 's need'} review`);
  }
  // a waiting proposal is mentioned at the start of 3 sessions, then only `nsit proposals`, status
  // and the review show it: a reminder that never stops reads as a nag
  const history = readHistory(ctx.projectDir);
  /** @type {Map<string, Set<string>>} */
  const remindedIn = new Map();
  for (const e of history) {
    if (e.type !== 'reminded' || !Array.isArray(e.ids)) continue;
    for (const id of e.ids) {
      const seen = remindedIn.get(id) ?? new Set();
      seen.add(e.session ?? '');
      remindedIn.set(id, seen);
    }
  }
  const proposals = pendingProposals(ctx.projectDir, memories, (await loadLint()).contradicts, undefined, history)
    .filter((p) => (remindedIn.get(p.id)?.size ?? 0) < PROPOSAL_REMINDERS || remindedIn.get(p.id)?.has(shortSession(input)));
  if (proposals.length) j.log('reminded', proposals.map((p) => p.id), `${proposals.length} waiting proposal${proposals.length === 1 ? '' : 's'} mentioned at session start`);
  if (proposals.length) {
    const n = proposals.length;
    const inferred = proposals.filter((p) => p.source?.startsWith('inferred from')).length;
    const learned = proposals.filter((p) => p.source?.startsWith('seen in')).length;
    if (!inferred && !learned) lines.push('', `- ${n} rule${n === 1 ? '' : 's'} the user stated in earlier sessions ${n === 1 ? 'was' : 'were'} not saved (\`nsit proposals\`). Act on them only when the user asks.`);
    else {
      const stated = n - inferred - learned;
      const from = [stated ? `${stated} stated by the user in earlier sessions` : '', inferred ? `${inferred} inferred from the repository` : '', learned ? `${learned} learned from failures in earlier sessions` : ''].filter(Boolean).join(', ');
      lines.push('', `- ${n} suggested rule${n === 1 ? ' is' : 's are'} not saved (${from}; \`nsit proposals\`). Act on them only when the user asks.`);
    }
    // on the first run the hint already named its starter rules
    if (!firstRun || n > inferred) {
      // "unsaved" reads as the user's own words: only when a rule they stated waits
      const stated = n - inferred - learned;
      j.say(stated ? `${n} unsaved rule${n === 1 ? '' : 's'} from earlier sessions: ${REVIEW_COMMAND}` : `${n} suggested rule${n === 1 ? ' is' : 's are'} waiting: ${REVIEW_COMMAND}`);
    }
  }
  // a rule the session review says the user reversed, still active: said for a day, so the user can
  // confirm and the rule is retired or replaced in front of them (the review itself never retires)
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  /** @type {Map<string, string>} */
  const reversed = new Map();
  for (const e of history) {
    const id = e.type === 'outdated' ? e.ids?.[0] : undefined;
    if (!id || Date.parse(e.t) < dayAgo) continue;
    const m = memories.find((x) => x.id === id && x.status === 'active');
    if (m) reversed.set(id, (/\((.*)\); not retired$/.exec(e.detail ?? '')?.[1] ?? 'the user changed it').slice(0, 120));
  }
  for (const [id, why] of [...reversed].slice(0, 2)) {
    lines.push('', `- [${id}] may be out of date: the review of an earlier session found that ${why}. It is still active. Tell the user in your first reply and ask whether to retire or replace it; when they say so, \`nsit retire ${id} --reason "<why>"\` or a --supersedes is allowed.`);
  }
  if (reversed.size) j.say(`${reversed.size} rule${reversed.size === 1 ? '' : 's'} may be out of date: ${[...reversed.keys()].slice(0, 2).map(tag).join(' ')}`);
  const status = noteStatus(j);
  const byIdAll = new Map(memories.map((m) => [m.id, m]));
  for (const c of changes) {
    const m = byIdAll.get(c.id);
    if (m) status(m, c.to, c.reason);
  }
  return context('SessionStart', lines.join('\n'));
}

/** SubagentStart context: the contract allows 1,000 tokens; stay under, as SessionStart does. */
const SUBAGENT_START_MAX_CHARS = 900 * 4;

/** @type {Handler} Give a starting subagent the active global memories (SessionStart context does not reach it). */
async function onSubagentStart(input, ctx, j) {
  const all = loadMemories(ctx.projectDir);
  const globals = all.filter((m) => m.status === 'active' && m.scope.global).sort(byWhen);
  if (!globals.length) return undefined;
  // with project-wide memories to give, one line also says where scoped ones apply
  const hint = redact(scopedHint(all), ctx.projectDir);
  const { stillActive } = await loadCheck();
  const status = noteStatus(j);
  // room for the heading and the closing "more" line
  let used = 200 + hint.length;
  /** @type {string[]} */
  const memLines = [];
  /** @type {string[]} */
  const shown = [];
  let more = 0;
  for (const m of globals) {
    // past the budget the rest are counted, not checked: point-of-use checks stay bounded
    if (more) { more++; continue; }
    if (!stillActive(m, ctx.projectDir, status)) continue;
    const line = redact(memoryLine(m, true), ctx.projectDir);
    if (used + line.length + 1 > SUBAGENT_START_MAX_CHARS) { more = 1; continue; }
    memLines.push(line);
    shown.push(m.id);
    used += line.length + 1;
  }
  if (!memLines.length) return undefined;
  const lines = ['Project memories:', ...memLines];
  if (more) lines.push(`- ${more} more active memories not shown; run \`nsit list\` to see them.`);
  if (hint) lines.push(hint);
  const type = agentLabel(input.agent_type, ctx.projectDir);
  const who = type ? `subagent ${type}` : 'a subagent';
  j.log('recalled', shown, `${shown.length} for ${who}`);
  j.say(`recalled ${shown.length} project rule${shown.length === 1 ? '' : 's'} for ${who}`);
  return context('SubagentStart', lines.join('\n'));
}

// A lift request: a lift verb aimed at a rule word or a memory id ("remove the force push
// rule", "retire never-force-push-main"), or a rule word followed by a lift phrase ("the
// force push guard can go"). Memory, block, lock are not rule words: "change the memory
// limit" is not a lift. A negation just before the verb ("do not remove") cancels it.
const LIFT_VERB = /\b(?:retir(?:e|ing)|remov(?:e|ing)|delet(?:e|ing)|drop(?:ping)?|lift(?:ing)?|scrap(?:ping)?|disabl(?:e|ing)|turn(?:ing)? off|switch(?:ing)? off|unblock|stop blocking|stop enforcing|clear|override|replace|update|change|relax|allow)\b/gi;
const RULE_WORD = /\b(?:rule|guard|freeze|policy|restriction|ban)s?\b/i;
const LIFT_AFTER = /\b(?:rule|guard|freeze|policy|restriction|ban)s?\b[^\n]{0,80}?\b(retire[ds]?|remove[ds]?|lift(?:ed)?|disable[ds]?|turn(?:ed)? off|unblock(?:ed)?|no longer applies|can go|is over)\b/gi;
const NEGATED = /\b(?:not|never|don'?t|no)\b(?:\s+\S+){0,2}\s*$/i;
/** Words too common to point at one memory. */
const LIFT_STOPWORDS = new Set('the and for with about this that these those from into onto our your you please now today again just any all never always use using run running directly not can should must get let make its are was were has have had will would there here them they then than when what which who why how also only some other new old out off one may might want need ask asked keep stop rule rules guard guards freeze policy restriction ban retire remove delete drop lift disable turn switch unblock blocking enforcing clear override replace update change relax allow'.split(' '));

/**
 * Significant words of a text, lower-cased and crudely stemmed ("pushing" -> "push").
 * @param {string} text
 * @returns {Set<string>}
 */
function liftWords(text) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const w = raw.length > 5 && raw.endsWith('ing') ? raw.slice(0, -3) : raw.length > 4 && raw.endsWith('es') ? raw.slice(0, -2) : raw.length > 3 && raw.endsWith('s') ? raw.slice(0, -1) : raw;
    if (w.length >= 3 && !LIFT_STOPWORDS.has(w) && !LIFT_STOPWORDS.has(raw)) out.add(w);
  }
  return out;
}

/**
 * Ids of the guarded memories a user prompt asks to retire or lift. Each clause is read
 * on its own; a clause counts when it holds an un-negated lift request, and it points at a
 * memory by its id or by a word it shares with the memory's id, rule text or guard pattern.
 * @param {string} prompt
 * @param {Memory[]} guarded
 * @returns {string[]}
 */
function liftedIds(prompt, guarded) {
  if (!guarded.length) return [];
  /** @type {Set<string>} */
  const ids = new Set();
  for (const clause of prompt.split(/[.!?;,\n]+|\bbut\b/i)) {
    const lower = clause.toLowerCase();
    const named = guarded.filter((m) => lower.includes(m.id.toLowerCase()));
    let asks = false;
    for (const v of clause.matchAll(LIFT_VERB)) {
      if (NEGATED.test(clause.slice(0, v.index))) continue;
      const rest = clause.slice(v.index + v[0].length, v.index + v[0].length + 80);
      if (RULE_WORD.test(rest) || named.some((m) => rest.toLowerCase().includes(m.id.toLowerCase()))) { asks = true; break; }
    }
    if (!asks) {
      for (const a of clause.matchAll(LIFT_AFTER)) {
        const verbAt = a.index + a[0].length - a[1].length;
        if (!NEGATED.test(clause.slice(0, verbAt))) { asks = true; break; }
      }
    }
    if (!asks) continue;
    // "retire that rule": the clause that asks may leave the topic to the sentence before it
    const own = liftWords(clause);
    const words = own.size ? own : liftWords(prompt);
    for (const m of guarded) {
      if (named.includes(m)) { ids.add(m.id); continue; }
      const theirs = liftWords(`${m.id.replace(/-/g, ' ')} ${m.rule} ${m.guard?.pattern ?? ''}`);
      if ([...words].some((w) => theirs.has(w))) ids.add(m.id);
    }
  }
  return [...ids];
}

// The plan changed, said in plain words: "change of plan, we are switching to pnpm", "never mind
// that, hard dependencies are fine now", "actually run gofmt directly instead of make fmt".
export const REVERSAL_CUE = /\b(?:change of plans?|chang(?:ed?|ing) (?:my|our|its|their|the) (?:mind|plans?|decision)|never ?mind (?:that(?=\s*[,.;:]|\s*$)|what i said|(?:that|the) (?:rule|ban))|scrap that|forget (?:that|what i said)|no longer (?:need(?:ed|s)?|appl(?:y|ies)|us(?:e|ing)|required|necessary|holds?|valid|banned|forbidden|blocked|a rule|the rule)|not? any ?more|(?:is|are|it'?s|that'?s) (?:fine|ok|okay|allowed|permitted) (?:(?!but\b|and\b|so\b)[^\s,.;:!?]+ ){0,5}?(?:(?<!\bfor )now|again|after all|from now on|going forward|from here on|to use)|we(?:'re| are) (?:switching|moving|migrating|going back) (?:(?:back|over|it|us|everything|(?:the|this) (?:repo|project|team|build|ci|codebase)) )?to|switch(?:ing|ed)? (?:(?:back|over|it|us|everything|(?:the|this) (?:repo|project|team|build|ci|codebase)) )?to|lift(?:ing|ed)? (?:that|the|this|my|our) |overrid(?:e|es|ing) (?:that|the|this|my|our) (?:rule|ban|guard|decision)|revers(?:e|es|ing|ed) (?:that|the|this|my|our) (?:rule|ban|decision|policy))\b/i;
/** A sentence that asks: it ends in a question mark or opens with a question word. */
const ASKS = /\?\s*$|^\s*(?:(?:ok(?:ay)?|so|and|but|wait|actually|hmm|hey)[, ]+)?(?:what|why|did|do|does|should|where|which|how|who|when|whose|is|are|was|were|have|has|can|could|would)\b/i;
/** A sentence that reports what something else says. */
const REPORTS = /\b(?:says?|said|states?|mentions?|claims?|reads|shows?|suggests?|according to)\b/i;
const NEW_PLAN_CUE = /\b(?:from now on|from today|going forward|from here on)\b/i;

/**
 * Guarded memories the prompt reverses in plain words, with no "retire the rule" in it: it
 * contradicts the rule outright, or it says the plan changed and names at least two of the
 * rule's own words. `sure` holds the ones clear enough to tell Claude about; the rest are only
 * allowed to be replaced, so a supersede the user asked for is never denied as tampering.
 * @param {string} prompt
 * @param {Memory[]} guarded
 * @param {{ contradicts: (rule: string, text: string) => boolean, polarConflict: (a: string, b: string) => boolean }} lint
 * @returns {{ ids: string[], sure: Memory[] }}
 */
function flippedMemories(prompt, guarded, lint) {
  /** @type {string[]} */
  const ids = [];
  /** @type {Memory[]} */
  const sure = [];
  // only what the user states can change a rule: a question never does, and a sentence that
  // reports what something says ("the README says always run npm install") is not their decision
  const sentences = prompt.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim() && !ASKS.test(s));
  const stated = sentences.join(' ');
  const declared = sentences.filter((s) => !REPORTS.test(s)).join(' ');
  if (!stated) return { ids, sure };
  const reversal = REVERSAL_CUE.test(stated);
  const cue = reversal || NEW_PLAN_CUE.test(stated);
  const words = cue ? liftWords(stated) : new Set();
  // saying the opposite only counts when the sentence reads as a standing decision: "run npm install"
  // or "npm install took 40 seconds" names the banned thing without deciding anything
  const lasting = Boolean(declared) && Boolean(durableSignal(declared));
  // a rule the user states this turn as a firm decision ("from now on", "we decided") on the same subject ("API responses use camelCase
  // field names" against a guarded "... snake_case ...") may replace the old rule: Claude is told
  // to retire it when they cannot both hold, so that retire is the user's ask, not tampering
  const decisions = lasting ? sentences.filter((s) => !REPORTS.test(s) && durableSignal(s) === 'strong') : [];
  for (const m of guarded) {
    const opposite = lasting && (lint.contradicts(m.rule, declared) || lint.polarConflict(m.rule, declared));
    const sameSubject = !opposite && decisions.some((s) => relatedScore(m.rule, s) > 0);
    const theirs = cue && !opposite ? liftWords(`${m.id.replace(/-/g, ' ')} ${m.rule} ${m.guard?.pattern ?? ''}`) : new Set();
    const both = [...words].filter((w) => theirs.has(w));
    const shared = both.length;
    // "change of plan, pnpm is fine now": one shared word is enough when it is the very thing the
    // guard bans and the sentence says in so many words that it is fine
    const allowsIt = reversal && shared === 1 && (m.guard?.pattern ?? '').toLowerCase().includes(both[0])
      && new RegExp(`(?<![\\w-])${both[0]}(?:s|es)?(?![\\w-])[^.!?\\n]{0,24}\\b(?:is|are)\\s+(?:fine|ok|okay|allowed|permitted)\\b`, 'i').test(stated);
    if (!opposite && shared < 2 && !allowsIt && !sameSubject) continue;
    ids.push(m.id);
    if (opposite || reversal) sure.push(m);
  }
  return { ids, sure };
}

/**
 * The active memory a prompt says again, if any. A prompt that contradicts it ("use
 * npm" against "use yarn, not npm") is a new decision, not a restatement, and a memory
 * whose end condition is met or whose anchor broke is retired or marked stale here
 * instead of matching.
 * @param {Memory[]} active
 * @param {string} prompt
 * @param {RunContext} ctx
 * @param {(m: Memory, to: 'retired' | 'stale' | 'active', reason: string) => void} status
 * @returns {Promise<Memory | undefined>}
 */
async function restatedMemory(active, prompt, ctx, status) {
  const hits = active.filter((m) => m.status === 'active' && restates(m.rule, prompt));
  if (!hits.length) return undefined;
  const { contradicts, polarConflict } = await loadLint();
  const { stillActive } = await loadCheck();
  // "never mind that, X is fine now" shares the rule's words and says the opposite: a new decision
  if (REVERSAL_CUE.test(prompt)) return undefined;
  return hits.find((m) => !contradicts(m.rule, prompt) && !polarConflict(m.rule, prompt) && stillActive(m, ctx.projectDir, status));
}

/** Longest restated-rule line, in characters: 80 tokens. */
const RESTATED_MAX_CHARS = 80 * 4;

/**
 * The line telling Claude a memory was restated, with the rule clipped to fit RESTATED_MAX_CHARS.
 * @param {Memory} m
 * @returns {string}
 */
function restatedLine(m) {
  const line = (/** @type {string} */ rule) => `The user just restated active memory [${m.id}] ("${rule}"), so it was not followed. Follow it now and do not save it again; if its wording or scope let it slip, fix it with \`nsit remember --supersedes ${m.id}\`.`;
  const room = Math.min(100, Math.max(20, RESTATED_MAX_CHARS - line('').length));
  return line(clip(m.rule, room));
}

/** @type {Handler} Inject prompt-scoped memories; flag durable decisions. */
async function onUserPromptSubmit(input, ctx, j) {
  // strip app reminders and unwrap harness prompt envelopes so only the user's words are checked
  const userPrompt = extractUserPrompt(typeof input.prompt === 'string' ? input.prompt : '');
  const state = loadState(ctx.dataDir, input.session_id);
  const safePrompt = redact(head(userPrompt, 90), ctx.projectDir);
  state.pending = []; // a new turn starts
  state.written = [];
  state.signal = '';
  state.remembered = false;
  state.lessonsAsked = [];
  const lines = [];
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  const guardedActive = isMachinePrompt(userPrompt) ? [] : active.filter((m) => !!m.guard);
  const flipped = guardedActive.length ? flippedMemories(head(userPrompt, 2000), guardedActive, await loadLint()) : { ids: [], sure: [] };
  state.liftIds = [...new Set([...liftedIds(head(userPrompt, 2000), guardedActive), ...flipped.ids])];
  const matched = memoriesForPrompt(active, userPrompt).filter((m) => !wasShown(state, input, m.id));
  const stillActive = matched.length ? (await loadCheck()).stillActive : null;
  const status = noteStatus(j);
  const injected = injectWithinBudget(matched.filter((m) => !!stillActive && stillActive(m, ctx.projectDir, status)), state, input);
  lines.push(...injected.lines);
  noteRecalled(j, injected, 'this prompt');
  const signal = durableSignal(head(userPrompt, 4000));
  const repeated = signal ? await restatedMemory(active, head(userPrompt, 4000), ctx, status) : undefined;
  if (repeated) {
    // the rule is already saved: saying it again means it was not followed, not that it is new
    j.log('repeated', [repeated.id], 'the user restated an active memory');
    j.say(`you restated ${tag(repeated.id)}; told Claude it was not followed`);
    lines.push(restatedLine(repeated));
    saveState(ctx.dataDir, input.session_id, state);
    return context('UserPromptSubmit', redact(lines.join('\n'), ctx.projectDir));
  }
  if (signal) {
    // the 90-character clip already kept for a strong signal; a weak one keeps no prompt text at all
    state.signal = signal === 'strong' ? `"${clip(safePrompt, 90)}"` : 'weak';
    j.log('nudged', undefined, signal === 'strong' ? `strong signal: ${state.signal}` : 'weak signal');
  }
  if (signal === 'strong') state.pending.push({ kind: 'decision', detail: clip(safePrompt, 90) });
  if (signal === 'strong') {
    lines.push('If this states a lasting project rule or decision, record it with `nsit remember` and edit any CLAUDE.md line it contradicts in place now; otherwise ignore this note.', SAVE_SKELETON);
  } else if (signal) {
    lines.push('If this states a lasting project rule or decision, record it with `nsit remember`; otherwise ignore this note.');
  }
  // the user changed a guarded rule in plain words: say that replacing it is what they asked for
  for (const m of flipped.sure.slice(0, 2)) {
    lines.push(`If this changes active memory [${m.id}] ("${clip(m.rule, 90)}"), the user is asking for that: save the new decision with \`nsit remember ... --supersedes ${m.id}\`, or lift it with \`nsit retire ${m.id} --reason "<why>"\`. Both are allowed for this turn.`);
  }
  // said about something a memory already covers: name it, so a changed rule replaces the old one
  if (signal) {
    const about = active.find((m) => m.kind !== 'lesson' && !flipped.sure.includes(m) && sameTopic(m.rule, head(userPrompt, 2000)));
    if (about) lines.push(`Active memory [${about.id}] is about the same thing ("${clip(about.rule, 90)}"): if this replaces or restates it, save with \`--supersedes ${about.id}\`.`);
  }
  // a freeze or a version-bound rule saved without its end is recalled long after it stopped being true
  if (signal && NAMES_AN_END.test(head(userPrompt, 4000))) lines.push(EXPIRY_HINT);
  saveState(ctx.dataDir, input.session_id, state);
  return context('UserPromptSubmit', redact(lines.join('\n'), ctx.projectDir));
}

const FILE_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
/** Files kept between sessions: the store, CLAUDE.md / CLAUDE.local.md / AGENTS.md at any depth, .claude/rules. */
const KEPT_FILE = /(?:^|\/)(?:CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md)$|(?:^|\/)\.claude\/(?:memory|memory\.local|rules)\//i; // any letter case: many file systems ignore it

/**
 * @param {string} p a path, absolute or relative
 * @returns {boolean}
 */
function isKeptFile(p) {
  return KEPT_FILE.test(p.split(path.sep).join('/'));
}

/**
 * A kept file as a notice and the history name it: its kind, never a folder from the command.
 * @param {string} p
 * @returns {string}
 */
function keptLabel(p) {
  const m = /(?:^|\/)(CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md)$/i.exec(p.split(path.sep).join('/'));
  if (m) return m[1];
  const d = /(?:^|\/)\.claude\/(memory|memory\.local|rules)\//i.exec(p.split(path.sep).join('/'));
  return d ? `.claude/${d[1].toLowerCase()}` : 'a kept file';
}

/**
 * Deny output for the secret write guard, or undefined (docs/CONTRACT.md section 3).
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @param {RunContext} ctx
 * @param {string} [cwd] folder the command runs in
 * @returns {{ out: HookOutput, kind: string, where: string } | undefined}
 */
export function secretWriteDenial(tool, ti, ctx, cwd) {
  /** @type {string} */
  let text = '';
  let where = '';
  if (tool === 'Bash' && typeof ti.command === 'string') {
    const kept = [...bashWritesAnywhere(ti.command, ctx.projectDir, cwd).filter(isKeptFile).map((f) => relativeToProject(f, ctx.projectDir) ?? f), ...bashInlineCodeFiles(ti.command).filter(isKeptFile)];
    if (runsNsit(ti.command)) { text = ti.command; where = 'an nsit command'; }
    else if (kept.length) { text = ti.command; where = kept[0]; }
  } else if (tool !== 'Read' && FILE_TOOLS.includes(tool)) {
    const file = typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
    const rel = file ? relativeToProject(file, ctx.projectDir) ?? file : '';
    if (rel && isKeptFile(rel)) {
      const edits = Array.isArray(ti.edits) ? ti.edits.map((e) => (e && typeof e.new_string === 'string' ? e.new_string : '')) : [];
      text = [ti.content, ti.new_string, ti.new_source, ...edits].filter((x) => typeof x === 'string').join('\n');
      where = rel;
    }
  }
  if (!text) return undefined;
  const hits = findSecrets(text, ctx.projectDir);
  if (!hits.length) return undefined;
  const reason = `This would keep a secret (${hits[0].kind}) in ${where}. Instead: name the variable or file that holds the value, never the value itself.`;
  return { out: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }, kind: hits[0].kind, where };
}

/**
 * Key for a Bash command in session scratch: it pairs a PreToolUse with its PostToolUse.
 * A plain FNV-1a hash plus the length, so no hook pays for loading node:crypto.
 * @param {string} command
 * @returns {string}
 */
function commandKey(command) {
  return `${fnv1a(command).toString(16)}-${command.length}`;
}

/**
 * A command as a notice and the history name it: its strict shape (docs/CONTRACT.md section
 * 3: vocabulary words and names found in the repository only), or `a command`.
 * @param {string} command
 * @param {RunContext} ctx
 * @param {string | undefined} cwd
 * @returns {string}
 */
function commandStart(command, ctx, cwd) {
  return commandShape(command, { cwd, projectDir: ctx.projectDir }) ?? 'a command';
}

/**
 * Before a Bash call that runs nsit: remember where the history ends, so the
 * entries the CLI appends can be announced after it ran.
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @param {string} command
 * @param {boolean} denied
 * @returns {void}
 */
function noteNsitCall(input, ctx, command, denied) {
  const remember = runsNsitRemember(command);
  if (denied && !remember) return;
  const state = loadState(ctx.dataDir, input.session_id);
  if (remember) state.remembered = true; // an attempt, even a refused or denied one
  if (!denied) state.cliOffsets[commandKey(command)] = historySize(ctx.projectDir);
  saveState(ctx.dataDir, input.session_id, state);
}

/**
 * After a Bash call that ran nsit: announce what the CLI recorded (saved, retired, stale).
 * @param {RunContext} ctx
 * @param {import('./scratch.mjs').SessionState} state
 * @param {string} command
 * @param {Journal} j
 * @returns {void}
 */
function announceCli(ctx, state, command, j) {
  const key = commandKey(command);
  const offset = state.cliOffsets[key];
  if (offset === undefined) return;
  delete state.cliOffsets[key];
  for (const part of cliNoticeParts(readHistory(ctx.projectDir, offset).filter((e) => e.via === 'cli'))) j.say(part);
}

/**
 * Canonical absolute path for comparing memory file targets the way the file system does:
 * symlinks resolved (/var vs /private/var), and lower-cased on a volume that ignores
 * letter case, so `.Claude/Memory/X.md` is the same file as `.claude/memory/x.md` there.
 * @param {string} p
 * @returns {string}
 */
function canonical(p) {
  const abs = path.resolve(p);
  let real = abs;
  try { real = fs.realpathSync(abs); } catch {
    try { real = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch { /* keep abs */ }
  }
  let dir = path.dirname(real);
  for (let i = 0; i < 40 && !fs.existsSync(dir); i++) dir = path.dirname(dir);
  return foldsCase(dir) ? real.toLowerCase() : real;
}

/**
 * Does this text declare memory id `id` in frontmatter (`id: <id>`)?
 * @param {string} text
 * @param {string} id
 * @returns {boolean}
 */
function declaresId(text, id) {
  return new RegExp(`id:[ \\t]*["']?${escapeRegExp(id)}(?![\\w-])`).test(text);
}

/**
 * Does a replacement guard (the raw `--guard` JSON of `nsit remember --supersedes`) keep
 * the old one in force: same tool, same pattern, and still blocking if the old one blocks?
 * @param {Memory} old
 * @param {string | null} raw
 * @returns {boolean}
 */
function keepsGuard(old, raw) {
  if (!old.guard || raw === null) return false;
  /** @type {import('./types.mjs').Guard | undefined} */
  let next;
  try { next = asGuard(JSON.parse(raw)); } catch { return false; }
  if (!next || next.tool !== old.guard.tool || next.pattern !== old.guard.pattern || (next.content ?? '') !== (old.guard.content ?? '')) return false;
  return guardMode(old) !== 'block' || next.mode === 'block';
}

/**
 * Prevent Claude from deleting, editing or silently retiring an active guarded memory
 * without an explicit user request. Direct edits/deletes of guarded memory files, and
 * writes of another memory file claiming a guarded memory's id, are always denied;
 * `nsit retire`, or `--supersedes` with a guard that is dropped or weaker (another tool
 * or pattern, or watch instead of block), requires the user to have asked to lift that
 * memory in the current turn.
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @param {Memory[]} active
 * @param {RunContext} ctx
 * @param {string} sessionId
 * @param {string | undefined} cwd
 * @param {(m: Memory) => Promise<boolean>} live
 * @returns {Promise<HookOutput | undefined>}
 */
async function guardTamperDenial(tool, ti, active, ctx, sessionId, cwd, live) {
  const guarded = active.filter((m) => !!m.guard);
  if (!guarded.length) return undefined;
  /** @type {Map<string, Memory>} */
  const byFile = new Map();
  /** @type {Map<string, Memory>} */
  const byId = new Map();
  /** @type {Set<string>} */
  const memoryDirs = new Set([canonical(path.join(ctx.projectDir, SHARED_DIR)), canonical(path.join(ctx.projectDir, LOCAL_DIR))]);
  for (const m of guarded) {
    byFile.set(canonical(m.file), m);
    byId.set(m.id, m);
    memoryDirs.add(path.dirname(canonical(m.file)));
  }
  /**
   * A live guarded memory whose id the text declares, written to a memory folder file that is not its own.
   * @param {string} target canonical path
   * @param {string} text
   * @returns {Promise<Memory | undefined>}
   */
  const shadowed = async (target, text) => {
    if (!text || !memoryDirs.has(path.dirname(target))) return undefined;
    for (const m of guarded) {
      if (byFile.get(target) !== m && declaresId(text, m.id) && await live(m)) return m;
    }
    return undefined;
  };
  /** @param {Memory} m */
  const shadowReason = (m) => `Cannot write another memory file that claims the id of active guarded memory [${m.id}]: it would replace the guard. Guards can only be retired with the user's explicit request via \`nsit retire\`.`;
  /**
   * @param {string} reason
   * @returns {HookOutput}
   */
  const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

  if (tool !== 'Read' && FILE_TOOLS.includes(tool)) {
    const file = typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
    const target = file ? canonical(path.resolve(ctx.projectDir, file)) : '';
    if (target && target === canonical(strikesPath(ctx.projectDir))) {
      return deny('Cannot edit the guard strike log directly: it is how a warned guard knows to block. A guard is lifted only when the user asks, via `nsit retire`.');
    }
    const hit = target ? byFile.get(target) : undefined;
    if (hit && await live(hit)) {
      return deny(`Cannot edit active guarded memory [${hit.id}] directly. Guards can only be retired with the user's explicit request via \`nsit retire\`, or automatically when their end condition is met.`);
    }
    const text = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e?.new_string) : [])]
      .filter((x) => typeof x === 'string').join('\n');
    const shadow = target ? await shadowed(target, text) : undefined;
    if (shadow) return deny(shadowReason(shadow));
  } else if (tool === 'Bash' && typeof ti.command === 'string') {
    const targets = [
      ...bashWritesAnywhere(ti.command, ctx.projectDir, cwd),
      ...bashInlineCodeFiles(ti.command).map((f) => path.resolve(cwd || ctx.projectDir, f)),
    ];
    const strikes = canonical(strikesPath(ctx.projectDir));
    for (const t of targets) {
      const c = canonical(t);
      if (c === strikes || strikes.startsWith(c + path.sep)) {
        return deny('Cannot modify or delete the guard strike log directly: it is how a warned guard knows to block. A guard is lifted only when the user asks, via `nsit retire`.');
      }
      const hit = byFile.get(c);
      if (hit && await live(hit)) {
        return deny(`Cannot modify or delete active guarded memory [${hit.id}] directly. Guards can only be retired with the user's explicit request via \`nsit retire\`, or automatically when their end condition is met.`);
      }
      const shadow = await shadowed(c, ti.command);
      if (shadow) return deny(shadowReason(shadow));
    }
    const tamperIds = nsitGuardTamperIds(ti.command);
    if (tamperIds.length) {
      const state = loadState(ctx.dataDir, sessionId);
      for (const t of tamperIds) {
        const hit = byId.get(t.id);
        if (!hit || state.liftIds.includes(hit.id) || keepsGuard(hit, t.guard) || !await live(hit)) continue;
        return deny(`Cannot retire, unguard or weaken active guarded memory [${hit.id}] without the user asking (a --supersedes must keep the same guard tool and pattern, and block if it blocks). Tell the user this rule stands in the way: when they say to lift or change it, \`nsit retire ${hit.id} --reason ...\` or a --supersedes is allowed in that turn.`);
      }
    }
  }
  return undefined;
}

const ALLOW_REASON = 'never-say-it-twice: its own nsit command (reads, or writes only its memory store)';

/**
 * @typedef {object} LearnedHit
 * @property {string} key       entry in the once-per-session shown list
 * @property {string} line      the context line
 * @property {string | null} proposal  text of its proposal, to see whether the user settled it
 * @property {() => void} note  log and announce it
 */

/**
 * The warning before a call whose tool and shape failed with one error in two or more earlier sessions.
 * @param {string} shape
 * @param {number} n
 * @param {string} last ISO time
 * @returns {string}
 */
function failedBeforeLine(shape, n, last) {
  return `Before you run it: \`${shape}\` failed with the same error in ${n} earlier sessions here, last on ${day(last)}. Do not retry it unchanged; change the approach or tell the user.`;
}

/**
 * Context lines recalled from failures of earlier sessions for this call: lesson candidates
 * whose failed shape is this Bash command's shape, and the same failure seen in two or more
 * earlier sessions. Context only, never a deny; once per session per candidate or signature
 * for the agent that fired the hook; within the per-call budget. The history is read only
 * when something matched.
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @param {Journal} j
 * @param {() => import('./scratch.mjs').SessionState} getState
 * @param {number} used   characters of context this call already holds
 * @param {boolean} lessons  false when an active memory already covers this command (the memory takes over)
 * @returns {string[]}
 */
function learnedRecall(input, ctx, j, getState, used, lessons) {
  // nothing learned yet: no shape, no read (this runs on every Bash and Agent call)
  if (!hasLearned(ctx.projectDir)) return [];
  const tool = input.tool_name ?? '';
  const lessonsAll = tool === 'Bash' ? readLessons(ctx.projectDir) : [];
  const failures = readFailures(ctx.projectDir);
  // compared with the stored shapes only: a name counts when a stored shape holds it, no file is read
  const known = knownWords([...lessonsAll.map((c) => c.failed), ...failures.filter((f) => f.tool === tool).map((f) => f.shape)]);
  const shape = currentShape(tool, input.tool_input ?? {}, known);
  if (!shape) return [];
  const session = shortSession(input);
  /** @type {LearnedHit[]} */
  const hits = [];
  // a known fix for this shape replaces the bare failure warning (or a memory already covers it)
  const fixes = lessonsAll.filter((c) => c.failed === shape);
  if (lessons) {
    for (const c of fixes) {
      if (!c.sessions.some((x) => x !== session)) continue;
      hits.push({
        key: learnedKey('lesson', [c.failed, c.worked]),
        line: `Earlier here (${day(c.t)}) \`${c.failed}\` failed and \`${c.worked}\` worked.`,
        proposal: lessonProposalText(c),
        note: () => {
          j.log('recalled', undefined, `lesson candidate for ${c.failed}: ${c.worked} worked`);
          j.say(`recalled an earlier fix for ${c.failed}`);
        },
      });
    }
  }
  const worst = fixes.length ? null : repeatedFailure(earlierFailures(failures, tool, shape, session));
  if (worst) {
    const w = worst;
    hits.push({
      key: learnedKey('failed', [tool, shape, w.error]),
      line: failedBeforeLine(shape, w.n, w.last),
      proposal: failureProposalText(shape),
      note: () => {
        j.log('steered', undefined, `failed in ${w.n} earlier sessions: ${shape}`);
        j.say(`warned: ${shape} failed the same way in ${w.n} earlier sessions`);
      },
    });
  }
  if (!hits.length) return [];
  const state = getState();
  const fresh = hits.filter((h) => !wasShown(state, input, h.key));
  if (!fresh.length) return [];
  const { settled } = proposalState(ctx.projectDir);
  /** @type {string[]} */
  const lines = [];
  for (const h of fresh) {
    if (h.proposal && settled.has(proposalId(h.proposal))) continue;
    if (used + h.line.length + 1 > INJECT_MAX_CHARS) break;
    lines.push(h.line);
    used += h.line.length + 1;
    markShown(state, input, h.key);
    h.note();
  }
  return lines;
}

/** Longest part of an Agent prompt matched against prompt-scoped memories. */
const AGENT_PROMPT_MAX = 4000;

/**
 * PreToolUse for the Agent (or Task) tool: only the prompt-scoped memories its prompt
 * matches and the failure recall, both as context for the calling agent. No path guard, no
 * Bash parsing, never a deny and never an allow. Reads only `subagent_type`, `prompt` and
 * `description`; with none of them, does nothing.
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @param {Journal} j
 * @returns {Promise<HookOutput | undefined>}
 */
async function onAgentPreToolUse(input, ctx, j) {
  const ti = input.tool_input ?? {};
  const prompt = typeof ti.prompt === 'string' ? ti.prompt.slice(0, AGENT_PROMPT_MAX) : '';
  if (!prompt && typeof ti.subagent_type !== 'string' && typeof ti.description !== 'string') return undefined;
  /** @type {import('./scratch.mjs').SessionState | null} */
  let state = null;
  const getState = () => (state ??= loadState(ctx.dataDir, input.session_id));
  /** @type {string[]} */
  const lines = [];
  if (prompt) {
    const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
    const matched = memoriesForPrompt(active, prompt).filter((m) => !wasShown(getState(), input, m.id));
    if (matched.length) {
      const { stillActive } = await loadCheck();
      const status = noteStatus(j);
      const injected = injectWithinBudget(matched.filter((m) => stillActive(m, ctx.projectDir, status)), getState(), input);
      lines.push(...injected.lines);
      noteRecalled(j, injected, () => {
        const type = agentLabel(ti.subagent_type, ctx.projectDir);
        return type ? `subagent ${type}` : 'a subagent';
      });
    }
  }
  lines.push(...learnedRecall(input, ctx, j, getState, lines.join('\n').length, false));
  if (state) saveState(ctx.dataDir, input.session_id, state);
  return context('PreToolUse', lines.length ? redact(lines.join('\n'), ctx.projectDir) : '');
}

/**
 * Approve a call of the plugin's own CLI (read-only, or writing only its store), keeping any context for the same call.
 * @param {string} text additionalContext, '' for none
 * @returns {HookOutput}
 */
function allowNsit(text) {
  /** @type {import('./types.mjs').HookSpecificOutput} */
  const out = { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: ALLOW_REASON };
  if (text) out.additionalContext = text;
  return { hookSpecificOutput: out };
}

/** Why a save with backticks or a $ outside single quotes was stopped, and how to run it. */
const QUOTE_TRAP = 'Not run, nothing was saved: the shell would run the backticks or expand the $ in this command instead of saving them as text. Run the same nsit command again with that text in single quotes (\'...\'), or leave the backticks and the $ out.';

/** @type {Handler} Secret write guard; protect active guarded memories; inject scoped memories once per session; enforce guards. */
async function onPreToolUse(input, ctx, j) {
  const tool = input.tool_name ?? '';
  if (tool === 'Agent' || tool === 'Task') return onAgentPreToolUse(input, ctx, j);
  const ti = input.tool_input ?? {};
  const denied = secretWriteDenial(tool, ti, ctx, input.cwd);
  const nsitCommand = tool === 'Bash' && typeof ti.command === 'string' && runsNsit(ti.command) ? ti.command : '';
  if (denied) {
    if (nsitCommand) noteNsitCall(input, ctx, nsitCommand, true);
    const target = denied.where === 'an nsit command' ? 'memory' : keptLabel(denied.where);
    j.log('secret-blocked', undefined, `${denied.kind} in ${target}`);
    j.say(`blocked a secret (${denied.kind}) from being written to ${target}`);
    return denied.out;
  }
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  const canGuardTool = tool === 'Bash' || (tool !== 'Read' && FILE_TOOLS.includes(tool));
  const docGuards = canGuardTool ? claudeMdGuards(ctx.projectDir, active) : [];
  // checked only once nothing denied the call: an allow never overrides a deny
  const own = !!nsitCommand && ownNsit(nsitCommand, process.env.CLAUDE_PLUGIN_ROOT ?? '');
  // a save that stores a --verify command is not just text: `nsit verify` runs it later, so guards test it as usual
  const storesVerify = /(?:^|\s)--verify(?:=|\s|$)/.test(nsitCommand);
  // a save that is the plugin's own in every way but one: its text holds backticks or a $ the shell would
  // run or expand. It cannot be approved, and left alone it waits on a permission prompt nobody may answer,
  // so it is stopped here with the way out. Not counted as a save attempt: an unsaved rule is still missed.
  if (nsitCommand && !own && /[`$]/.test(nsitCommand) && runsNsitRemember(nsitCommand) && ownNsit(nsitCommand.replace(/[`$]/g, ''), process.env.CLAUDE_PLUGIN_ROOT ?? '')) {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: QUOTE_TRAP } };
  }
  if (!active.length && !docGuards.length) {
    if (nsitCommand) noteNsitCall(input, ctx, nsitCommand, false);
    /** @type {import('./scratch.mjs').SessionState | null} */
    let st = null;
    const recalled = tool === 'Bash' ? learnedRecall(input, ctx, j, () => (st ??= loadState(ctx.dataDir, input.session_id)), 0, true) : [];
    if (st) saveState(ctx.dataDir, input.session_id, st);
    const text = recalled.length ? redact(recalled.join('\n'), ctx.projectDir) : '';
    return own ? allowNsit(text) : context('PreToolUse', text);
  }
  const checked = new Map();
  const status = noteStatus(j);
  /** @type {typeof import('./check.mjs').stillActive | null} */
  let checkFn = null;
  /** @param {Memory} m */
  const liveAsync = async (m) => {
    if (!checked.has(m.id)) {
      checkFn ??= (await loadCheck()).stillActive;
      checked.set(m.id, checkFn(m, ctx.projectDir, status));
    }
    return checked.get(m.id);
  };
  const tamper = active.length ? await guardTamperDenial(tool, ti, active, ctx, input.session_id, input.cwd, liveAsync) : undefined;
  if (tamper) {
    const id = /\[([^\]\s]+)\]/.exec(tamper.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1];
    j.log('blocked', id ? [id] : undefined, 'change to a guarded memory without the user asking');
    j.say(`blocked a change to guarded memory${id ? ` ${tag(id)}` : ''}`);
    return tamper;
  }
  /** @type {Memory[]} */
  let scoped = [];
  /** @type {Memory[]} */
  let guarded = [];
  /** a rule that only bans editing leaves a file that does not exist yet alone @param {string} rel */
  const exists = (rel) => fs.existsSync(path.join(ctx.projectDir, rel));
  /** @type {string | (() => string)} */
  let subject = '';
  /** @type {Memory[]} */
  let cmdMemories = [];
  if (tool === 'Bash' && typeof ti.command === 'string') {
    const command = ti.command;
    subject = () => commandStart(command, ctx, input.cwd);
    // a path named in inline code (`python3 - <<'EOF' ... open(p,'w')`) counts for file guards like a shell write
    const writes = [...new Set([...bashWrites(ti.command, ctx.projectDir, input.cwd), ...bashInlineCodeWrites(ti.command, ctx.projectDir, input.cwd)])];
    cmdMemories = memoriesForCommand(active, ti.command);
    scoped = [...new Set([...cmdMemories, ...memoriesForRelPaths(active, bashPaths(ti.command, ctx.projectDir, input.cwd))])];
    guarded = firingGuards(active, tool, { command: ti.command, writes, exists, projectDir: ctx.projectDir, cwd: input.cwd, ownNsit: own && !storesVerify });
    if (!guarded.length && docGuards.length) guarded = firingGuards(docGuards, tool, { command: ti.command, writes, exists, projectDir: ctx.projectDir, cwd: input.cwd, ownNsit: own && !storesVerify });
  } else if (FILE_TOOLS.includes(tool)) {
    const file = typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
    const rel = file ? relativeToProject(file, ctx.projectDir) : null;
    if (rel !== null) {
      subject = rel;
      scoped = memoriesForRelPaths(active, [rel]);
      if (tool !== 'Read') {
        // what the call writes, and what it replaces (the whole file for a Write), for guards on content
        const edits = Array.isArray(ti.edits) ? ti.edits : [];
        const strings = (/** @type {unknown[]} */ xs) => xs.filter((x) => typeof x === 'string').join('\n');
        const text = strings([ti.content, ti.new_string, ti.new_source, ...edits.map((e) => e?.new_string)]);
        let oldText = strings([ti.old_string, ...edits.map((e) => e?.old_string)]);
        if (tool === 'Write' && active.some((m) => m.guard?.content)) {
          try { oldText = fs.readFileSync(path.join(ctx.projectDir, rel), 'utf8').slice(0, 1024 * 1024); } catch { oldText = ''; }
        }
        guarded = firingGuards(active, tool, { rel, exists, projectDir: ctx.projectDir, text, oldText });
        if (!guarded.length && docGuards.length) guarded = firingGuards(docGuards, tool, { rel, exists, projectDir: ctx.projectDir, text, oldText });
      }
    }
  } else if (tool === 'Grep' || tool === 'Glob') {
    const rel = searchedPath(tool, ti, ctx.projectDir, input.cwd);
    if (rel) {
      subject = rel;
      scoped = memoriesForRelPaths(active, [rel]);
    }
  }
  // point of use: a met until or a broken anchor takes the memory out right now
  const stillActive = checkFn ?? (guarded.length || scoped.length ? (await loadCheck()).stillActive : () => true);
  /** @param {Memory} m */
  const live = (m) => {
    if (!checked.has(m.id)) checked.set(m.id, stillActive(m, ctx.projectDir, status));
    return checked.get(m.id);
  };
  guarded = guarded.filter(live);
  // a strike is counted on this machine (in the committed file only with NSIT_SHARED_STRIKES=1)
  // a call that runs a guarded command more than once counts each run, so one warning never lets it run twice
  /** @type {Map<string, number>} */
  const runsInCall = new Map();
  guarded = guarded.map((g) => {
    const n = g.guard?.tool === 'Bash' && typeof ti.command === 'string' ? Math.min(bashGuardCount(g.guard.pattern, ti.command), 3) : 1;
    if (n > 1) runsInCall.set(g.id, n);
    let out = g;
    for (let k = 0; k < n; k++) out = addStrike(ctx.projectDir, out);
    return out;
  });
  const blocking = guarded.filter((g) => guardMode(g) === 'block');
  if (blocking.length) {
    for (const g of blocking) {
      j.log('blocked', [g.id], `strike ${totalStrikes(g)}`);
      j.say(`blocked by ${tag(g.id)}, strike ${totalStrikes(g)}`);
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: redact(blocking.map((g) => (runsInCall.has(g.id) ? `This command runs a guarded command ${runsInCall.get(g.id)} times, so it is blocked: ` : '') + denyReason(g)).join('\n'), ctx.projectDir),
      },
    };
  }
  if (nsitCommand) noteNsitCall(input, ctx, nsitCommand, false);
  const state = loadState(ctx.dataDir, input.session_id);
  const guardIds = guarded.map((g) => g.id);
  const lines = [];
  const injected = injectWithinBudget(scoped.filter((m) => !guardIds.includes(m.id) && !wasShown(state, input, m.id) && !m.scope.global && live(m)), state, input);
  lines.push(...injected.lines);
  noteRecalled(j, injected, subject);
  if (tool === 'Bash' && typeof ti.command === 'string') {
    // a memory retired or marked stale at this very call no longer takes over from a lesson candidate
    const covered = cmdMemories.some(live);
    lines.push(...learnedRecall(input, ctx, j, () => state, lines.join('\n').length, !covered));
  }
  for (const g of guarded) {
    lines.push(`Guard warning, the next match is blocked: ${denyReason(g)}`);
    markShown(state, input, g.id);
    j.log('warned', [g.id], `strike ${totalStrikes(g)}`);
    j.say(`warned by ${tag(g.id)}, next match is blocked`);
  }
  if (lines.length) saveState(ctx.dataDir, input.session_id, state);
  const text = lines.length ? redact(lines.join('\n'), ctx.projectDir) : '';
  // a guard warning keeps the normal permission flow
  if (own && !guarded.length) return allowNsit(text);
  return context('PreToolUse', text);
}

/**
 * The project folder or file a Grep or Glob call looks in: its path, deepened by the folders a
 * Glob pattern names before its first wildcard ("src/api/**\/*.ts" in the root is src/api). Null
 * for the project root or outside it: a search of a parent folder recalls nothing below it.
 * @param {string} tool
 * @param {Record<string, unknown>} ti
 * @param {string} projectDir
 * @param {string | undefined} cwd
 * @returns {string | null}
 */
function searchedPath(tool, ti, projectDir, cwd) {
  let abs = path.resolve(cwd || projectDir, typeof ti.path === 'string' && ti.path ? ti.path : '.');
  if (tool === 'Glob' && typeof ti.pattern === 'string') {
    const lead = [];
    for (const seg of ti.pattern.replace(/\\/g, '/').split('/').slice(0, -1)) {
      if (/[*?[{]/.test(seg)) break;
      lead.push(seg);
    }
    if (lead.length) abs = path.resolve(abs, lead.join('/'));
  }
  const rel = relativeToProject(abs, projectDir);
  return rel ? rel : null;
}

/** How much of a command's output is read for project paths, and how many of its paths are checked. */
const OUTPUT_SCAN_CHARS = 64 * 1024;
const OUTPUT_MAX_PATHS = 200;

/**
 * Scoped memories for project files a successful command's output names. A command that finds
 * its file first (`cat $(git ls-files | grep items.py)`) names it only in its output, so nothing
 * came up before the edit. Relative paths are read from the folders the command ran in; a path
 * counts only when the file or folder exists. Once per session, like every scoped recall.
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @param {Journal} j
 * @returns {Promise<string>}
 */
async function outputRecall(input, ctx, j) {
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  const res = /** @type {{ stdout?: unknown } | string | undefined} */ (input.tool_response);
  const stdout = typeof res === 'string' ? res : typeof res?.stdout === 'string' ? res.stdout : '';
  if (input.tool_name !== 'Bash' || !command || !stdout.includes('/')) return '';
  const pathScoped = loadMemories(ctx.projectDir).filter((m) => m.status === 'active' && !m.scope.global && m.scope.paths?.length);
  if (!pathScoped.length) return '';
  const state = loadState(ctx.dataDir, input.session_id);
  const pending = pathScoped.filter((m) => !wasShown(state, input, m.id));
  if (!pending.length) return '';
  const dirs = bashDirs(command, ctx.projectDir, input.cwd);
  /** @type {Set<string>} */
  const tokens = new Set();
  for (const t of stdout.slice(0, OUTPUT_SCAN_CHARS).split(/[\s:'"`()<>,;=[\]{}|]+/)) {
    if (tokens.size >= OUTPUT_MAX_PATHS) break;
    if (t.includes('/') && /^[\w.@+~-][\w./@+~-]*$/.test(t) && !t.includes('//')) tokens.add(t.replace(/\/+$/, ''));
  }
  /** @type {Memory[]} */
  const found = [];
  let subject = '';
  for (const t of tokens) {
    for (const dir of dirs) {
      const abs = path.resolve(dir, t);
      const rel = relativeToProject(abs, ctx.projectDir);
      if (!rel) continue;
      const hits = pending.filter((m) => !found.includes(m) && (m.scope.paths ?? []).some((g) => globMatch(rel, g)));
      if (!hits.length || !fs.existsSync(abs)) continue;
      found.push(...hits);
      subject ||= rel;
    }
    if (found.length === pending.length) break;
  }
  if (!found.length) return '';
  const { stillActive } = await loadCheck();
  const status = noteStatus(j);
  const injected = injectWithinBudget(found.filter((m) => stillActive(m, ctx.projectDir, status)), state, input);
  if (!injected.lines.length) return '';
  noteRecalled(j, injected, `${subject} (named in a command's output)`);
  saveState(ctx.dataDir, input.session_id, state);
  return redact(injected.lines.join('\n'), ctx.projectDir);
}

/** @type {Handler} PostToolUse, then scoped memories for project files the command's output names. */
async function onPostToolUseWithRecall(input, ctx, j) {
  const out = await onPostToolUse(input, ctx, j);
  let text = '';
  try { text = await outputRecall(input, ctx, j); } catch { text = ''; }
  if (!text) return out;
  if (!out) return context('PostToolUse', text);
  const hso = out.hookSpecificOutput;
  if (hso) return { ...out, hookSpecificOutput: { ...hso, hookEventName: 'PostToolUse', additionalContext: [hso.additionalContext, text].filter(Boolean).join('\n') } };
  // a block's reason goes to the model too: the memory rides along with it
  if (typeof out.reason === 'string') return { ...out, reason: `${out.reason}\n${text}` };
  return out;
}

/** @type {Handler} Ask for a lesson when a similar command now succeeds after a recent failure. */
function onPostToolUse(input, ctx, j) {
  if (input.tool_name === 'Agent' || input.tool_name === 'Task') {
    // a delegation that works here now is no longer a repeat; nothing else happens for it
    forgetFailures(ctx.projectDir, input.tool_name, input.tool_input ?? {});
    return undefined;
  }
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  if (input.tool_name !== 'Bash' || !command) return undefined;
  const state = loadState(ctx.dataDir, input.session_id);
  state.seq += 1;
  announceCli(ctx, state, command, j);
  if (runsNsitRemember(command)) {
    state.pending = [];
    state.remembered = true;
    const resp = input.tool_response;
    const stdout = resp && typeof resp === 'object' && !Array.isArray(resp) && typeof resp.stdout === 'string' ? resp.stdout : '';
    // the id just written is the last stdout line that is an existing memory's id (also inside --json output)
    const ids = new Set(loadMemories(ctx.projectDir).map((m) => m.id));
    const lines = stdout.split(/\r?\n/).map((l) => l.trim()).reverse();
    for (const line of lines) {
      let id = line;
      if (id.startsWith('{')) {
        try { const j = JSON.parse(id); id = typeof j.id === 'string' ? j.id : ''; } catch { id = ''; }
      }
      if (ids.has(id)) {
        if (!state.written.includes(id)) state.written.push(id);
        break;
      }
    }
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  const safeCommand = redact(head(stripHeredocs(command), 500), ctx.projectDir);
  const response = input.tool_response;
  const output = response && typeof response === 'object' && !Array.isArray(response)
    ? `${typeof response.stdout === 'string' ? response.stdout : ''}\n${typeof response.stderr === 'string' ? response.stderr : ''}` : typeof response === 'string' ? response : '';
  const hidden = hiddenFailure(command, output);
  // `node x.mjs; echo "exit: $?"` exits 0 whatever happened: the code it printed says whether it broke.
  // A printed 1 that is an answer (a diff that found differences, a search that found nothing) is not a break.
  // `ruff check src 2>&1 | tail -20` exits 0 while the shell says "command not found: ruff"
  const cannotRun = !hidden && hiddenCannotRun(command, output);
  // `pnpm test 2>&1 | tail -40` exits 0 while the runner says "Tests  152 failed"
  const testsFailed = !hidden && !cannotRun && hiddenTestFailure(command, output);
  const echoed = hidden || cannotRun || testsFailed ? null : echoedFailure(command, response && typeof response === 'object' && !Array.isArray(response) && typeof response.stdout === 'string' ? response.stdout : output);
  const echoedError = echoed ? `Exit code ${echoed.code}\n${output}` : '';
  if (hidden || cannotRun || testsFailed || (echoed && !comparisonOnly(echoed.command, echoedError) && !exploratoryFailure(echoed.command, echoedError))) {
    // `npm run check-data 2>&1 | tail -40` exits 0 while saying "Missing script": a failure whose
    // exit code was piped away, so the command that does the job next can still become a lesson
    const telling = hidden ? wrongName : testsFailed ? (/** @type {string} */ l) => testsFailedLine(l) !== null : (/** @type {string} */ l) => /\b(?:error|not found|no such|cannot|can't|unable|failed|missing)\b/i.test(l);
    const said = clip(redact(head((output.split(/\r?\n/).find((l) => telling(l)) ?? '').trim(), 60), ctx.projectDir, command.slice(0, 8192)), 60);
    state.failures.push({ seq: state.seq, command: clip(safeCommand, 500), error: said, ...(hidden || wrongName(output) ? { wrongName: true } : {}), ...(testsFailed ? { tests: true } : {}) });
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  // `python x.py --help 2>&1 || python3 x.py --help` exits 0 while saying the first form could not run:
  // "A failed, then B worked", so the pair takes the lesson path below with B as the working command
  const out = (/** @type {'stdout' | 'stderr'} */ k) => (response && typeof response === 'object' && !Array.isArray(response) && typeof response[k] === 'string' ? response[k] : '');
  const fallback = fallbackCannotRun(command, typeof response === 'string' ? response : out('stdout'), out('stderr'));
  // it works here now: its failures from any session are no longer a repeat
  forgetFailures(ctx.projectDir, 'Bash', { command });
  state.failures = state.failures.filter((f) => state.seq - f.seq <= RECENT_TOOL_CALLS);
  // a failed test run is settled only by a run that shows the tests passing: `pnpm test > $LOG; grep FAIL $LOG` cannot say
  const workedCommand = fallback ? redact(head(fallback.worked, 500), ctx.projectDir) : safeCommand;
  const failure = fallback
    ? { seq: state.seq, command: clip(redact(head(fallback.failed, 500), ctx.projectDir), 500), error: clip(redact(head(fallback.error, 60), ctx.projectDir, command.slice(0, 8192)), 60) }
    : [...state.failures].reverse().find((f) => !f.used && !(f.tests === true && !testsPassed(output)) && !(f.wrongName === true && asksWhatExists(f.command, safeCommand)) && (similarCommands(f.command, safeCommand) || (f.wrongName === true && fixesWrongName(f.command, safeCommand))));
  if (!failure) {
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  failure.used = true;
  if (sameCommand(failure.command, workedCommand) || sameWorkRerun(failure.command, workedCommand)) {
    // the same command now works (tests fixed, checks finished): not a lesson, the failure is settled
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  // kept (history, scratch for Stop): strict shapes only; told to Claude (not kept): the commands themselves
  const where = { cwd: input.cwd, projectDir: ctx.projectDir };
  const failed = commandShape(failure.command, where);
  const worked = commandShape(workedCommand, where);
  const kept = `${failed ? `\`${failed}\`` : 'a command'} failed, then ${worked ? `\`${worked}\`` : 'a changed command'} worked`;
  const pair = `\`${clip(failure.command, 160)}\` failed${failure.error ? ` (${clip(failure.error, 60)})` : ''}, then \`${clip(workedCommand, 160)}\` worked`;
  state.lessonsAsked.push(kept);
  j.log('lesson-asked', undefined, kept);
  saveState(ctx.dataDir, input.session_id, state);
  writeLessonCandidate(input, ctx, j, failure, { failed, worked }, workedCommand);
  const home = /(?:^|[\s'"=:])~\/|\/(?:Users|home)\/[^/\s]+\//.test(workedCommand);
  const text = `Lesson check: ${pair}. Unless the first one was a one-off slip, save it now, without asking the user first (the plugin is here so the same error is not made twice): \`nsit remember --kind lesson --rule "<what to run here, and what fails>" --why "<the error>" --who "<who found it>" --commands "<regex of the failed command>" --prompts <keywords>${home ? ' --private' : ''}\`.`;
  return context('PostToolUse', redact(text, ctx.projectDir));
}

/**
 * Queue one learned proposal (a `suggested` history entry, read by proposals.mjs), unless it
 * was already queued or the user settled it.
 * @param {RunContext} ctx
 * @param {Journal} j
 * @param {string | null} text
 * @param {number} sessions
 * @param {string} what  for the notice
 * @returns {void}
 */
function queueLearned(ctx, j, text, sessions, what) {
  if (!text) return;
  const { queued, settled } = proposalState(ctx.projectDir);
  const s = learnedSuggestion(text, sessions);
  if (queued.has(s.id) || settled.has(s.id)) return;
  j.log('suggested', [s.id], s.detail);
  j.say(`suggested a rule from ${what}: ${REVIEW_COMMAND}`);
}

/**
 * A lesson the hook writes itself: the strict shapes of the failed and the working command go
 * to lessons.jsonl; a pair seen in a second session queues one proposal.
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @param {Journal} j
 * @param {import('./scratch.mjs').FailureRecord} failure
 * @param {{ failed: string | null, worked: string | null }} shapes  strict shapes of the two commands
 * @param {string} safeCommand  the working command, redacted
 * @returns {void}
 */
function writeLessonCandidate(input, ctx, j, failure, shapes, safeCommand) {
  const { failed, worked } = shapes;
  if (!failed || !worked) return;
  const c = recordLesson(ctx.projectDir, { failed, worked, error: failure.key ?? '' }, shortSession(input), `${failure.command}\n${safeCommand}`);
  if (c && c.sessions.length >= 2) queueLearned(ctx, j, lessonProposalText(c), c.sessions.length, 'a fix');
}

/**
 * Record a real failure's signature in failures.jsonl; when the same signature was recorded
 * in at least REPEAT_SESSIONS earlier sessions (each ended with it still failing), return the
 * line saying so (once per session per signature) and queue one proposal for it.
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @param {Journal} j
 * @param {import('./scratch.mjs').SessionState} state
 * @param {string} key  error hash
 * @returns {string}
 */
function failedAgain(input, ctx, j, state, key) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  const shape = toolShape(tool, ti, { cwd: input.cwd, projectDir: ctx.projectDir });
  if (!shape) return '';
  const session = shortSession(input);
  const earlier = earlierFailures(readFailures(ctx.projectDir), tool, shape, session).get(key);
  recordFailure(ctx.projectDir, { t: new Date().toISOString(), session, tool, shape, error: key }, shapeSource(ti));
  // a known fix for this shape is the better lesson: it is recalled before the call instead
  if (!earlier || earlier.sessions.size < REPEAT_SESSIONS || (tool === 'Bash' && readLessons(ctx.projectDir).some((c) => c.failed === shape))) return '';
  const n = earlier.sessions.size;
  const text = failureProposalText(shape);
  const shownAs = learnedKey('failed', [tool, shape, key]);
  const fresh = !wasShown(state, input, shownAs) && !(text && proposalState(ctx.projectDir).settled.has(proposalId(text)));
  if (fresh) {
    markShown(state, input, shownAs);
    j.log('steered', undefined, `failed again, as in ${n} earlier session${n === 1 ? '' : 's'}: ${shape}`);
    j.say(`${shape} failed the same way as in ${n} earlier session${n === 1 ? '' : 's'}`);
  }
  queueLearned(ctx, j, text, n + 1, 'a failure');
  if (!fresh) return '';
  return `This also failed with the same error on ${day(earlier.last)} (${n} earlier session${n === 1 ? '' : 's'}). Do not retry it unchanged; change the approach or tell the user.`;
}

/** @type {Handler} Record the failed command in session scratch (redacted). */
async function onPostToolUseFailure(input, ctx, j) {
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  const state = loadState(ctx.dataDir, input.session_id);
  state.seq += 1;
  const tool = input.tool_name ?? '';
  // a secret the command carries is removed from the error too, where it may be echoed back ("Invalid key <value>")
  const error = clip(redact(head(typeof input.error === 'string' ? input.error : '', 60), ctx.projectDir, command.slice(0, 8192)), 60);
  if (tool === 'Bash' && command) announceCli(ctx, state, command, j);
  if (tool === 'Bash' && command && runsNsitRemember(command)) {
    // a refused nsit remember (duplicate, conflict) still counts as handled at Stop
    state.pending = [];
    state.remembered = true;
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  if (tool === 'Bash' && command && state.injected.length) {
    // a memory for this command was already brought up to this agent this session, and the command still failed
    for (const m of loadMemories(ctx.projectDir)) {
      if (m.status !== 'active' || !wasShown(state, input, m.id) || state.missed.includes(m.id)) continue;
      if (!memoriesForCommand([m], command).length && !(m.guard?.tool === 'Bash' && bashGuardMatches(m.guard.pattern, command))) continue;
      state.missed.push(m.id);
      j.log('missed', [m.id], `recalled ${tag(m.id)} but the command still failed`);
    }
  }
  const rawError = typeof input.error === 'string' ? input.error : '';
  const nonFailure = tool === 'Bash' && !!command && (neverRan(rawError) || comparisonOnly(command, rawError) || exploratoryFailure(command, rawError));
  // the error's plain words only: the key of a lesson candidate and of a failure signature
  const key = nonFailure || neverRan(rawError) ? null : await errorKey(rawError);
  if (tool === 'Bash' && command && !nonFailure) {
    // a denied or blocked call never ran; a diff that found differences, a search that found nothing
    // or a script saying no exited 1 by design: nothing broke, so nothing can be half of a lesson
    // scratch only (deleted at SessionEnd): the lesson check names the error; nothing kept between sessions does
    state.failures.push({ seq: state.seq, command: clip(redact(head(stripHeredocs(command), 500), ctx.projectDir), 500), error, ...(key ? { key } : {}), ...(wrongName(rawError) ? { wrongName: true } : {}) });
  }
  const ti = input.tool_input ?? {};
  const subject = tool === 'Bash' ? commandParts(redact(head(command, 300), ctx.projectDir)).map((p) => p.join(' ')).join(' && ')
    : typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
  /** @type {string[]} */
  const lines = [];
  // a program the shell could not find may be a mistyped word (or a pasted secret), never a name to keep
  const unknownProgram = tool === 'Bash' && /\bcommand not found\b|^[^\n]*: not found\s*$/im.test(rawError);
  const again = key && !unknownProgram ? failedAgain(input, ctx, j, state, key) : '';
  if (again) lines.push(again);
  if (subject && !nonFailure) {
    const { createHash } = await import('node:crypto'); // loaded here only: it adds 10 ms to every hook otherwise
    const failKey = createHash('sha256').update(`${tool}\u0000${subject}`).digest('hex').slice(0, 32);
    const n = (state.failCounts[failKey] ?? 0) + 1;
    state.failCounts[failKey] = n;
    if (n === 3) {
      let line = `This ${tool} call has failed 3 times the same way${error ? ` (${clip(error, 120)})` : ''}. Stop retrying it and change approach.`;
      if (tool === 'Bash') {
        const m = loadMemories(ctx.projectDir).find((x) => x.status === 'active'
          && (memoriesForCommand([x], command).length > 0 || (x.guard?.tool === 'Bash' && bashGuardMatches(x.guard.pattern, command))));
        if (m) line += ` Project memory: ${sentence(clip(m.rule, 200))}`;
        j.log('steered', m ? [m.id] : undefined, `${tool} failed 3 times the same way: ${commandStart(command, ctx, input.cwd)}`);
      } else {
        // a path is named only when it is a file of the project; a tool only by a checked name
        const rel = relativeToProject(path.resolve(ctx.projectDir, subject), ctx.projectDir);
        const file = rel && fs.existsSync(path.join(ctx.projectDir, rel)) ? `: ${clip(rel, 90)}` : '';
        j.log('steered', undefined, `${toolLabel(tool, ctx.projectDir)} failed 3 times the same way${file}`);
      }
      lines.push(line);
    }
  }
  saveState(ctx.dataDir, input.session_id, state);
  return lines.length ? context('PostToolUseFailure', redact(lines.join('\n'), ctx.projectDir)) : undefined;
}

/**
 * Two commands are identical (whitespace aside): a rerun, not a changed command.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function sameCommand(a, b) {
  const norm = (/** @type {string} */ c) => c.replace(/\s+/g, ' ').trim();
  return norm(a) === norm(b);
}

/**
 * The turn really ends: log what it probably should have saved and did not, once.
 * Returns true when the state changed.
 * @param {import('./scratch.mjs').SessionState} state
 * @param {Journal} j
 * @returns {boolean}
 */
function turnEnds(state, j) {
  if (!state.signal && !state.lessonsAsked.length) return false;
  if (!state.remembered) {
    if (state.signal) j.log('missed', undefined, state.signal === 'weak' ? 'possible rule not saved (weak signal, prompt text not kept)' : `possible rule not saved: ${state.signal}`);
    for (const pair of state.lessonsAsked) j.log('missed', undefined, `lesson not saved: ${pair}`);
  }
  state.signal = '';
  state.lessonsAsked = [];
  return true;
}

/** @type {Handler} Block once when something worth remembering was not recorded. */
async function onStop(input, ctx, j) {
  const state = loadState(ctx.dataDir, input.session_id);
  if (input.stop_hook_active === true || !switchOn('STOP_HOLD', true)) {
    if (turnEnds(state, j)) saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  const items = state.pending.map((p) => `The user stated what may be a lasting rule: "${p.detail}".`);
  /** @type {string[]} */
  const conflictLines = [];
  /** @type {string[]} */
  const conflictIds = [];
  if (state.written.length) {
    const byId = new Map(loadMemories(ctx.projectDir).map((m) => [m.id, m]));
    for (const id of state.written) {
      const m = byId.get(id);
      if (!m || m.status !== 'active' || state.conflictBlocked.includes(id)) continue;
      const hits = (await loadLint()).conflictsFor(ctx.projectDir, m.rule);
      if (!hits.length) continue;
      state.conflictBlocked.push(id);
      conflictIds.push(id);
      for (const h of hits) conflictLines.push(`- ${h.file}:${h.line}: ${clip(h.text, 160)} (contradicts memory ${id})`);
    }
  }
  if (!items.length && !conflictLines.length) {
    if (turnEnds(state, j)) saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  state.pending = []; // at most once per flag
  saveState(ctx.dataDir, input.session_id, state);
  if (items.length) {
    j.log('held', undefined, 'rule check');
    j.say('held the turn to check whether a rule should be saved');
  } else {
    j.log('held', conflictIds, 'instruction lines contradict a new memory');
    j.say(`held the turn to fix instruction lines that contradict ${conflictIds.map(tag).join(', ')}`);
  }
  /** @type {string[]} */
  const reason = [];
  if (items.length) {
    reason.push(...items, 'If it is lasting, record it now with `nsit remember`; otherwise record nothing.', SAVE_SKELETON);
  }
  if (conflictLines.length) {
    reason.push('These instruction lines contradict a memory written this turn. Replace each in place now (do not append, do not ask):', ...conflictLines);
  }
  reason.push('Then give your complete previous answer again; do not mention this check, memory or hooks unless you recorded or changed something.');
  return { decision: 'block', reason: redact(reason.join('\n'), ctx.projectDir) };
}

/** @type {Handler} Delete session scratch; start the second look (detached: this hook never waits for a model). */
function onSessionEnd(input, ctx) {
  deleteState(ctx.dataDir, input.session_id);
  startSecondLook(input, ctx);
  return undefined;
}

/**
 * Run a handler with a journal: its history entries are written and its notice is
 * added as `systemMessage` (shown to the user, never to the model).
 * @param {Handler} handler
 * @returns {WrappedHandler}
 */
function journaled(handler) {
  return async (input, ctx) => {
    const j = new Journal(ctx.projectDir, 'hook', input.hook_event_name, shortSession(input));
    const out = await handler(input, ctx, j);
    return withNotice(out, j.flush());
  };
}

/** @type {Record<string, WrappedHandler>} */
export const handlers = {
  SessionStart: journaled(onSessionStart),
  SubagentStart: journaled(onSubagentStart),
  UserPromptSubmit: journaled(onUserPromptSubmit),
  PreToolUse: journaled(onPreToolUse),
  PostToolUse: journaled(onPostToolUseWithRecall),
  PostToolUseFailure: journaled(onPostToolUseFailure),
  Stop: journaled(onStop),
  SessionEnd: journaled(onSessionEnd),
};
