// @ts-check
// Shared by replay.mjs and truth.mjs: which transcripts exist, which lines are prompts, and how
// to read a transcript only up to a recorded length. Not part of the plugin.
//
// "Tool-sent" uses the plugin's own MACHINE_SENT from this repository's solution/src/text.mjs, so
// every plugin version under test is measured against the same definition of a typed prompt.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { MACHINE_SENT } from '../../solution/src/text.mjs';

/** @typedef {{ type?: string, text?: string, id?: string, name?: string, input?: Record<string, unknown>, tool_use_id?: string, content?: unknown, is_error?: boolean }} Block */
/** @typedef {{ type?: string, subtype?: string, uuid?: string, isSidechain?: boolean, isMeta?: boolean, isCompactSummary?: boolean, cwd?: string, sessionId?: string, timestamp?: string, entrypoint?: string, message?: { id?: string, stop_reason?: string | null, content?: string | Block[] } }} Line */

/**
 * One top-level session transcript and the subagent transcripts that belong to it.
 * @typedef {object} SessionFile
 * @property {string} path       absolute
 * @property {string} rel        relative to the transcript root
 * @property {string} folder     project folder name under the root
 * @property {number} bytes      size when listed; reads stop here
 * @property {number} mtimeMs
 * @property {string} cwd        the session's working folder, from its first lines
 * @property {{ path: string, rel: string, bytes: number }[]} subagents
 */

/** Sessions in temp folders are throwaway runs (evals, scripts), not real work. */
export const TEMP_CWD = /^(?:\/private)?\/(?:tmp|var\/folders)\//;
/** Harness lines that never reach UserPromptSubmit. */
export const NOT_A_PROMPT = /^(?:<command-|<local-command|\[Request interrupted|Caveat:)/;
/** Text the user pasted from somewhere else (same shape the plugin strips). */
const PASTED = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content>/gi;

/** @param {unknown} content @returns {string} */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/**
 * The prompt on a transcript line, if it is one that reaches UserPromptSubmit.
 * @param {Line} o
 * @returns {{ text: string, toolSent: boolean } | null}
 */
export function promptOf(o) {
  if (o.type !== 'user' || o.isMeta || o.isCompactSummary) return null;
  const content = o.message?.content;
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) return null;
  const text = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!text || NOT_A_PROMPT.test(text)) return null;
  return { text, toolSent: MACHINE_SENT.test(text) };
}

/** @param {string} text @returns {boolean} nothing left once pasted text is removed */
export const pastedOnly = (text) => !text.replace(PASTED, ' ').trim();

/**
 * The first line that names a cwd or an entrypoint, from the first 64 KB.
 * @param {string} file
 * @returns {{ cwd: string, entrypoint: string, sessionId: string }}
 */
function headOf(file) {
  let head = '';
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    head = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
    fs.closeSync(fd);
  } catch { /* unreadable */ }
  for (const raw of head.split('\n')) {
    /** @type {Line} */
    let o;
    try { o = JSON.parse(raw); } catch { continue; }
    if (o && (o.cwd || o.entrypoint)) return { cwd: o.cwd ?? '', entrypoint: o.entrypoint ?? '', sessionId: o.sessionId ?? '' };
  }
  return { cwd: '', entrypoint: '', sessionId: '' };
}

/** @param {string} p @returns {fs.Stats | null} */
const statOf = (p) => { try { return fs.statSync(p); } catch { return null; } };

/**
 * Every top-level session transcript under root that was real interactive work (not a headless
 * `claude -p` run, not a session in a temp folder), sorted by path, with its subagent files:
 * `<folder>/<session>/subagents/agent-*.jsonl` and the older `<folder>/agent-*.jsonl`.
 * @param {string} root
 * @param {number} [sinceMs]
 * @returns {SessionFile[]}
 */
export function listSessions(root, sinceMs = 0) {
  /** @type {SessionFile[]} */
  const out = [];
  /** @type {string[]} */
  let folders = [];
  try { folders = fs.readdirSync(root).sort(); } catch { return out; }
  for (const folder of folders) {
    const dir = path.join(root, folder);
    if (!statOf(dir)?.isDirectory()) continue;
    const names = fs.readdirSync(dir).sort();
    /** @type {Map<string, { path: string, rel: string, bytes: number }[]>} */
    const oldAgents = new Map();
    for (const n of names) {
      if (!n.startsWith('agent-') || !n.endsWith('.jsonl')) continue;
      const p = path.join(dir, n);
      const st = statOf(p);
      const { sessionId } = headOf(p);
      if (!st || !sessionId) continue;
      oldAgents.set(sessionId, [...(oldAgents.get(sessionId) ?? []), { path: p, rel: path.relative(root, p), bytes: st.size }]);
    }
    for (const n of names) {
      if (n.startsWith('agent-') || !n.endsWith('.jsonl')) continue;
      const p = path.join(dir, n);
      const st = statOf(p);
      if (!st?.isFile() || st.mtimeMs < sinceMs) continue;
      const head = headOf(p);
      if (head.entrypoint === 'sdk-cli' || TEMP_CWD.test(head.cwd)) continue;
      const id = n.slice(0, -'.jsonl'.length);
      const subdir = path.join(dir, id, 'subagents');
      /** @type {{ path: string, rel: string, bytes: number }[]} */
      const subagents = [...(oldAgents.get(id) ?? [])];
      /** @type {string[]} */
      let subs = [];
      try { subs = fs.readdirSync(subdir).sort(); } catch { /* none */ }
      for (const s of subs) {
        if (!s.endsWith('.jsonl')) continue;
        const sp = path.join(subdir, s);
        const sst = statOf(sp);
        if (sst?.isFile()) subagents.push({ path: sp, rel: path.relative(root, sp), bytes: sst.size });
      }
      out.push({ path: p, rel: path.relative(root, p), folder, bytes: st.size, mtimeMs: st.mtimeMs, cwd: head.cwd, subagents });
    }
  }
  return out;
}

