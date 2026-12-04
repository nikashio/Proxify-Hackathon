// @ts-check
// One handler per hook event. Each returns the JSON to print, or undefined for
// "say nothing". Every string that leaves a handler or lands in scratch is redacted.

import { runCheck, brokenAnchor } from './check.mjs';
import { conflictsFor } from './lint.mjs';
import { loadMemories, updateMemory } from './store.mjs';
import { memoriesForCommand, memoriesForPath, memoriesForPrompt, firingGuard, relativeToProject } from './match.mjs';
import { loadState, saveState, deleteState } from './scratch.mjs';
import { redact } from './secrets.mjs';
import { durableSignal, similarCommands, clip } from './text.mjs';

/** @typedef {import('./types.mjs').HookInput} HookInput */
/** @typedef {import('./types.mjs').HookOutput} HookOutput */
/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {(input: HookInput, ctx: RunContext) => HookOutput | undefined} Handler */

const RECENT_TOOL_CALLS = 20;
const NSIT_REMEMBER = /(?:^|[\s;&|(/])nsit\s+remember\b/;

const PROTOCOL = [
  'Project memory (never-say-it-twice). Capture protocol, details in the `memory` skill:',
  '- When the user states a durable decision, rule, correction or agreement, or a failed command teaches how the project really works, record it: `nsit remember --kind decision|rule|lesson|fact --rule "..." --why "..." --who "..."` (add scope, --until, --anchors, --guard when they apply).',
  '- Run `nsit find <topic>` first; replace an outdated memory with `--supersedes ID` instead of adding a contradicting one. If a new decision contradicts a line in CLAUDE.md or .claude/rules, edit that line in place in the same turn without asking. Never record secrets or progress notes.',
].join('\n');

/**
 * @param {string} event
 * @param {string} text
 * @returns {HookOutput | undefined}
 */
function context(event, text) {
  if (!text) return undefined;
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

/**
 * @param {string} s
 * @returns {string}
 */
function sentence(s) {
  const t = (s || '').replace(/\s+/g, ' ').trim();
  return !t || /[.!?]$/.test(t) ? t : t + '.';
}

/**
 * One line for a memory: rule and why, optionally who and when.
 * @param {Memory} m
 * @param {boolean} withWho
 * @returns {string}
 */
function memoryLine(m, withWho) {
  const who = withWho ? ` (${[m.who, m.when].filter(Boolean).join(', ')})` : '';
  const until = m.until?.note ? ` Until: ${m.until.note}.` : '';
  return `- ${sentence(clip(m.rule, 300))} Why: ${sentence(clip(m.why, 200))}${until}${who} [${m.id}]`;
}

/**
 * Deny reason for a guard: "<rule>. Why: <why>. Instead: <instead>".
 * @param {Memory} m
 * @returns {string}
 */
function denyReason(m) {
  const instead = m.guard?.instead ? ` Instead: ${sentence(m.guard.instead)}` : '';
  return `${sentence(m.rule)} Why: ${sentence(m.why)}${instead} (never-say-it-twice guard ${m.id})`;
}

/** @type {Handler} Run `check`, then inject the capture protocol, global memories and stale flags. */
export function onSessionStart(input, ctx) {
  void input;
  const { memories } = runCheck(ctx.projectDir);
  const globals = memories.filter((m) => m.status === 'active' && m.scope.global);
  const stale = memories.filter((m) => m.status === 'stale');
  const lines = [PROTOCOL];
  if (globals.length) {
    lines.push('', 'Project memories (active):');
    for (const m of globals) lines.push(memoryLine(m, true));
  }
  if (stale.length) {
    lines.push('', 'Needs review, do not treat as true:');
    for (const m of stale) {
      const broken = m.anchors ? brokenAnchor(m.anchors, ctx.projectDir) : null;
      const what = broken ? broken.reason : 'an anchor is broken';
      lines.push(`- [${m.id}] stale, needs review: ${what}. It said: "${clip(m.rule, 160)}" Verify, then supersede or retire it.`);
    }
  }
  return context('SessionStart', redact(lines.join('\n'), ctx.projectDir));
}

/** @type {Handler} Inject prompt-scoped memories; record the redacted prompt; flag durable decisions. */
export function onUserPromptSubmit(input, ctx) {
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  const state = loadState(ctx.dataDir, input.session_id);
  const safePrompt = redact(prompt, ctx.projectDir);
  state.prompts = [...state.prompts, clip(safePrompt, 500)].slice(-20);
  state.pending = []; // a new turn starts
  state.written = [];
  const lines = [];
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  for (const m of memoriesForPrompt(active, prompt)) {
    if (state.injected.includes(m.id)) continue;
    state.injected.push(m.id);
    lines.push(memoryLine(m, false));
  }
  if (lines.length) lines.unshift('Project memories for this request:');
  const signal = durableSignal(prompt);
  if (signal === 'strong') state.pending.push({ kind: 'decision', detail: clip(safePrompt, 160) });
  if (signal) {
    lines.push('This message may contain a durable project decision or rule. If it does, record it with `nsit remember` (who, why, scope; `nsit find` first) before you finish your reply. If it does not, ignore this note and do not mention it.');
  }
  saveState(ctx.dataDir, input.session_id, state);
  return context('UserPromptSubmit', redact(lines.join('\n'), ctx.projectDir));
}

/** @type {Handler} Inject command/path-scoped memories once per session; enforce guards. */
export function onPreToolUse(input, ctx) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  if (!active.length) return undefined;
  /** @type {Memory[]} */
  let scoped = [];
  /** @type {Memory | null} */
  let guarded = null;
  if (tool === 'Bash' && typeof ti.command === 'string') {
    scoped = memoriesForCommand(active, ti.command);
    guarded = firingGuard(active, tool, ti.command);
  } else if (typeof ti.file_path === 'string' && ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    scoped = memoriesForPath(active, ti.file_path, ctx.projectDir);
    if (tool !== 'Read') {
      const rel = relativeToProject(ti.file_path, ctx.projectDir);
      if (rel !== null) guarded = firingGuard(active, tool, rel);
    }
  }
  if (guarded) {
    guarded = updateMemory(guarded, (m) => {
      m.strikes = (m.strikes || 0) + 1;
      if (m.guard && m.guard.mode === 'watch' && m.strikes >= 2) m.guard.mode = 'block';
    });
    if (guarded.guard?.mode === 'block') {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: redact(denyReason(guarded), ctx.projectDir),
        },
      };
    }
  }
  const state = loadState(ctx.dataDir, input.session_id);
  const lines = [];
  for (const m of scoped) {
    if (guarded && m.id === guarded.id) continue; // the guard reminder below covers it
    if (state.injected.includes(m.id) || m.scope.global) continue;
    state.injected.push(m.id);
    lines.push(memoryLine(m, false));
  }
  if (lines.length) lines.unshift('Project memories for this step:');
  if (guarded) {
    lines.push(`Guard warning (strike ${guarded.strikes} of 2, the next attempt is blocked): ${denyReason(guarded)}`);
    if (!state.injected.includes(guarded.id)) state.injected.push(guarded.id);
  }
  if (!lines.length) return undefined;
  saveState(ctx.dataDir, input.session_id, state);
  return context('PreToolUse', redact(lines.join('\n'), ctx.projectDir));
}

