#!/usr/bin/env node
// @ts-check
// Noise benchmark: replay every Claude Code transcript on this machine through the
// plugin's real hook handlers and count how often the plugin speaks up per 100 turns.
// Not part of the plugin: nothing in solution/ imports this. No model, no network.
//
//   node evals/flywheel/replay.mjs                         # current plugin, all history
//   node evals/flywheel/replay.mjs --plugin /tmp/old/solution --label before
//   node evals/flywheel/replay.mjs --compare ~/.nsit-flywheel/replay/before.json
//   node evals/flywheel/replay.mjs --limit 30 --spawn       # one process per hook, as Claude Code runs them (slow; checks the fast path)
//
// Each session runs in its own empty throwaway project, so no memory exists: every
// nudge, hold and lesson check counted here is the plugin reacting to prompts and
// commands alone. Prompts and commands never leave this machine; samples in the report
// are the plugin's own history details (already redacted and clipped).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

/** @typedef {{ type?: string, text?: string, id?: string, name?: string, input?: Record<string, unknown>, tool_use_id?: string, content?: unknown, is_error?: boolean }} Block */
/** @typedef {{ type?: string, isSidechain?: boolean, isMeta?: boolean, isCompactSummary?: boolean, cwd?: string, sessionId?: string, timestamp?: string, entrypoint?: string, message?: { content?: string | Block[] } }} Line */
/** @typedef {{ decision?: string, reason?: string, hookSpecificOutput?: { additionalContext?: string, permissionDecision?: string } }} HookOut */
/** @typedef {(input: Record<string, unknown>, ctx: { projectDir: string, dataDir: string }) => Promise<HookOut | undefined>} Handler */
/** @typedef {{ t: string, type: string, event: string, detail?: string, ids?: string[] }} HistoryLine */

/**
 * @typedef {object} Totals
 * @property {number} sessions
 * @property {number} turns          prompts the user typed
 * @property {number} machinePrompts prompts a tool sent (task notifications, relays, scheduled tasks), also replayed
 * @property {number} bash
 * @property {number} bashFailed
 * @property {number} strong         strong nudges
 * @property {number} weak           weak nudges
 * @property {number} held           Stop holds
 * @property {number} lessons        lesson checks asked
 * @property {number} steered        "failed 3 times, change approach" lines
 * @property {number} errors         handler crashes
 * @property {number} contextChars   characters the hooks put in front of the model
 */

const args = process.argv.slice(2);
/** @param {string} name @returns {string | undefined} */
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const HERE = path.dirname(new URL(import.meta.url).pathname);
const PLUGIN = path.resolve(opt('plugin') ?? path.join(HERE, '../../solution'));
const ROOT = path.resolve(opt('root') ?? path.join(os.homedir(), '.claude', 'projects'));
const OUT = path.join(os.homedir(), '.nsit-flywheel', 'replay');
const LABEL = (opt('label') ?? 'current').replace(/[^\w.-]/g, '_');
const LIMIT = Number(opt('limit') ?? Infinity);
const SAMPLES = Number(opt('samples') ?? 25);
const SINCE = (() => {
  const s = opt('since');
  if (!s) return 0;
  const m = /^(\d+)([hd])$/.exec(s);
  return m ? Date.now() - Number(m[1]) * (m[2] === 'h' ? 3600e3 : 86400e3) : Date.parse(s) || 0;
})();
const COMPARE = opt('compare');
const SPAWN = args.includes('--spawn');
const TEMP_CWD = /^(?:\/private)?\/(?:tmp|var\/folders)\//;
/**
 * Tool results of calls that never ran (a denied permission prompt, a declined call, a hook or
 * one of Claude Code's own checks blocking it). Claude Code fires no PostToolUseFailure for
 * them (code.claude.com/docs/en/hooks: "Permission denials fire PreToolUse but not this event"),
 * so the replay does not either.
 */
