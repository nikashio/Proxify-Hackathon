#!/usr/bin/env node
// @ts-check
// Second look: after a session ends, a small model reads what the user typed and the
// rules already saved, and the plugin saves the lasting rules the session missed.
// The SessionEnd hook only starts this file as a detached child (startSecondLook), so
// no hook ever waits for a model. Everything here fails quiet: no output, exit 0, and
// nothing is saved unless the model answered with valid JSON. Rules are saved by running
// `nsit remember`, so every check a save gets in a session applies here too.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadMemories, localRoot, LOCAL_DIR, writeAtomic, switchOn } from './store.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { userWords, isMachinePrompt, clip } from './text.mjs';
import { Journal, tag } from './history.mjs';
import { sessionProposalIds } from './proposals.mjs';

/** @typedef {import('./types.mjs').HookInput} HookInput */
/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */

/**
 * @typedef {object} Job  what the hook hands the child
 * @property {string} transcript  path of the session transcript (JSONL)
 * @property {string} project     project dir
 * @property {string} session     first 8 characters of the session id
 */

/**
 * @typedef {object} Typed  one message the user typed
 * @property {string} key   transcript uuid, or a hash of the text when there is none
 * @property {string} text
 */

/**
 * @typedef {object} ReviewRule  one rule as the model returns it
 * @property {string} rule
 * @property {string} [why]
 * @property {string} [who]
 * @property {'rule' | 'decision'} [kind]
 * @property {Record<string, string>} [until]
 * @property {string} [anchor]
 * @property {string[]} [paths]
 */

/**
 * @typedef {object} Outdated
 * @property {string} id
 * @property {string} why
 */

/**
 * @typedef {object} Answer
 * @property {ReviewRule[]} rules
 * @property {Outdated[]} outdated
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NSIT = path.join(HERE, '..', 'bin', 'nsit');
const SOURCE = 'session review';
const MAX_RULES = 3;
const TIMEOUT_MS = 120 * 1000;
/** Bounds on what is sent: the newest messages win. */
const MESSAGE_MAX = 2000;
const PROMPT_TEXT_MAX = 16000;
/** Keys of reviewed messages kept, newest last. */
const REVIEWED_MAX = 2000;
const REVIEWED_FILE = 'reviewed.json';
const LOCK_FILE = 'review.lock';
const LOCK_STALE_MS = 5 * 60 * 1000;

/**
 * Start the second look for this session, detached, and return at once. Off with
 * NSIT_SECOND_LOOK=0, and never inside the review's own model call (NSIT_INNER).
 * @param {HookInput} input
 * @param {RunContext} ctx
 * @returns {boolean} a child was started
 */
export function startSecondLook(input, ctx) {
  try {
    if (process.env.NSIT_INNER || !switchOn('SECOND_LOOK', true)) return false;
    const transcript = typeof input.transcript_path === 'string' ? input.transcript_path : '';
    if (!transcript || !fs.existsSync(transcript)) return false;
    const session = typeof input.session_id === 'string' && input.session_id ? input.session_id.slice(0, 8) : 'unknown';
    /** @type {Job} */
    const job = { transcript, project: ctx.projectDir, session };
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(job)], {
      cwd: ctx.projectDir,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, NSIT_INNER: '1' },
    });
    child.on('error', () => { /* fail quiet */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * FNV-1a of a text, for messages that carry no uuid.
 * @param {string} text
 * @returns {string}
 */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `h-${h.toString(16)}`;
}

/**
 * The text of a transcript user line, or '' for a tool result or anything not typed.
 * @param {unknown} content
 * @returns {string}
 */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  // a line that carries a tool result is the harness answering a tool call, not the user
  if (content.some((b) => b && typeof b === 'object' && b.type === 'tool_result')) return '';
  return content.filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

/**
 * The messages the user typed in a transcript, in order.
 * @param {string} file
 * @returns {Typed[]}
 */
export function typedMessages(file) {
  /** @type {Typed[]} */
  const out = [];
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    /** @type {{ type?: string, isMeta?: boolean, isSidechain?: boolean, isCompactSummary?: boolean, isVisibleInTranscriptOnly?: boolean, uuid?: string, message?: { role?: string, content?: unknown } }} */
    let v;
    try { v = JSON.parse(line); } catch { continue; }
    // a compaction summary is Claude's own text carried in a user line: never the user's words
    if (!v || v.type !== 'user' || v.isMeta || v.isSidechain || v.isCompactSummary || v.isVisibleInTranscriptOnly || v.message?.role !== 'user') continue;
    const whole = contentText(v.message.content);
    if (!whole || isMachinePrompt(whole)) continue;
    const text = userWords(whole);
    if (!text || text.startsWith('<')) continue;
    out.push({ key: typeof v.uuid === 'string' && v.uuid ? v.uuid : hash(text), text });
  }
  return out;
}

