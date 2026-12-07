#!/usr/bin/env node
// @ts-check
// Read-only T3 Code enrichment for the flywheel: joins local Claude sessions with
// T3 Code's SQLite V2 projections (~/.t3/userdata/statev2.sqlite) to surface signals
// Claude Code's raw JSONL transcripts do not record:
//   - ground-truth prompt origin (user:web/mobile vs agent:mcp/provider/server)
//   - reconciled turn token usage (including steered segments + subagent/compaction otherUsage)
//   - run duration, queue wait, interrupted/rolled-back runs
//   - per-turn git checkpoint file lists (including files modified indirectly via Bash)
//   - settled command_execution statuses (failed vs interrupted vs cancelled)
//
// Standalone usage:
//   node evals/flywheel/t3code.mjs                   # writes ~/.nsit-flywheel/t3code-audit.md
//   node evals/flywheel/t3code.mjs --t3-db /path/db  # custom statev2.sqlite path
//
// Not part of the plugin: nothing in solution/ imports this. No network, zero external deps.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { durableSignal, neverRan, comparisonOnly, exploratoryFailure, similarCommands, commandParts, clip } from '../../solution/src/text.mjs';
import { redact } from '../../solution/src/secrets.mjs';

/**
 * @typedef {object} T3RunRecord
 * @property {string} id
 * @property {string} threadId
 * @property {string} nativeThreadId
 * @property {string} status
 * @property {string} origin           direct | delegated | restart_cont | manual_cont | limit_cont
 * @property {string} requestedAt
 * @property {string | null} startedAt
 * @property {string | null} completedAt
 * @property {number | null} durationMs
 * @property {number | null} queueWaitMs
 * @property {number} inputTokens
 * @property {number} cachedInputTokens
 * @property {number} outputTokens
 * @property {number} otherOutputTokens
 * @property {string[]} checkpointFiles
 */

/**
 * @typedef {object} T3MessageRecord
 * @property {string} runId
 * @property {string} createdAt
 * @property {string} createdBy        user | agent | system
 * @property {string} creationSource   web | mobile | mcp | provider | server | ...
 * @property {string} head             first 64 chars (normalized) for turn matching
 * @property {string} text             raw message text (in memory only, never persisted unredacted)
 */

/**
 * @typedef {object} T3CommandRecord
 * @property {string} runId
 * @property {number} ordinal
 * @property {string} status           completed | failed | interrupted | cancelled
 * @property {string} input
 * @property {string} output
 */

/**
 * @typedef {object} T3SessionData
 * @property {string} nativeThreadId
 * @property {T3RunRecord[]} runs
 * @property {T3MessageRecord[]} messages
 * @property {T3CommandRecord[]} commands
 */

/**
 * @typedef {object} T3CodeData
 * @property {boolean} available
 * @property {string} dbPath
 * @property {Map<string, T3SessionData>} sessions
 * @property {object} summary
 */

const DEFAULT_DB = path.join(os.homedir(), '.t3', 'userdata', 'statev2.sqlite');

/** @param {string} s @returns {string} */
export function normHead(s) {
  return (s || '').replace(/\s+/g, ' ').trim().slice(0, 64).toLowerCase();
}

/**
 * Load read-only Claude run/turn/message/checkpoint data from T3 Code's statev2.sqlite.
 * Gracefully returns `{ available: false }` when the DB or `node:sqlite` is unavailable.
 * @param {string} [dbPath]
 * @returns {Promise<T3CodeData>}
 */
