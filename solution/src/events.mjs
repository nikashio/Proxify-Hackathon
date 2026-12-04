// @ts-check
// One handler per hook event. Each returns the JSON to print, or undefined for
// "say nothing". Every string that leaves a handler or lands in scratch is redacted.

import path from 'node:path';
import { runCheck, brokenAnchor, stillActive } from './check.mjs';
import { conflictsFor } from './lint.mjs';
import { loadMemories, updateMemory } from './store.mjs';
import { memoriesForCommand, memoriesForRelPaths, memoriesForPrompt, firingGuards, relativeToProject, bashWrites, bashPaths, bashGuardMatches } from './match.mjs';
import { loadState, saveState, deleteState } from './scratch.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { durableSignal, similarCommands, commandParts, clip } from './text.mjs';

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

const SESSION_START_MAX_CHARS = 1500 * 4;

/** @type {Handler} Run `check`, then inject the capture protocol, global memories and stale flags (bounded). */
export function onSessionStart(input, ctx) {
  if (input.source === 'compact' || input.source === 'clear') {
    const state = loadState(ctx.dataDir, input.session_id);
    if (state.injected.length) {
      state.injected = [];
      saveState(ctx.dataDir, input.session_id, state);
    }
  }
  const { memories } = runCheck(ctx.projectDir);
  const globals = memories.filter((m) => m.status === 'active' && m.scope.global).sort((x, y) => (y.when || '').localeCompare(x.when || ''));
  const stale = memories.filter((m) => m.status === 'stale');
  const staleLines = stale.map((m) => {
    const broken = m.anchors ? brokenAnchor(m.anchors, ctx.projectDir, true) : null;
    const what = broken ? broken.reason : 'an anchor is broken';
    return redact(`- [${m.id}] stale, needs review: ${what}. It said: "${clip(m.rule, 120)}" Verify, then supersede or retire it.`, ctx.projectDir);
  });
  const head = [PROTOCOL];
  const tail = staleLines.length ? ['', 'Needs review, do not treat as true:', ...staleLines] : [];
  let used = head.join('\n').length + tail.join('\n').length + 120;
  /** @type {string[]} */
  const memLines = [];
  for (const m of globals) {
    const line = redact(memoryLine(m, true), ctx.projectDir);
    if (used + line.length + 1 > SESSION_START_MAX_CHARS) break;
    memLines.push(line);
    used += line.length + 1;
  }
  const lines = [...head];
  if (memLines.length) lines.push('', 'Project memories (active):', ...memLines);
  if (memLines.length < globals.length) lines.push(`- ${globals.length - memLines.length} more active memories not shown; run \`nsit list\` to see them.`);
  lines.push(...tail);
  return context('SessionStart', lines.join('\n'));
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

const FILE_TOOLS = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
/** Files kept between sessions: the store, CLAUDE.md / CLAUDE.local.md / AGENTS.md at any depth, .claude/rules. */
const KEPT_FILE = /(?:^|\/)(?:CLAUDE\.md|CLAUDE\.local\.md|AGENTS\.md)$|(?:^|\/)\.claude\/(?:memory|memory\.local|rules)\//;
const RUNS_NSIT = /(?:^|[^\w.-])nsit(?:\s|$)/;

/**
 * @param {string} p a path, absolute or relative
 * @returns {boolean}
 */
function isKeptFile(p) {
  return KEPT_FILE.test(p.split(path.sep).join('/'));
}

/**
 * Deny output for the secret write guard, or undefined (docs/CONTRACT.md section 3).
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @param {RunContext} ctx
 * @param {string} [cwd] folder the command runs in
 * @returns {HookOutput | undefined}
 */
function secretWriteDenial(tool, ti, ctx, cwd) {
  /** @type {string} */
  let text = '';
  let where = '';
  if (tool === 'Bash' && typeof ti.command === 'string') {
    const kept = bashWrites(ti.command, ctx.projectDir, cwd).filter(isKeptFile);
    if (RUNS_NSIT.test(ti.command)) { text = ti.command; where = 'an nsit command'; }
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
  const reason = `Denied: a secret (${hits[0].kind}) would be kept in ${where}. Instead: name the variable or the file where the value lives (for example STRIPE_KEY in .env), never the value.`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/** @type {Handler} Secret write guard; inject command/path-scoped memories once per session; enforce guards. */
export function onPreToolUse(input, ctx) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  const denied = secretWriteDenial(tool, ti, ctx, input.cwd);
  if (denied) return denied;
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  if (!active.length) return undefined;
  /** @type {Memory[]} */
  let scoped = [];
  /** @type {Memory[]} */
  let guarded = [];
  if (tool === 'Bash' && typeof ti.command === 'string') {
    const writes = bashWrites(ti.command, ctx.projectDir, input.cwd);
    scoped = [...new Set([...memoriesForCommand(active, ti.command), ...memoriesForRelPaths(active, bashPaths(ti.command, ctx.projectDir, input.cwd))])];
    guarded = firingGuards(active, tool, { command: ti.command, writes });
  } else if (FILE_TOOLS.includes(tool)) {
    const file = typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
    const rel = file ? relativeToProject(file, ctx.projectDir) : null;
    if (rel !== null) {
      scoped = memoriesForRelPaths(active, [rel]);
      if (tool !== 'Read') guarded = firingGuards(active, tool, { rel });
    }
  }
  // point of use: a met until or a broken anchor takes the memory out right now
  const checked = new Map();
  /** @param {Memory} m */
  const live = (m) => {
    if (!checked.has(m.id)) checked.set(m.id, stillActive(m, ctx.projectDir));
    return checked.get(m.id);
  };
  guarded = guarded.filter(live);
  guarded = guarded.map((g) => updateMemory(g, (m) => {
    m.strikes = (m.strikes || 0) + 1;
    if (m.guard && m.guard.mode === 'watch' && m.strikes >= 2) m.guard.mode = 'block';
  }));
  const blocking = guarded.filter((g) => g.guard?.mode === 'block');
  if (blocking.length) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: redact(blocking.map(denyReason).join('\n'), ctx.projectDir),
      },
    };
  }
  const state = loadState(ctx.dataDir, input.session_id);
  const guardIds = guarded.map((g) => g.id);
  const lines = [];
  for (const m of scoped) {
    if (guardIds.includes(m.id) || state.injected.includes(m.id) || m.scope.global) continue;
    if (!live(m)) continue;
    state.injected.push(m.id);
    lines.push(memoryLine(m, false));
  }
  if (lines.length) lines.unshift('Project memories for this step:');
  for (const g of guarded) {
    lines.push(`Guard warning (strike ${g.strikes} of 2, the next attempt is blocked): ${denyReason(g)}`);
    if (!state.injected.includes(g.id)) state.injected.push(g.id);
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
  if (sameCommand(failure.command, safeCommand)) {
    // the same command now works (tests fixed, checks finished): not a lesson, the failure is settled
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  const pair = `\`${clip(failure.command, 160)}\` failed${failure.error ? ` (${clip(failure.error, 100)})` : ''}, then \`${clip(safeCommand, 160)}\` worked`;
  state.pending.push({ kind: 'lesson', detail: pair });
  saveState(ctx.dataDir, input.session_id, state);
  const home = /(?:^|[\s'"=:])~\/|\/(?:Users|home)\/[^/\s]+\//.test(safeCommand);
  const text = `Lesson check: ${pair}. If this is how the project works, not a one-off, record it: \`nsit remember --kind lesson\` with --commands${home ? ' and --private (machine path)' : ''}.`;
  return context('PostToolUse', redact(text, ctx.projectDir));
}

/** @type {Handler} Record the failed command in session scratch (redacted). */
export function onPostToolUseFailure(input, ctx) {
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  const state = loadState(ctx.dataDir, input.session_id);
  state.seq += 1;
  const tool = input.tool_name ?? '';
  const error = clip(redact(typeof input.error === 'string' ? input.error : '', ctx.projectDir), 200);
  if (tool === 'Bash' && command && NSIT_REMEMBER.test(command)) {
    // a refused nsit remember (duplicate, conflict) still counts as handled at Stop
    state.recorded = true;
    state.pending = [];
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  if (tool === 'Bash' && command) {
    state.failures.push({ seq: state.seq, command: clip(redact(command, ctx.projectDir), 500), error });
    state.failures = state.failures.filter((f) => state.seq - f.seq <= RECENT_TOOL_CALLS).slice(-RECENT_TOOL_CALLS);
  }
  const ti = input.tool_input ?? {};
  const subject = tool === 'Bash' ? commandParts(command).map((p) => p.join(' ')).join(' && ')
    : typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
  let out;
  if (subject) {
    const key = redact(`${tool}\u0000${subject}`, ctx.projectDir).slice(0, 300);
    const n = (state.failCounts[key] ?? 0) + 1;
    state.failCounts[key] = n;
    if (n === 3) {
      let line = `This ${tool} call has failed 3 times the same way${error ? ` (${clip(error, 120)})` : ''}. Stop retrying it and change approach.`;
      if (tool === 'Bash') {
        const m = loadMemories(ctx.projectDir).find((x) => x.status === 'active'
          && (memoriesForCommand([x], command).length > 0 || (x.guard?.tool === 'Bash' && bashGuardMatches(x.guard.pattern, command))));
        if (m) line += ` Project memory: ${sentence(clip(m.rule, 200))}`;
      }
      out = context('PostToolUseFailure', redact(line, ctx.projectDir));
    }
  }
  saveState(ctx.dataDir, input.session_id, state);
  return out;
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