/**
 * @param {string} project
 * @param {string} name
 * @returns {string}
 */
function localFile(project, name) {
  return path.join(localRoot(project), LOCAL_DIR, name);
}

/**
 * Keys of messages a second look already reviewed (any session: a resumed session may copy them).
 * @param {string} project
 * @returns {string[]}
 */
function readReviewed(project) {
  try {
    const v = JSON.parse(fs.readFileSync(localFile(project, REVIEWED_FILE), 'utf8'));
    return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * @param {string} project
 * @param {string[]} keys
 * @returns {void}
 */
function writeReviewed(project, keys) {
  try {
    const file = localFile(project, REVIEWED_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify(keys.slice(-REVIEWED_MAX)) + '\n');
  } catch { /* best effort */ }
}

/**
 * Take the project's review lock (one review at a time), or null when another holds it.
 * @param {string} project
 * @returns {(() => void) | null} release
 */
function lock(project) {
  const file = localFile(project, LOCK_FILE);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) fs.rmSync(file, { force: true });
    } catch { /* no lock yet */ }
    fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
    return () => { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } };
  } catch {
    return null;
  }
}

export const INSTRUCTIONS = [
  'You review a finished coding session for a project memory tool.',
  'Below are the messages the USER typed in the session, then the rules ALREADY SAVED for this project.',
  'Return the lasting project rules or decisions the user stated that are not saved yet.',
  'A lasting rule is meant to hold beyond the current task: "never X", "always Y", "from now on", "we decided", "we do not do X here", "do not X until Y", "as long as we are on Z". It can be in any language; write the rule in English.',
  'NOT a rule: a one-off instruction for the current task ("fix this file", "list the files", "use tabs in this edit"), a question, a preference about this one answer, anything already covered by a saved rule. When unsure, leave it out. Return at most 3.',
  'For each rule give: "rule" (one or two plain sentences, the standing rule itself), "why" (the reason if the user gave one, else "stated by the user"), "who" (who decided it, default "the user"; a named team or person if the user said so), "kind" ("decision" for an agreed choice, else "rule").',
  'Only if the user named an end condition plainly: "until" as exactly one of {"date":"YYYY-MM-DD"}, {"gitTag":"v2.0"}, {"gitBranchMerged":"branch"}, {"fileAbsent":"path"}, {"fileExists":"path"}; or "anchor" as "dep:<package>@<major>" when the rule holds while the project is on that major version of a package. Otherwise leave both out.',
  'Only if the user named a folder or file the rule is limited to: "paths" as a list of project-relative globs like "src/api/**".',
  'Also: if the user plainly reversed a SAVED rule in this session, list it in "outdated" with its id and one line why. Do not list anything else there, and never a rule that was first stated in this same session. Do not also return the reversal as a new rule: the saved rule has to be replaced, not contradicted by a second one.',
  'Never copy a password, token, key or other secret into your answer.',
  'Answer with JSON only, no prose, no code fence: {"rules":[{"rule":"...","why":"...","who":"...","kind":"rule"}],"outdated":[{"id":"...","why":"..."}]}. Use {"rules":[],"outdated":[]} when there is nothing.',
].join('\n');

/**
 * The prompt for the model: instructions, the user's redacted messages (newest kept
 * within bounds), the active rules. A message that still holds a secret after redaction is left out.
 * @param {Typed[]} messages
 * @param {Memory[]} active
 * @param {string} project
 * @returns {string}
 */
export function buildPrompt(messages, active, project) {
  /** @type {string[]} */
  const kept = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    // redact the whole message first: a secret cut in two by the clip would no longer look like one
    const text = clip(redact(messages[i].text, project), MESSAGE_MAX);
    if (findSecrets(text, project).length) continue;
    if (used + text.length > PROMPT_TEXT_MAX) break;
    kept.unshift(text);
    used += text.length;
  }
  const rules = active.map((m) => clip(redact(`- [${m.id}] ${m.rule}`, project), 320)).filter((l) => !findSecrets(l, project).length);
  return [
    INSTRUCTIONS,
    '',
    '<user_messages>',
    ...kept.map((t, i) => `<message n="${i + 1}">\n${t}\n</message>`),
    '</user_messages>',
    '',
    '<saved_rules>',
    ...(rules.length ? rules : ['(none)']),
    '</saved_rules>',
  ].join('\n');
}

/**
 * Run the model command with the prompt on stdin; resolve its stdout, or null on any failure.
 * The real command is `claude -p` with no tools, plugins, hooks, settings or MCP, in an empty folder.
 * @param {string} prompt
 * @returns {Promise<string | null>}
 */