const NEVER_RAN = /^\s*(?:Permission (?:to use|for)\b|The user doesn't want to (?:proceed|take this action)|<tool_use_error>|Claude Code's [\w ]{0,40}check|(?:PreToolUse:\w+ )?hook error|Hook PreToolUse\b)/i;
/** Harness lines that never reach UserPromptSubmit. */
const NOT_A_PROMPT = /^(?:<command-|<local-command|\[Request interrupted|Caveat:)/;
/** Prompts a tool sent; they do reach UserPromptSubmit, so they are replayed and counted apart. */
const MACHINE = /^\s*(?:\[[^\]\n]{0,160}\bnot (?:from )?the user\b|\[SYSTEM NOTIFICATION\b|<(?:cross-session-message|wake)\b|Context handoff\b|Background \(from the session that started this one\)|<(?:scheduled-task|task-notification|ci-monitor-event|side-sessions-event)\b|Delegated task node:)/i;

const { handlers } = /** @type {{ handlers: Record<string, Handler> }} */ (await import(pathToFileURL(path.join(PLUGIN, 'src', 'events.mjs')).href));
const { redact } = /** @type {{ redact: (text: string, projectDir: string) => string }} */ (await import(pathToFileURL(path.join(PLUGIN, 'src', 'secrets.mjs')).href));

/** @param {string} dir @returns {string[]} top-level session transcripts, no subagents */
function transcripts(dir) {
  /** @type {string[]} */
  const out = [];
  /** @type {fs.Dirent[]} */
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && dir === ROOT) out.push(...transcripts(p));
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try { if (fs.statSync(p).mtimeMs >= SINCE) out.push(p); } catch { /* gone */ }
    }
  }
  return out.sort();
}

/** @param {unknown} content @returns {string} */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/** @returns {Totals} */
const zero = () => ({ sessions: 0, turns: 0, machinePrompts: 0, bash: 0, bashFailed: 0, strong: 0, weak: 0, held: 0, lessons: 0, steered: 0, errors: 0, contextChars: 0 });
const totals = zero();
/** @type {Record<string, string[]>} */
const samples = { strong: [], weak: [], held: [], lessons: [], pairs: [], steered: [], errors: [] };
/** @param {keyof typeof samples} kind @param {string} text */
const sample = (kind, text) => { if (samples[kind].length < 2000) samples[kind].push(text); };

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-replay-'));
process.on('exit', () => { try { fs.rmSync(WORK, { recursive: true, force: true }); } catch { /* ignore */ } });

/**
 * Replay one transcript through the handlers.
 * @param {string} file
 * @param {number} n
 * @returns {Promise<boolean>} false when the session was skipped
 */