/**
 * Parsed lines of a transcript, read only up to `bytes` (a transcript still being written grows
 * between runs; a frozen manifest replays the same prefix every time). A line cut by the limit
 * does not parse and is dropped, the same way on every run.
 * @param {string} file
 * @param {number} bytes
 * @returns {AsyncGenerator<{ o: Line, line: number }>}
 */
export async function* readLines(file, bytes) {
  if (bytes <= 0) return;
  let stream;
  try { stream = fs.createReadStream(file, { encoding: 'utf8', start: 0, end: bytes - 1 }); } catch { return; }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let line = 0;
  try {
    for await (const raw of rl) {
      line++;
      if (!raw) continue;
      /** @type {Line} */
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      if (o && typeof o === 'object') yield { o, line };
    }
  } catch { /* file vanished mid-read */ }
}

/**
 * A seeded generator in [0, 1) (mulberry32), so a sample is the same on every run.
 * @param {string} seed
 * @returns {() => number}
 */
export function rng(seed) {
  let a = 0;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 0x9e3779b1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fisher-Yates with a seeded generator; returns a new array.
 * @template T
 * @param {T[]} xs
 * @param {() => number} rand
 * @returns {T[]}
 */
export function shuffle(xs, rand) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * The environment the plugin runs in, the same one the eval harness gives a hook
 * (evals/lib/engine.mjs childEnv): the host's env minus anything from a surrounding Claude
 * session, git or the plugin itself, HOME in a throwaway folder, notices off.
 * @param {string} home
 * @param {string} pluginRoot
 * @returns {Record<string, string>}
 */
export function pluginEnv(home, pluginRoot) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('CLAUDE') || k.startsWith('NSIT_') || k.startsWith('GIT_') || v === undefined) continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    PATH: `${path.join(pluginRoot, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
    CLAUDE_PLUGIN_ROOT: pluginRoot,
    GIT_CONFIG_NOSYSTEM: '1',
    NSIT_QUIET: '1',
  };
}

/**
 * Make this process run in that environment (for the in-process fast path), so the plugin's
 * code sees exactly what a spawned hook sees.
 * @param {Record<string, string>} env
 * @returns {void}
 */
export function adoptEnv(env) {
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
}

/**
 * What a hook's returned JSON says, in the terms the benchmarks count.
 * @param {string} event
 * @param {{ decision?: string, reason?: string, hookSpecificOutput?: { additionalContext?: string, permissionDecision?: string, permissionDecisionReason?: string } } | undefined} out
 * @returns {{ nudge: 'strong' | 'weak' | null, hold: 'rule' | 'conflict' | null, lesson: boolean, steer: boolean, deny: 'secret' | 'guard' | null, warn: boolean, contextChars: number }}
 */
export function readSignal(event, out) {
  const h = out?.hookSpecificOutput;
  const ctx = h?.additionalContext ?? '';
  const nudgeText = event === 'UserPromptSubmit' && /If this states a lasting project rule or decision, record it with `nsit remember`/.test(ctx);
  const block = event === 'Stop' && out?.decision === 'block';
  const denied = event === 'PreToolUse' && h?.permissionDecision === 'deny';
  return {
    nudge: nudgeText ? (/CLAUDE\.md line it contradicts/.test(ctx) ? 'strong' : 'weak') : null,
    hold: block ? (/contradict a memory written this turn/.test(out?.reason ?? '') && !/The user stated what may be a lasting rule/.test(out?.reason ?? '') ? 'conflict' : 'rule') : null,
    lesson: /^Lesson check:/m.test(ctx),
    steer: /failed 3 times the same way/.test(ctx),
    deny: denied ? (/^This would keep a secret\b/.test(h?.permissionDecisionReason ?? '') ? 'secret' : 'guard') : null,
    warn: event === 'PreToolUse' && /Guard warning/.test(ctx),
    contextChars: ctx.length + (block ? out?.reason?.length ?? 0 : 0) + (denied ? h?.permissionDecisionReason?.length ?? 0 : 0),
  };
}