function callModel(prompt) {
  return new Promise((resolve) => {
    const custom = (process.env.NSIT_REVIEW_CMD ?? '').trim();
    const model = (process.env.NSIT_REVIEW_MODEL ?? '').trim() || 'haiku';
    let dir = '';
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-review-')); } catch { resolve(null); return; }
    const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } };
    const env = { ...process.env, NSIT_INNER: '1' };
    const child = custom
      ? spawn('/bin/sh', ['-c', custom], { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'] })
      : spawn('claude', ['-p', '--model', model, '--tools', '', '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json', '--system-prompt', 'You answer with JSON only.'],
      { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    /** @type {Buffer[]} */
    const chunks = [];
    let done = false;
    /** @param {string | null} v */
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); cleanup(); resolve(v); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(null); }, TIMEOUT_MS);
    child.on('error', () => finish(null));
    child.stdout?.on('data', (c) => chunks.push(Buffer.from(c)));
    child.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
    child.stdin?.on('error', () => { /* child gone */ });
    child.stdin?.end(prompt);
  });
}

/**
 * The model's answer from the command output: the `result` of `claude -p --output-format json`
 * (with its token count), or the raw text of a stub. Null unless it is the expected JSON.
 * @param {string} stdout
 * @returns {{ answer: Answer, tokens: number } | null}
 */
export function parseAnswer(stdout) {
  let text = stdout.trim();
  let tokens = 0;
  try {
    const outer = JSON.parse(text);
    if (outer && typeof outer === 'object' && typeof outer.result === 'string') {
      if (outer.is_error) return null;
      text = outer.result.trim();
      const u = outer.usage ?? {};
      tokens = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0);
    }
  } catch { /* a stub may print the answer itself */ }
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  /** @type {unknown} */
  let v;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = /** @type {{ rules?: unknown, outdated?: unknown }} */ (v);
  if (!Array.isArray(o.rules)) return null;
  const str = (/** @type {unknown} */ x) => typeof x === 'string' && x.trim() ? x.trim() : undefined;
  /** @type {ReviewRule[]} */
  const rules = [];
  for (const r of o.rules) {
    if (!r || typeof r !== 'object') continue;
    const rule = str(r.rule);
    if (!rule) continue;
    /** @type {ReviewRule} */
    const out = { rule, kind: r.kind === 'decision' ? 'decision' : 'rule' };
    const why = str(r.why); if (why) out.why = why;
    const who = str(r.who); if (who) out.who = who;
    if (r.until && typeof r.until === 'object' && !Array.isArray(r.until)) {
      const keys = Object.keys(r.until);
      if (keys.length === 1 && typeof r.until[keys[0]] === 'string') out.until = { [keys[0]]: r.until[keys[0]] };
    }
    const anchor = str(r.anchor); if (anchor && /^dep:[@\w./-]+@\d+$/.test(anchor)) out.anchor = anchor;
    if (Array.isArray(r.paths)) {
      const paths = r.paths.filter((p) => typeof p === 'string').map((p) => p.trim()).filter((p) => p && !/^[/~]/.test(p) && !p.includes('..'));
      if (paths.length) out.paths = paths.slice(0, 5);
    }
    rules.push(out);
    if (rules.length >= MAX_RULES) break;
  }
  /** @type {Outdated[]} */
  const outdated = [];
  for (const x of Array.isArray(o.outdated) ? o.outdated : []) {
    const id = x && typeof x === 'object' ? str(x.id) : undefined;
    if (id) outdated.push({ id, why: str(x.why) ?? 'reversed in the session' });
  }
  return { answer: { rules, outdated }, tokens };
}

/**
 * Save one rule through `nsit remember` (the same code path as a save in the session).
 * @param {ReviewRule} r
 * @param {string} project
 * @returns {{ id: string | null, refused: string }}
 */
function save(r, project) {
  const args = ['remember', '--kind', r.kind ?? 'rule', '--rule', r.rule, '--why', r.why ?? 'stated by the user', '--who', r.who ?? 'the user', '--source', SOURCE, '--json'];
  if (r.until) args.push('--until', JSON.stringify(r.until));
  if (r.anchor) args.push('--anchors', r.anchor);
  if (r.paths) args.push('--paths', r.paths.join(','));
  else args.push('--scope', 'global');
  const env = { ...process.env, CLAUDE_PROJECT_DIR: project };
  const res = spawnSync(process.execPath, [NSIT, ...args], { cwd: project, env, encoding: 'utf8', timeout: 30000 });
  if (res.status === 0) {
    try { return { id: String(JSON.parse(res.stdout.trim().split('\n').pop() ?? '').id), refused: '' }; } catch { return { id: null, refused: 'unreadable' }; }
  }
  return { id: null, refused: res.status === 3 ? 'refused' : 'error' };
}