async function replay(file, n) {
  const projectDir = path.join(WORK, `p${n}`);
  const dataDir = path.join(WORK, `d${n}`);
  fs.mkdirSync(projectDir, { recursive: true });
  const ctx = { projectDir, dataDir };
  const session = `replay-${n}`;
  /** @type {Map<string, { name: string, input: Record<string, unknown> }>} */
  const tools = new Map();
  let started = false;
  let turnOpen = false;
  /** @type {{ command: string, error: string }[]} recent failed Bash commands, to show a lesson pair in full */
  const failedBash = [];

  /** @param {string} event @param {Record<string, unknown>} extra @returns {Promise<HookOut | undefined>} */
  const fire = async (event, extra) => {
    try {
      const input = { hook_event_name: event, session_id: session, cwd: projectDir, ...extra };
      /** @type {HookOut | undefined} */
      let out;
      if (SPAWN) {
        const r = spawnSync(process.execPath, [path.join(PLUGIN, 'hooks', 'hook.mjs')], {
          input: JSON.stringify(input), encoding: 'utf8', timeout: 10000,
          env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, CLAUDE_PLUGIN_DATA: dataDir, CLAUDE_PLUGIN_ROOT: PLUGIN, NSIT_QUIET: '1' },
        });
        out = r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') : undefined;
      } else {
        out = await handlers[event](input, ctx);
      }
      const h = out?.hookSpecificOutput;
      totals.contextChars += (h?.additionalContext?.length ?? 0) + (out?.decision === 'block' ? out.reason?.length ?? 0 : 0);
      return out;
    } catch (e) {
      totals.errors++;
      sample('errors', `${event}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
      return undefined;
    }
  };
  const stop = async () => {
    if (!turnOpen) return;
    turnOpen = false;
    const out = await fire('Stop', { stop_hook_active: false, last_assistant_message: '' });
    if (out?.decision === 'block') await fire('Stop', { stop_hook_active: true, last_assistant_message: '' });
  };

  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let first = true;
  for await (const raw of rl) {
    if (!raw) continue;
    /** @type {Line} */
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (first && (o.cwd || o.entrypoint)) {
      if (o.entrypoint === 'sdk-cli' || TEMP_CWD.test(o.cwd ?? '')) { rl.close(); return false; }
      first = false;
    }
    if (o.isSidechain) continue;
    if (!started) { started = true; await fire('SessionStart', { source: 'startup' }); }
    const content = o.message?.content;
    if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) if (b?.type === 'tool_use' && b.id && b.name) tools.set(b.id, { name: b.name, input: b.input ?? {} });
      continue;
    }
    if (o.type !== 'user') continue;
    const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
    if (results.length) {
      if (!turnOpen) continue;
      for (const r of results) {
        const tool = tools.get(r.tool_use_id ?? '');
        if (!tool) continue;
        const text = textOf(r.content).slice(0, 4000);
        if (tool.name === 'Bash') { totals.bash++; if (r.is_error) totals.bashFailed++; }
        const command = tool.name === 'Bash' && typeof tool.input.command === 'string' ? tool.input.command : '';
        if (r.is_error && NEVER_RAN.test(text)) continue;
        if (r.is_error) {
          await fire('PostToolUseFailure', { tool_name: tool.name, tool_input: tool.input, error: text });
          if (command) { failedBash.push({ command, error: text.split('\n').slice(0, 2).join(' ') }); if (failedBash.length > 20) failedBash.shift(); }
        } else {
          const out = await fire('PostToolUse', { tool_name: tool.name, tool_input: tool.input, tool_response: { stdout: text, stderr: '', interrupted: false, isImage: false } });
          const lesson = /^Lesson check: `([^`…]{1,60})/.exec(out?.hookSpecificOutput?.additionalContext ?? '');
          if (lesson && command) {
            // the full pair, redacted, for judging why two commands were paired (local report only)
            const head = lesson[1];
            const f = [...failedBash].reverse().find((x) => redact(x.command, projectDir).replace(/\s+/g, ' ').startsWith(head.replace(/\s+/g, ' ').trim()));
            const safe = (/** @type {string} */ t) => redact(t, projectDir).replace(/\s+/g, ' ').slice(0, 600);
            sample('pairs', JSON.stringify({ failed: f ? safe(f.command) : `${head}…`, error: f ? safe(f.error).slice(0, 120) : '', worked: safe(command) }));
          }
        }
      }
      continue;
    }
    if (o.isMeta || o.isCompactSummary) continue;
    const prompt = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (!prompt || NOT_A_PROMPT.test(prompt)) continue;
    await stop();
    if (MACHINE.test(prompt)) totals.machinePrompts++; else totals.turns++;
    turnOpen = true;
    await fire('UserPromptSubmit', { prompt });
  }
  if (!started) return false;
  await stop();
  await fire('SessionEnd', { reason: 'other' });

  // the plugin's own history says what it did, already redacted and clipped
  /** @type {HistoryLine[]} */
  let history = [];
  try {
    history = fs.readFileSync(path.join(projectDir, '.claude', 'memory.local', 'history.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { /* nothing happened */ }
  for (const h of history) {
    const where = path.basename(path.dirname(file)).slice(0, 40);
    if (h.type === 'nudged' && (h.detail ?? '').startsWith('strong')) { totals.strong++; sample('strong', `${where}: ${h.detail}`); }
    else if (h.type === 'nudged') { totals.weak++; sample('weak', where); }
    else if (h.type === 'held') { totals.held++; sample('held', `${where}: ${h.detail ?? ''}`); }
    else if (h.type === 'lesson-asked') { totals.lessons++; sample('lessons', `${where}: ${h.detail ?? ''}`); }
    else if (h.type === 'steered') { totals.steered++; sample('steered', `${where}: ${h.detail ?? ''}`); }
    else if (h.type === 'error') { totals.errors++; sample('errors', `${where}: ${h.detail ?? ''}`); }
  }
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  return true;
}

const t0 = Date.now();
const files = transcripts(ROOT);
let n = 0;
for (const file of files) {
  if (totals.sessions >= LIMIT) break;
  if (await replay(file, n++)) totals.sessions++;
  if (process.stderr.isTTY && n % 25 === 0) process.stderr.write(`\r${n}/${files.length} transcripts`);
}
if (process.stderr.isTTY) process.stderr.write('\n');
const seconds = Math.round((Date.now() - t0) / 1000);

/** @param {number} x @param {number} turns @returns {number} per 100 typed turns, one decimal */
const per100 = (x, turns) => (turns ? Math.round((x / turns) * 1000) / 10 : 0);
const rates = {
  strong: per100(totals.strong, totals.turns),
  weak: per100(totals.weak, totals.turns),
  held: per100(totals.held, totals.turns),
  lessons: per100(totals.lessons, totals.turns),
  steered: per100(totals.steered, totals.turns),
  contextTokens: per100(Math.ceil(totals.contextChars / 4), totals.turns),
};
const result = { label: LABEL, plugin: PLUGIN, generated: new Date().toISOString(), seconds, totals, rates };

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify(result, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, `${LABEL}.samples.json`), JSON.stringify(samples, null, 1) + '\n'); // every example (up to 2000 per kind), for analysis

/** @param {string[]} xs @returns {string[]} evenly spread picks, so one long session does not fill the list */
const spread = (xs) => (xs.length <= SAMPLES ? xs : Array.from({ length: SAMPLES }, (_, i) => xs[Math.floor((i * xs.length) / SAMPLES)]));
const rows = [
  ['strong nudges', totals.strong, rates.strong],
  ['weak nudges', totals.weak, rates.weak],
  ['Stop holds', totals.held, rates.held],
  ['lesson checks', totals.lessons, rates.lessons],
  ['steers (3rd identical failure)', totals.steered, rates.steered],
  ['context tokens from hooks', Math.ceil(totals.contextChars / 4), rates.contextTokens],
];
const md = [
  `# Noise replay: ${LABEL}`,
  '',
  `${totals.sessions} sessions, ${totals.turns} typed turns, ${totals.machinePrompts} tool-sent prompts, ${totals.bash} Bash calls (${totals.bashFailed} failed). Plugin: \`${PLUGIN}\`. ${seconds} s. Hook errors: ${totals.errors}.`,
  '',
  'No memories exist in the replay, so every line below is the plugin reacting to prompts and commands alone. Rates are per 100 typed turns.',
  '',
  '| what | count | per 100 turns |',
  '|---|---|---|',
  ...rows.map(([k, c, r]) => `| ${k} | ${c} | ${r} |`),
  '',
  ...Object.entries(samples).filter(([k, v]) => v.length && k !== 'weak').flatMap(([k, v]) => [`## ${k} (${v.length >= 2000 ? '2000+' : v.length}, ${Math.min(SAMPLES, v.length)} shown)`, '', ...spread(v).map((x) => `- ${x.replace(/\s+/g, ' ').slice(0, 220)}`), '']),
].join('\n');
fs.writeFileSync(path.join(OUT, `${LABEL}.md`), md);

console.log(rows.map(([k, c, r]) => `${String(k).padEnd(32)} ${String(c).padStart(7)}   ${String(r).padStart(6)} /100 turns`).join('\n'));
console.log(`${totals.sessions} sessions, ${totals.turns} typed turns, ${totals.machinePrompts} tool-sent prompts, ${totals.errors} hook errors, ${seconds} s`);

if (COMPARE) {
  /** @type {{ label: string, rates: Record<string, number> }} */
  const base = JSON.parse(fs.readFileSync(COMPARE, 'utf8'));
  console.log(`\nagainst ${base.label}:`);
  for (const k of Object.keys(rates)) {
    const a = base.rates[k] ?? 0;
    const b = /** @type {Record<string, number>} */ (rates)[k];
    console.log(`  ${k.padEnd(14)} ${String(a).padStart(7)} -> ${String(b).padStart(7)}  (${b - a >= 0 ? '+' : ''}${Math.round((b - a) * 10) / 10})`);
  }
}
console.log(`report: ${path.join(OUT, `${LABEL}.md`)}`);
