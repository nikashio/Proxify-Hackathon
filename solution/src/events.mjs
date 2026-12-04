// @ts-check
// One handler per hook event. Each returns the JSON to print, or undefined for
// "say nothing". Every string that leaves a handler or lands in scratch is redacted.

import fs from 'node:fs';
import path from 'node:path';
import { loadMemories, addStrike, guardMode, strikesPath } from './store.mjs';
import { memoriesForCommand, memoriesForRelPaths, memoriesForPrompt, firingGuards, relativeToProject, bashWrites, bashWritesAnywhere, bashInlineCodeFiles, bashPaths, bashGuardMatches, runsNsitRemember, runsNsit, nsitGuardTamperIds } from './match.mjs';
import { loadState, saveState, deleteState } from './scratch.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { durableSignal, similarCommands, commandParts, clip } from './text.mjs';

/** @typedef {import('./types.mjs').HookInput} HookInput */
/** @typedef {import('./types.mjs').HookOutput} HookOutput */
/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {(input: HookInput, ctx: RunContext) => HookOutput | undefined | Promise<HookOutput | undefined>} Handler */

// check.mjs (git, anchors) and lint.mjs (instruction files) load only on the paths that need them.
/** @returns {Promise<typeof import('./check.mjs')>} */
const loadCheck = () => import('./check.mjs');
/** @returns {Promise<typeof import('./lint.mjs')>} */
const loadLint = () => import('./lint.mjs');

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
  const who = withWho ? ` (${[m.who, m.when].filter(Boolean).join(', ')}) [${m.id}]` : '';
  const until = m.until?.note ? ` Until: ${m.until.note}.` : '';
  return `- ${sentence(clip(m.rule, 300))} Why: ${sentence(clip(m.why, 200))}${until}${who}`;
}

/**
 * Lines for scoped memories, most recent first, within the per-call budget; the ones
 * shown are marked as injected, the rest stay unshown for the next matching call.
 * @param {Memory[]} list
 * @param {import('./scratch.mjs').SessionState} state
 * @returns {string[]}
 */