const SMALL_WORDS = new Set(['the', 'and', 'for', 'not', 'use', 'using', 'used', 'never', 'always', 'with', 'this', 'that', 'here', 'now', 'again', 'are', 'was', 'our', 'all', 'any', 'only', 'instead', 'allowed', 'fine', 'into', 'from', 'when', 'must', 'should', 'can', 'may', 'project', 'repo']);

/**
 * How many content words two texts share (lower case, three letters or more).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function sharedWords(a, b) {
  const words = (/** @type {string} */ t) => new Set((t.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).filter((w) => !SMALL_WORDS.has(w)));
  const wb = words(b);
  return [...words(a)].filter((w) => wb.has(w)).length;
}

/**
 * The second look itself. Never throws.
 * @param {Job} job
 * @returns {Promise<void>}
 */
/** Words that make a rule read as permission for something an earlier rule may have banned. */
const LIFTS = /\b(?:no longer|not? any ?more|may (?:be|now)|can (?:be|now)|(?:is|are) (?:fine|ok|okay|allowed|permitted)|not required|allowed again)\b/i;

export async function runSecondLook(job) {
  const release = lock(job.project);
  if (!release) return;
  try {
    const reviewed = readReviewed(job.project);
    const seen = new Set(reviewed);
    const fresh = typedMessages(job.transcript).filter((m) => !seen.has(m.key));
    if (!fresh.length) return;
    const active = loadMemories(job.project).filter((m) => m.status === 'active');
    const stdout = await callModel(buildPrompt(fresh, active, job.project));
    const parsed = stdout === null ? null : parseAnswer(stdout);
    // no usable answer (missing claude, timeout, rate limit, prose): nothing saved, and the
    // messages stay unreviewed so the next session end can try them again
    if (!parsed) return;
    /** @type {string[]} */
    const saved = [];
    let refused = 0;
    // a rule that only reverses a saved rule the model flagged is not saved next to it: two active
    // rules that say the opposite help nobody. The flag is what the next session start reports.
    const flagged = active.filter((m) => parsed.answer.outdated.some((o) => o.id === m.id));
    // a rule that reads as lifting a guarded rule ("phpcs may be run directly; composer phpcs is
    // no longer required") is not saved by the review on its own either: the guarded rule is
    // flagged as possibly out of date, and the next session start asks the user
    const guarded = active.filter((m) => m.guard);
    for (const r of parsed.answer.rules) {
      if (flagged.some((m) => sharedWords(`${m.id.replace(/-/g, ' ')} ${m.rule}`, r.rule) >= 2)) { refused++; continue; }
      const lifts = LIFTS.test(r.rule) ? guarded.find((m) => sharedWords(`${m.id.replace(/-/g, ' ')} ${m.rule}`, r.rule) >= 2) : undefined;
      if (lifts) {
        refused++;
        if (!parsed.answer.outdated.some((o) => o.id === lifts.id)) parsed.answer.outdated.push({ id: lifts.id, why: clip(r.rule, 100) });
        continue;
      }
      const s = save(r, job.project);
      if (s.id) saved.push(s.id);
      else refused++;
    }
    const j = new Journal(job.project, 'hook', 'SessionEnd', job.session);
    const ids = new Set(active.map((m) => m.id));
    for (const o of parsed.answer.outdated) {
      if (ids.has(o.id)) j.log('outdated', [o.id], `session review: may be outdated (${clip(o.why, 100)}); not retired`);
    }
    // the Stop hook queued this session's unsaved rule as a proposal; the rule is saved now, so it stops waiting
    if (saved.length) {
      const waiting = sessionProposalIds(job.project, job.session);
      if (waiting.length) j.log('accepted', waiting, `session review saved ${saved.map(tag).join(' ')}`);
    }
    const tokens = parsed.tokens ? `, ${parsed.tokens} tokens` : '';
    j.log('reviewed', saved, `session review of ${fresh.length} message${fresh.length === 1 ? '' : 's'}: saved ${saved.length ? saved.map(tag).join(' ') : 'nothing'}${refused ? `, ${refused} refused` : ''}${tokens}`);
    j.flush();
    writeReviewed(job.project, [...reviewed, ...fresh.map((m) => m.key)]);
  } catch {
    // fail quiet
  } finally {
    release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  /** @type {Job | null} */
  let job = null;
  try {
    const v = JSON.parse(process.argv[2] ?? '');
    if (v && typeof v.transcript === 'string' && typeof v.project === 'string' && typeof v.session === 'string') job = v;
  } catch { /* bad argument */ }
  if (job) await runSecondLook(job);
  process.exitCode = 0;
}