export async function loadT3CodeData(dbPath = DEFAULT_DB) {
  const empty = {
    available: false,
    dbPath,
    sessions: new Map(),
    summary: {
      claudeThreads: 0, claudeRuns: 0, completed: 0, failed: 0, interrupted: 0, cancelled: 0, rolledBack: 0,
      userMessages: 0, agentMessages: 0, checkpointsWithFiles: 0, turnsWithUsage: 0,
      totalInputTokens: 0, totalCachedInputTokens: 0, totalOutputTokens: 0, totalOtherOutputTokens: 0,
      p50DurationSec: 0, p95DurationSec: 0,
    },
  };
  if (!dbPath || !fs.existsSync(dbPath)) return empty;
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return empty;
  }
  /** @type {import('node:sqlite').DatabaseSync | null} */
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => String(r.name)),
    );
    const needed = [
      'orchestration_v2_projection_provider_threads',
      'orchestration_v2_projection_runs',
      'orchestration_v2_projection_provider_turns',
      'orchestration_v2_projection_messages',
    ];
    if (!needed.every((t) => tables.has(t))) return empty;

    /** @type {Map<string, string>} providerThreadId -> nativeThreadId */
    const ptToNative = new Map();
    for (const row of db.prepare('SELECT provider_thread_id, driver, payload_json FROM orchestration_v2_projection_provider_threads').all()) {
      const driver = String(row.driver ?? '');
      if (driver !== 'claudeAgent' && !driver.toLowerCase().includes('claude')) continue;
      try {
        const p = JSON.parse(String(row.payload_json));
        const nat = p.nativeThreadId || p.nativeThreadRef?.nativeId;
        if (typeof nat === 'string' && nat) ptToNative.set(String(row.provider_thread_id), nat);
      } catch { /* skip malformed row */ }
    }

    /** @type {Map<string, T3SessionData>} */
    const sessions = new Map();
    /** @param {string} nat @returns {T3SessionData} */
    const sessionOf = (nat) => {
      let s = sessions.get(nat);
      if (!s) { s = { nativeThreadId: nat, runs: [], messages: [], commands: [] }; sessions.set(nat, s); }
      return s;
    };

    /** @type {Map<string, T3RunRecord>} */
    const runById = new Map();
    const summary = { ...empty.summary, claudeThreads: ptToNative.size };
    /** @type {number[]} */
    const durations = [];

    for (const row of db.prepare('SELECT payload_json FROM orchestration_v2_projection_runs').all()) {
      let r;
      try { r = JSON.parse(String(row.payload_json)); } catch { continue; }
      const nat = ptToNative.get(r.providerThreadId);
      if (!nat) continue;
      const requestedMs = Date.parse(r.requestedAt || '');
      const startedMs = r.startedAt ? Date.parse(r.startedAt) : NaN;
      const completedMs = r.completedAt ? Date.parse(r.completedAt) : NaN;
      const durationMs = !Number.isNaN(startedMs) && !Number.isNaN(completedMs) && completedMs >= startedMs ? completedMs - startedMs : null;
      const queueWaitMs = !Number.isNaN(requestedMs) && !Number.isNaN(startedMs) && startedMs >= requestedMs ? startedMs - requestedMs : null;
      if (durationMs !== null) durations.push(durationMs);

      const origin = r.delegatedTaskId ? 'delegated'
        : r.restartContinuationOfRunId ? 'restart_cont'
          : r.manualContinuationOfRunId ? 'manual_cont'
            : r.usageLimitContinuationOfRunId ? 'limit_cont'
              : 'direct';

      /** @type {T3RunRecord} */
      const rec = {
        id: String(r.id),
        threadId: String(r.threadId || ''),
        nativeThreadId: nat,
        status: String(r.status || ''),
        origin,
        requestedAt: String(r.requestedAt || ''),
        startedAt: r.startedAt ? String(r.startedAt) : null,
        completedAt: r.completedAt ? String(r.completedAt) : null,
        durationMs,
        queueWaitMs,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        otherOutputTokens: 0,
        checkpointFiles: [],
      };
      runById.set(rec.id, rec);
      sessionOf(nat).runs.push(rec);
      summary.claudeRuns++;
      if (rec.status === 'completed') summary.completed++;
      else if (rec.status === 'failed') summary.failed++;
      else if (rec.status === 'interrupted') summary.interrupted++;
      else if (rec.status === 'cancelled') summary.cancelled++;
      else if (rec.status === 'rolled_back') summary.rolledBack++;
    }

    // Map runAttemptId -> runId so provider_turns attach cleanly to runs
    /** @type {Map<string, string>} */
    const attemptToRun = new Map();
    if (tables.has('orchestration_v2_projection_run_attempts')) {
      for (const row of db.prepare('SELECT payload_json FROM orchestration_v2_projection_run_attempts').all()) {
        try {
          const a = JSON.parse(String(row.payload_json));
          if (a.id && a.runId && runById.has(a.runId)) attemptToRun.set(String(a.id), String(a.runId));
        } catch { /* skip */ }
      }
    }

    for (const row of db.prepare('SELECT payload_json FROM orchestration_v2_projection_provider_turns').all()) {
      let t;
      try { t = JSON.parse(String(row.payload_json)); } catch { continue; }
      if (!ptToNative.has(t.providerThreadId)) continue;
      const u = t.turnTokenUsage;
      if (!u || u.usageStatus === 'unavailable') continue;
      summary.turnsWithUsage++;
      const inTok = Number(u.inputTokens || 0);
      const cached = Number(u.cachedInputTokens || 0);
      const outTok = Number(u.outputTokens || 0);
      const otherOut = Number(u.otherUsage?.outputTokens || 0);
      summary.totalInputTokens += inTok;
      summary.totalCachedInputTokens += cached;
      summary.totalOutputTokens += outTok;
      summary.totalOtherOutputTokens += otherOut;
      const runId = attemptToRun.get(String(t.runAttemptId || ''));
      const run = runId ? runById.get(runId) : undefined;
      if (run) {
        run.inputTokens += inTok;
        run.cachedInputTokens += cached;
        run.outputTokens += outTok;
        run.otherOutputTokens += otherOut;
      }
    }

    for (const row of db.prepare('SELECT payload_json FROM orchestration_v2_projection_messages').all()) {
      let m;
      try { m = JSON.parse(String(row.payload_json)); } catch { continue; }
      if (m.role !== 'user') continue;
      const run = runById.get(String(m.runId || ''));
      if (!run) continue;
      const createdBy = String(m.createdBy || 'unknown');
      const creationSource = String(m.creationSource || 'unknown');
      const text = String(m.text || '');
      if (createdBy === 'user') summary.userMessages++;
      else if (createdBy === 'agent') summary.agentMessages++;
      sessionOf(run.nativeThreadId).messages.push({
        runId: run.id,
        createdAt: String(m.createdAt || ''),
        createdBy,
        creationSource,
        head: normHead(text),
        text,
      });
    }

    if (tables.has('orchestration_v2_projection_checkpoints')) {
      for (const row of db.prepare('SELECT payload_json FROM orchestration_v2_projection_checkpoints').all()) {
        let c;
        try { c = JSON.parse(String(row.payload_json)); } catch { continue; }
        const run = runById.get(String(c.runId || ''));
        if (!run || !Array.isArray(c.files) || !c.files.length) continue;
        summary.checkpointsWithFiles++;
        for (const f of c.files) {
          const p = typeof f === 'string' ? f : (f && typeof f.path === 'string' ? f.path : '');
          if (p && !run.checkpointFiles.includes(p)) run.checkpointFiles.push(p);
        }
      }
    }

    if (tables.has('orchestration_v2_projection_turn_items')) {
      for (const row of db.prepare('SELECT payload_json FROM orchestration_v2_projection_turn_items').all()) {
        let it;
        try { it = JSON.parse(String(row.payload_json)); } catch { continue; }
        if (it.type !== 'command_execution') continue;
        const run = runById.get(String(it.runId || ''));
        if (!run) continue;
        sessionOf(run.nativeThreadId).commands.push({
          runId: run.id,
          ordinal: Number(it.ordinal || 0),
          status: String(it.status || ''),
          input: String(it.input || ''),
          output: String(it.output || ''),
        });
      }
    }

    durations.sort((a, b) => a - b);
    summary.p50DurationSec = durations.length ? Math.round(durations[Math.floor(durations.length * 0.5)] / 1000) : 0;
    summary.p95DurationSec = durations.length ? Math.round(durations[Math.floor(durations.length * 0.95)] / 1000) : 0;

    return { available: true, dbPath, sessions, summary };
  } catch {
    return empty;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

/**
 * Match a transcript prompt + timestamp to its T3 Code message & run record.
 * @param {T3SessionData | undefined} session
 * @param {string} prompt
 * @param {string} timestamp
 * @returns {{ message: T3MessageRecord, run: T3RunRecord | undefined } | null}
 */
export function matchT3Turn(session, prompt, timestamp) {
  if (!session || !session.messages.length) return null;
  const h = normHead(prompt);
  const ts = Date.parse(timestamp || '');
  /** @type {T3MessageRecord | null} */
  let best = null;
  let bestDelta = Infinity;
  for (const m of session.messages) {
    const headMatch = h.length >= 12 && (m.head === h || h.includes(m.head.slice(0, 32)) || m.head.includes(h.slice(0, 32)));
    const mts = Date.parse(m.createdAt || '');
    const delta = !Number.isNaN(ts) && !Number.isNaN(mts) ? Math.abs(ts - mts) : Infinity;
    if (headMatch && delta < bestDelta) { best = m; bestDelta = delta; }
    else if (!best && delta <= 15000 && delta < bestDelta) { best = m; bestDelta = delta; }
  }
  if (!best) return null;
  const run = session.runs.find((r) => r.id === best.runId);
  return { message: best, run };
}

/** Standalone audit CLI: writes ~/.nsit-flywheel/t3code-audit.md */
async function runCli() {
  const args = process.argv.slice(2);
  /** @param {string} name @param {string} fallback */
  const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
  const dbPath = opt('t3-db', DEFAULT_DB);
  const outDir = opt('out', path.join(os.homedir(), '.nsit-flywheel'));
  const data = await loadT3CodeData(dbPath);
  if (!data.available) {
    console.error(`T3 Code database not readable at ${dbPath}`);
    process.exit(1);
  }

  /** @type {Map<string, { total: number, strong: number, weak: number, none: number }>} */
  const byOrigin = new Map();
  let cmdTotal = 0, cmdFailed = 0, cmdInterrupted = 0, cmdCancelled = 0, cmdFiltered = 0, cmdLessonPairs = 0;
  /** @type {Map<string, number>} */
  const failShapes = new Map();
  /** @type {Array<{ pair: string }>} */
  const lessonSamples = [];

  for (const s of data.sessions.values()) {
    for (const m of s.messages) {
      const key = `${m.createdBy}:${m.creationSource}`;
      const row = byOrigin.get(key) ?? { total: 0, strong: 0, weak: 0, none: 0 };
      row.total++;
      const sig = durableSignal(m.text.slice(0, 4000));
      row[sig ?? 'none']++;
      byOrigin.set(key, row);
    }

    /** @type {Map<string, T3CommandRecord[]>} */
    const byRun = new Map();
    for (const c of s.commands) {
      const list = byRun.get(c.runId) ?? [];
      list.push(c);
      byRun.set(c.runId, list);
    }
    for (const list of byRun.values()) {
      list.sort((a, b) => a.ordinal - b.ordinal);
      /** @type {{ seq: number, cmd: string, used: boolean }[]} */
      const recent = [];
      let seq = 0;
      for (const c of list) {
        cmdTotal++;
        seq++;
        if (c.status === 'interrupted') { cmdInterrupted++; continue; }
        if (c.status === 'cancelled') { cmdCancelled++; continue; }
        if (c.status === 'failed') {
          cmdFailed++;
          const part = commandParts(c.input).find((w) => w.length && !['cd', 'export', 'set', 'source'].includes(w[0]));
          const shape = (part ?? []).filter((w) => !w.startsWith('-')).slice(0, 2).join(' ') || '(empty)';
          failShapes.set(shape, (failShapes.get(shape) ?? 0) + 1);
          if (neverRan(c.output) || comparisonOnly(c.input, c.output) || exploratoryFailure(c.input, c.output)) {
            cmdFiltered++;
            continue;
          }
          recent.push({ seq, cmd: c.input, used: false });
        } else if (c.status === 'completed') {
          const hit = [...recent].reverse().find((x) => !x.used && seq - x.seq <= 20 && similarCommands(x.cmd, c.input));
          if (hit) {
            hit.used = true;
            const norm = (/** @type {string} */ x) => x.replace(/\s+/g, ' ').trim();
            if (norm(hit.cmd) !== norm(c.input)) {
              cmdLessonPairs++;
              if (lessonSamples.length < 30) {
                lessonSamples.push({ pair: `${clip(redact(hit.cmd, os.homedir()), 80)} -> ${clip(redact(c.input, os.homedir()), 80)}` });
              }
            }
          }
        }
      }
    }
  }

  const s = data.summary;
  const lines = [
    `# T3 Code Claude run audit`,
    '',
    `Generated ${new Date().toISOString().slice(0, 16)}Z from local T3 Code V2 store.`,
    '',
    '## Overview',
    '',
    `- Claude threads: ${s.claudeThreads}`,
    `- Claude runs: ${s.claudeRuns} (${s.completed} completed, ${s.failed} failed, ${s.interrupted} interrupted, ${s.cancelled} cancelled, ${s.rolledBack} rolled back)`,
    `- Turn durations: median ${s.p50DurationSec}s, p95 ${s.p95DurationSec}s`,
    `- Reconciled tokens (${s.turnsWithUsage} turns): input ${s.totalInputTokens.toLocaleString()} (cached ${s.totalCachedInputTokens.toLocaleString()}), output ${s.totalOutputTokens.toLocaleString()}, subagent/compaction otherOutput ${s.totalOtherOutputTokens.toLocaleString()}`,
    `- Checkpoints with file diffs: ${s.checkpointsWithFiles}`,
    '',
    '## Prompt signal breakdown by T3 Code origin (unwrapped DB text)',
    '',
    '| origin | total | strong | weak | quiet |',
    '|---|---|---|---|---|',
    ...[...byOrigin.entries()].sort().map(([k, v]) => `| ${k} | ${v.total} | ${v.strong} | ${v.weak} | ${v.none} |`),
    '',
    '## Command execution & lesson-pair audit',
    '',
    `- Total commands: ${cmdTotal} (${cmdFailed} failed, ${cmdInterrupted} interrupted, ${cmdCancelled} cancelled)`,
    `- Non-failure filtered by plugin: ${cmdFiltered}`,
    `- Distinct fail→work lesson pairs matched by \`similarCommands\`: ${cmdLessonPairs}`,
    '',
    'Top failed command shapes:',
    '',
    '| shape | failed |',
    '|---|---|',
    ...[...failShapes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `| \`${k.replace(/\|/g, '\\|')}\` | ${v} |`),
  ];
  if (lessonSamples.length) {
    lines.push('', 'Sample matched pairs (redacted):', '', ...lessonSamples.map((x) => `- ${x.pair}`));
  }
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 't3code-audit.md');
  fs.writeFileSync(outPath, lines.join('\n') + '\n');
  console.log(`T3 Code audit: ${s.claudeRuns} Claude runs, ${cmdTotal} commands, ${cmdLessonPairs} lesson pairs -> ${outPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runCli();
}