function injectWithinBudget(list, state) {
  if (!list.length) return [];
  const sorted = [...list].sort((x, y) => (y.when || '').localeCompare(x.when || ''));
  const lines = ['Project memory:'];
  let used = 100;
  for (const m of sorted) {
    const line = memoryLine(m, false);
    if (lines.length > 1 && used + line.length + 1 > INJECT_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
    state.injected.push(m.id);
  }
  const more = sorted.length - (lines.length - 1);
  if (more > 0) lines.push(`- ${more} more memories match; they come up at the next matching call.`);
  return lines;
}

/**
 * Deny reason for a guard: "<rule>. Why: <why>. Instead: <instead>".
 * @param {Memory} m
 * @returns {string}
 */
function denyReason(m) {
  const instead = m.guard?.instead ? ` Instead: ${sentence(m.guard.instead)}` : '';
  return `${sentence(m.rule)} Why: ${sentence(m.why)}${instead} [${m.id}]`;
}

const SESSION_START_MAX_CHARS = 800 * 4; // the contract allows 1,500 tokens; stay well under
/** Stale and needs-review lines shown at session start, most recent first. */
const MAX_REVIEW_LINES = 10;
/** Memories injected by one PreToolUse or UserPromptSubmit call (the contract allows 1,500 tokens; stay well under). */
const INJECT_MAX_CHARS = 800 * 4;

/** @type {Handler} Run `check`, then inject the capture protocol, global memories and review lines (bounded). */
export async function onSessionStart(input, ctx) {
  const { runCheck, brokenAnchor, waitingBranch } = await loadCheck();
  if (input.source === 'compact' || input.source === 'clear') {
    const state = loadState(ctx.dataDir, input.session_id);
    if (state.injected.length) {
      state.injected = [];
      saveState(ctx.dataDir, input.session_id, state);
    }
  }
  const { memories } = runCheck(ctx.projectDir, false);
  const byWhen = (/** @type {Memory} */ x, /** @type {Memory} */ y) => (y.when || '').localeCompare(x.when || '');
  const globals = memories.filter((m) => m.status === 'active' && m.scope.global).sort(byWhen);
  const review = memories.filter((m) => m.status === 'stale' || waitingBranch(m, ctx.projectDir)).sort(byWhen);
  let used = PROTOCOL.length + 200;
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
  if (reviewLines.length) lines.push('', ...reviewLines);
  if (reviewLines.length < review.length) lines.push(`- ${review.length - reviewLines.length} more memories need review; run \`nsit list --all\`.`);
  return context('SessionStart', lines.join('\n'));
}

const USER_LIFT_INTENT = /\b(?:retire|remove|delete|drop|lift|disable|turn off|switch off|unblock|stop blocking|stop enforcing|clear|override|replace|update|change|allow)\b[^.\n]{0,80}\b(?:rule|guard|block|memory|freeze|policy|restriction|lock|ban)\b|\b(?:rule|guard|block|memory|freeze|policy|restriction)\b[^.\n]{0,80}\b(?:retire[ds]?|remove[ds]?|lift(?:ed)?|disable[ds]?|turn(?:ed)? off|unblock(?:ed)?|no longer applies|can go|is over)\b/i;

/** @type {Handler} Inject prompt-scoped memories; flag durable decisions. */
export async function onUserPromptSubmit(input, ctx) {
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  const state = loadState(ctx.dataDir, input.session_id);
  const safePrompt = redact(head(prompt, 90), ctx.projectDir);
  state.pending = []; // a new turn starts
  state.written = [];
  state.userAskedLift = USER_LIFT_INTENT.test(head(prompt, 2000));
  const lines = [];
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  const matched = memoriesForPrompt(active, prompt).filter((m) => !state.injected.includes(m.id));
  const stillActive = matched.length ? (await loadCheck()).stillActive : null;
  lines.push(...injectWithinBudget(matched.filter((m) => !!stillActive && stillActive(m, ctx.projectDir)), state));
  const signal = durableSignal(head(prompt, 4000));
  if (signal === 'strong') state.pending.push({ kind: 'decision', detail: clip(safePrompt, 90) });
  if (signal === 'strong') {
    lines.push('If this states a lasting project rule or decision, record it with `nsit remember` and edit any CLAUDE.md line it contradicts in place now; otherwise ignore this note.');
  } else if (signal) {
    lines.push('If this states a lasting project rule or decision, record it with `nsit remember`; otherwise ignore this note.');
  }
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
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/**
 * Canonical absolute path for comparing memory file targets (resolves symlinks such as /var vs /private/var).
 * @param {string} p
 * @returns {string}
 */
function canonical(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch {
    try { return path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch { return abs; }
  }
}

/**
 * Prevent Claude from deleting, editing or silently retiring an active guarded memory
 * without an explicit user request. Direct edits/deletes of guarded memory files are
 * always denied; `nsit retire` or dropping a guard via `--supersedes` requires the user
 * to have asked to lift/retire a rule in the current turn.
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
  for (const m of guarded) {
    byFile.set(canonical(m.file), m);
    byId.set(m.id, m);
  }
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
    }
    const tamperIds = nsitGuardTamperIds(ti.command);
    if (tamperIds.length) {
      const state = loadState(ctx.dataDir, sessionId);
      if (!state.userAskedLift) {
        for (const id of tamperIds) {
          const hit = byId.get(id);
          if (hit && await live(hit)) {
            return deny(`Cannot retire or unguard active guarded memory [${hit.id}] without the user asking. Ask the user to lift this rule, or have them run \`nsit retire ${hit.id} --reason ...\` directly.`);
          }
        }
      }
    }
  }
  return undefined;
}

/** @type {Handler} Secret write guard; protect active guarded memories; inject scoped memories once per session; enforce guards. */
export async function onPreToolUse(input, ctx) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  const denied = secretWriteDenial(tool, ti, ctx, input.cwd);
  if (denied) return denied;
  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  if (!active.length) return undefined;
  const checked = new Map();
  /** @type {((m: Memory, dir: string) => boolean) | null} */
  let checkFn = null;
  /** @param {Memory} m */
  const liveAsync = async (m) => {
    if (!checked.has(m.id)) {
      checkFn ??= (await loadCheck()).stillActive;
      checked.set(m.id, checkFn(m, ctx.projectDir));
    }
    return checked.get(m.id);
  };
  const tamper = await guardTamperDenial(tool, ti, active, ctx, input.session_id, input.cwd, liveAsync);
  if (tamper) return tamper;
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
  const stillActive = checkFn ?? (guarded.length || scoped.length ? (await loadCheck()).stillActive : () => true);
  /** @param {Memory} m */
  const live = (m) => {
    if (!checked.has(m.id)) checked.set(m.id, stillActive(m, ctx.projectDir));
    return checked.get(m.id);
  };
  guarded = guarded.filter(live);
  // a strike is counted on this machine, never in the committed memory file
  guarded = guarded.map((g) => addStrike(ctx.projectDir, g));
  const blocking = guarded.filter((g) => guardMode(g) === 'block');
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
  lines.push(...injectWithinBudget(scoped.filter((m) => !guardIds.includes(m.id) && !state.injected.includes(m.id) && !m.scope.global && live(m)), state));
  for (const g of guarded) {
    lines.push(`Guard warning, the next match is blocked: ${denyReason(g)}`);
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
  if (runsNsitRemember(command)) {
    state.pending = [];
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
  state.failures = state.failures.filter((f) => state.seq - f.seq <= RECENT_TOOL_CALLS);
  const safeCommand = redact(head(command, 500), ctx.projectDir);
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
  const pair = `\`${clip(failure.command, 160)}\` failed${failure.error ? ` (${clip(failure.error, 60)})` : ''}, then \`${clip(safeCommand, 160)}\` worked`;
  state.pending.push({ kind: 'lesson', detail: pair });
  saveState(ctx.dataDir, input.session_id, state);
  const home = /(?:^|[\s'"=:])~\/|\/(?:Users|home)\/[^/\s]+\//.test(safeCommand);
  const text = `Lesson check: ${pair}. If this shows how the project works, record it with \`nsit remember --kind lesson --commands <regex>${home ? ' --private' : ''}\`.`;
  return context('PostToolUse', redact(text, ctx.projectDir));
}

/** @type {Handler} Record the failed command in session scratch (redacted). */
export async function onPostToolUseFailure(input, ctx) {
  const command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  const state = loadState(ctx.dataDir, input.session_id);
  state.seq += 1;
  const tool = input.tool_name ?? '';
  const error = clip(redact(head(typeof input.error === 'string' ? input.error : '', 60), ctx.projectDir), 60);
  if (tool === 'Bash' && command && runsNsitRemember(command)) {
    // a refused nsit remember (duplicate, conflict) still counts as handled at Stop
    state.pending = [];
    saveState(ctx.dataDir, input.session_id, state);
    return undefined;
  }
  if (tool === 'Bash' && command) {
    state.failures.push({ seq: state.seq, command: clip(redact(head(command, 500), ctx.projectDir), 500), error });
    state.failures = state.failures.filter((f) => state.seq - f.seq <= RECENT_TOOL_CALLS).slice(-RECENT_TOOL_CALLS);
  }
  const ti = input.tool_input ?? {};
  const subject = tool === 'Bash' ? commandParts(redact(head(command, 300), ctx.projectDir)).map((p) => p.join(' ')).join(' && ')
    : typeof ti.file_path === 'string' ? ti.file_path : typeof ti.notebook_path === 'string' ? ti.notebook_path : '';
  let out;
  if (subject) {
    const { createHash } = await import('node:crypto'); // loaded here only: it adds 10 ms to every hook otherwise
    const key = createHash('sha256').update(`${tool}\u0000${subject}`).digest('hex').slice(0, 32);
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
export async function onStop(input, ctx) {
  if (input.stop_hook_active === true) return undefined;
  const state = loadState(ctx.dataDir, input.session_id);
  const items = state.pending.map((p) =>
    p.kind === 'decision'
      ? `The user stated what may be a lasting rule: "${p.detail}".`
      : `${p.detail}.`,
  );
  /** @type {string[]} */
  const conflictLines = [];
  if (state.written.length) {
    const byId = new Map(loadMemories(ctx.projectDir).map((m) => [m.id, m]));
    for (const id of state.written) {
      const m = byId.get(id);
      if (!m || m.status !== 'active' || state.conflictBlocked.includes(id)) continue;
      const hits = (await loadLint()).conflictsFor(ctx.projectDir, m.rule);
      if (!hits.length) continue;
      state.conflictBlocked.push(id);
      for (const h of hits) conflictLines.push(`- ${h.file}:${h.line}: ${clip(h.text, 160)} (contradicts memory ${id})`);
    }
  }
  if (!items.length && !conflictLines.length) return undefined;
  state.pending = []; // at most once per flag
  saveState(ctx.dataDir, input.session_id, state);
  /** @type {string[]} */
  const reason = [];
  if (items.length) {
    reason.push(...items, 'If it is lasting, record it now with `nsit remember` (--kind lesson for a failure); otherwise record nothing.');
  }
  if (conflictLines.length) {
    reason.push('These instruction lines contradict a memory written this turn. Replace each in place now (do not append, do not ask):', ...conflictLines);
  }
  reason.push('Then give your complete previous answer again; do not mention this check, memory or hooks unless you recorded or changed something.');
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