/** @type {Handler} Ask for a lesson when a similar command now succeeds after a recent failure. */
export function onPostToolUse(input, ctx) {
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  if (input.tool_name !== 'Bash' || !command) return undefined;
  const state = loadState(ctx.dataDir, input.session_id);
  state.seq += 1;
  if (NSIT_REMEMBER.test(command)) {
    state.recorded = true;
    state.pending = [];
    const resp = input.tool_response;
    const stdout = resp && typeof resp === 'object' && !Array.isArray(resp) && typeof resp.stdout === 'string' ? resp.stdout : '';
    let id = (stdout.split(/\r?\n/)[0] ?? '').trim();
    if (id.startsWith('{')) {
      try { const j = JSON.parse(id); id = typeof j.id === 'string' ? j.id : ''; } catch { id = ''; }
    }
    if (/^[a-z0-9][a-z0-9-]*$/.test(id) && !state.written.includes(id)) state.written.push(id);
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  state.failures = state.failures.filter((f) => state.seq - f.seq <= RECENT_TOOL_CALLS);
  const safeCommand = redact(command, ctx.projectDir);
  const failure = [...state.failures].reverse().find((f) => !f.used && similarCommands(f.command, safeCommand));
  if (!failure) {
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  failure.used = true;
  const pair = `\`${clip(failure.command, 200)}\` failed${failure.error ? ` (${clip(failure.error, 160)})` : ''}, then \`${clip(safeCommand, 200)}\` worked`;
  state.pending.push({ kind: 'lesson', detail: pair });
  saveState(ctx.dataDir, input.session_id, state);
  const text = [
    `Lesson check: ${pair}.`,
    'If this shows how the project really works (not a one-off), record it so the next session does not fail the same way:',
    `nsit remember --kind lesson --rule "..." --why "..." --who "Claude, after a failed command" --source "failure: ${clip(failure.command, 120)}" --commands "<regex for the failing command>"`,
  ].join('\n');
  return context('PostToolUse', redact(text, ctx.projectDir));
}

/** @type {Handler} Record the failed command in session scratch (redacted). */
export function onPostToolUseFailure(input, ctx) {
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  const state = loadState(ctx.dataDir, input.session_id);
  state.seq += 1;
  if (command && !NSIT_REMEMBER.test(command)) {
    const error = typeof input.error === 'string' ? input.error : '';
    state.failures.push({ seq: state.seq, command: clip(redact(command, ctx.projectDir), 500), error: clip(redact(error, ctx.projectDir), 200) });
    state.failures = state.failures.filter((f) => state.seq - f.seq <= RECENT_TOOL_CALLS).slice(-RECENT_TOOL_CALLS);
  }
  saveState(ctx.dataDir, input.session_id, state);
  return undefined;
}

/** @type {Handler} Block once when something worth remembering was not recorded. */
export function onStop(input, ctx) {
  if (input.stop_hook_active === true) return undefined;
  const state = loadState(ctx.dataDir, input.session_id);
  const items = state.pending.map((p) =>
    p.kind === 'decision'
      ? `- The user's message stated what reads like a standing decision or rule: "${p.detail}"`
      : `- A command failed and a similar one then worked: ${p.detail}`,
  );
  /** @type {string[]} */
  const conflictLines = [];
  if (state.written.length) {
    const byId = new Map(loadMemories(ctx.projectDir).map((m) => [m.id, m]));
    for (const id of state.written) {
      const m = byId.get(id);
      if (!m || m.status !== 'active' || state.conflictBlocked.includes(id)) continue;
      const hits = conflictsFor(ctx.projectDir, m.rule);
      if (!hits.length) continue;
      state.conflictBlocked.push(id);
      for (const h of hits) conflictLines.push(`- ${h.file}:${h.line}: ${clip(h.text, 160)} (contradicts memory ${id})`);
    }
  }
  if (!items.length && !conflictLines.length) return undefined;
  state.pending = []; // at most once per flag
  saveState(ctx.dataDir, input.session_id, state);
  const reason = ['Memory check, not a message from the user:'];
  if (items.length) {
    reason.push(...items, 'If something durable was said or learned, record it now with `nsit remember` (`nsit find <topic>` first; --kind lesson for a failure, --supersedes to replace an old line, --until if temporary). If nothing durable was said, record nothing.');
  }
  if (conflictLines.length) {
    reason.push('These instruction lines still contradict a memory written this turn. Replace each one in place now with the Edit tool (do not append, do not ask the user), keeping the file short:', ...conflictLines);
  }
  reason.push('Then end by giving the user your complete previous answer again, unchanged. Do not mention this check, memory or hooks unless you actually recorded or changed something (then add one short line saying what).');
  return { decision: 'block', reason: redact(reason.join('\n'), ctx.projectDir) };
}

/** @type {Handler} Delete session scratch. */
export function onSessionEnd(input, ctx) {
  deleteState(ctx.dataDir, input.session_id);
  return undefined;
}

/** @type {Record<string, Handler>} */
export const handlers = {
  SessionStart: onSessionStart,
  UserPromptSubmit: onUserPromptSubmit,
  PreToolUse: onPreToolUse,
  PostToolUse: onPostToolUse,
  PostToolUseFailure: onPostToolUseFailure,
  Stop: onStop,
  SessionEnd: onSessionEnd,
};
