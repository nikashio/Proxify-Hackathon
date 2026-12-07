#!/usr/bin/env node
// @ts-check
// Flywheel collector: reads the Claude Code transcripts of real sessions, finds
// everything the plugin did (nudges, recalls, holds, lesson checks, blocks, saves)
// and everything it may have missed, and writes a report plus a list of candidates
// to judge. Read-only on transcripts; writes only to the output folder, which is
// outside every repository because clips of real prompts land there (redacted).
//
//   node evals/flywheel/collect.mjs                 collect since the plugin was installed
//   node evals/flywheel/collect.mjs --since 2d      or since a duration / ISO time
//   node evals/flywheel/collect.mjs label ID bug "note"     verdict: bug (plugin got it wrong) | fine
//
// Not part of the plugin: nothing in solution/ imports this.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { redact } from '../../solution/src/secrets.mjs';
import { durableSignal, extractUserPrompt, machineSent, userWords, neverRan, similarCommands, commandParts, tokenSet, jaccard, clip } from '../../solution/src/text.mjs';
import { runsNsitRemember } from '../../solution/src/match.mjs';
import { loadT3CodeData, matchT3Turn } from './t3code.mjs';

/**
 * @typedef {'user-flag' | 'repeat' | 'silent-rule' | 'correction' | 'nudge-ignored' | 'hold-wasted'
 *   | 'lesson-ignored' | 'refused' | 'blocked' | 'lesson-unasked' | 'fail-repeat' | 'hook-error'
 *   | 't3-interrupted' | 't3-agent-leak'} Kind
 */

/**
 * @typedef {object} Candidate
 * @property {string} id        stable across runs: labels are keyed by it
 * @property {Kind} kind
 * @property {string} t         ISO time of the turn
 * @property {string} project   folder name of the session's cwd
 * @property {string} session   first 8 characters of the session id
 * @property {string} where     transcript file and line, for reading the context
 * @property {string} clip      redacted, short
 * @property {string} [evidence]
 * @property {string} [label]   bug | fine
 * @property {string} [note]
 */

/**
 * @typedef {object} Turn
 * @property {string} t
 * @property {number} line
 * @property {string} prompt
 * @property {'strong' | 'weak' | null} nudge
 * @property {boolean} held
 * @property {boolean} heldSaved   a remember ran after the hold
 * @property {number} recalled     memory lines injected
 * @property {number} lessonAsked
 * @property {string} lessonText
 * @property {number} warned
 * @property {number} steered
 * @property {string[]} failedIds  failed commands of this turn
 * @property {number} attempts     nsit remember calls
 * @property {number} saved
 */

/**
 * @typedef {object} Day
 * @property {Set<string>} sessions
 * @property {number} turns
 * @property {number} nudges
 * @property {number} nudgeSaved
 * @property {number} holds
 * @property {number} holdSaved
 * @property {number} recalled
 * @property {number} lessonAsked
 * @property {number} warned
 * @property {number} blocked
 * @property {number} steered
 * @property {number} saved
 * @property {number} refused
 * @property {number} unprompted   saves in a turn with no nudge, hold or lesson check
 * @property {number} chars        characters the hooks put into Claude's context
 * @property {number[]} ms         hook durations of hooks that finished
 * @property {number} timeouts      hooks Claude Code cancelled at their timeout (not in ms: a frozen machine is not hook speed)
 * @property {number} errors
 */

/**
 * The parts of a transcript line this script reads.
 * @typedef {{ type?: string, text?: string, name?: string, id?: string, input?: { command?: string }, tool_use_id?: string, is_error?: boolean, content?: unknown }} Block
 * @typedef {{ type?: string, command?: string, durationMs?: number, stderr?: string, hookName?: string, hookEvent?: string, content?: unknown, blockingError?: unknown }} HookAttachment
 * @typedef {{ type?: string, isSidechain?: boolean, isMeta?: boolean, isCompactSummary?: boolean, cwd?: string, sessionId?: string, timestamp?: string, attachment?: HookAttachment, message?: { content?: string | Block[] } }} Line
 */

const HOME = os.homedir();
const args = process.argv.slice(2);
/** @param {string} name @param {string} fallback @returns {string} */
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = opt('out', path.join(HOME, '.nsit-flywheel'));
const ROOT = opt('projects', path.join(HOME, '.claude', 'projects'));
const LABELS = path.join(OUT, 'labels.jsonl');
const VERDICTS = ['bug', 'fine'];

if (args[0] === 'label') {
  const [, id, verdict, ...note] = args.filter((x, i) => !x.startsWith('--') && !(args[i - 1] ?? '').startsWith('--'));
  if (!id || !VERDICTS.includes(verdict)) {
    console.error('usage: collect.mjs label ID bug|fine [note]');
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.appendFileSync(LABELS, JSON.stringify({ id, label: verdict, note: note.join(' '), t: new Date().toISOString() }) + '\n');
  console.log(`${id} -> ${verdict}`);
  process.exit(0);
}

/** @returns {number} ms since epoch */
function sinceTime() {
  const raw = opt('since', '');
  const rel = /^(\d+)([dh])$/.exec(raw);
  if (rel) return Date.now() - Number(rel[1]) * (rel[2] === 'd' ? 86400000 : 3600000);
  if (raw && !Number.isNaN(Date.parse(raw))) return Date.parse(raw);
  try {
    const j = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
    const key = Object.keys(j.plugins ?? {}).find((k) => k.startsWith('never-say-it-twice@'));
    const at = key ? Date.parse(j.plugins[key][0].installedAt) : NaN;
    if (!Number.isNaN(at)) return at;
  } catch { /* fall through */ }
  return Date.now() - 86400000;
}
const SINCE = sinceTime();
const ALL = args.includes('--all');
const NO_T3 = args.includes('--no-t3');
const T3_DB = opt('t3-db', '');
const T3 = NO_T3 ? { available: false, dbPath: '', sessions: new Map(), summary: null } : await loadT3CodeData(T3_DB || undefined);
const t3Stats = {
  matchedSessions: 0,
  matchedTurns: 0,
  agentTurns: 0,
  agentLeaks: 0,
  interruptedRuns: 0,
  wastedHoldOutputTokens: 0,
  wastedHoldDurationMs: 0,
  wastedHoldCount: 0,
  checkpointFilesTotal: 0,
};

/** Broader than the plugin's own detector on purpose: this is how its misses are found. */
const RULEISH = /\b(?:always|never|from now on|going forward|every ?time|each time|whenever|do not|don'?t (?:ever|do|use|touch|add|make|put|run|write|create|change|commit|push|ask)|stop (?:doing|using|adding|asking)|make sure|remember (?:that|to)|as i (?:said|told|mentioned)|i (?:already |just )?(?:told|said)|we (?:always|never|use|don'?t|agreed|decided)|must(?: not|n'?t)?|no more|by default|the rule|convention|prefer)\b/i;
const CORRECTION = /^(?:no[,. !]|nope|wrong|that'?s (?:not|wrong)|not what i|i (?:said|told)|why (?:did|are|would|do) you|you (?:didn'?t|did not|forgot|missed|ignored|keep|still)|again[,. ]|stop\b|don'?t\b|undo|revert)/i;
const USER_FLAG = /\b(?:memory|plugin) (?:miss(?:ed)?|wrong|good|worked)\b/i;
const TEMP_CWD = /^(?:\/private)?\/(?:tmp|var\/folders)\//;

/** @param {string} dir @returns {string[]} */
function transcripts(dir) {
  /** @type {string[]} */
  const out = [];
  /** @type {fs.Dirent[]} */
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'subagents') out.push(...transcripts(p));
    } else if (e.name.endsWith('.jsonl')) {
      try { if (fs.statSync(p).mtimeMs >= SINCE) out.push(p); } catch { /* gone */ }
    }
  }
  return out;
}

/** @param {unknown} content @returns {string} text of a message or tool result */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/** @param {string} text @param {string} cwd @returns {string} */
function safe(text, cwd) {
  try { return clip(redact(text.slice(0, 2000), cwd), 240); } catch { return ''; }
}

/** @param {string[]} parts @returns {string} */
const idOf = (...parts) => createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 8);

/** @type {Candidate[]} */
const candidates = [];
/** @type {Map<string, Day>} */
const days = new Map();
/** rule-like sentences across sessions, for repeat detection */
/** @type {{ set: Set<string>, text: string, session: string, project: string, t: string, where: string, cwd: string, opener: string }[]} */
const sentences = [];
/** @type {Map<string, { sessions: Set<string>, t: string, where: string, project: string }>} */
const failures = new Map();
/**
 * One failed Bash command. Kept in failures.jsonl across runs, so the list outlives the transcripts.
 * @typedef {object} Failed
 * @property {string} id
 * @property {string} t
 * @property {string} project
 * @property {string} session
 * @property {boolean} plugin     the plugin was running in that session
 * @property {string} command    redacted, short
 * @property {string} error      redacted, short
 * @property {boolean} lesson    a lesson check followed in the same turn
 * @property {string} where
 */
/** @type {Map<string, Failed>} */
const failed = new Map();
/** sessions that open with the same text are scheduled or scripted, not the user repeating a rule */
/** @type {Map<string, Set<string>>} */
const promptSessions = new Map();

/** @param {string} t @returns {Day} */
function day(t) {
  const k = t.slice(0, 10);
  let d = days.get(k);
  if (!d) {
    d = { sessions: new Set(), turns: 0, nudges: 0, nudgeSaved: 0, holds: 0, holdSaved: 0, recalled: 0, lessonAsked: 0, warned: 0, blocked: 0, steered: 0, saved: 0, refused: 0, unprompted: 0, chars: 0, ms: [], timeouts: 0, errors: 0 };
    days.set(k, d);
  }
  return d;
}

/** @param {string} file */
function readSession(file) {
  /** @type {string[]} */
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { return; }
  let cwd = '';
  let session = '';
  let project = '';
  /** @type {Turn | null} */
  let turn = null;
  /** @type {Map<string, string>} tool_use id -> Bash command */
  const bash = new Map();
  /** @type {{ seq: number, command: string, used: boolean }[]} */
  let recentFails = [];
  let seq = 0;
  // only sessions where the plugin's SessionStart hook ran are scored
  let active = false;
  const t3SeenRuns = new Set();

  /** @param {Kind} kind @param {string} text @param {string} [evidence] @param {number} [line] */
  const add = (kind, text, evidence, line) => {
    if (!turn || !active) return;
    const where = `${file}:${line ?? turn.line}`;
    candidates.push({ id: idOf(kind, session, turn.t, evidence ?? ''), kind, t: turn.t, project, session: session.slice(0, 8), where, clip: safe(text, cwd), ...(evidence ? { evidence: safe(evidence, cwd) } : {}) });
  };

  const closeTurn = () => {
    if (!turn) return;
    if (turn.lessonAsked) for (const fid of turn.failedIds) { const f = failed.get(fid); if (f) f.lesson = true; }
    if (!active) { turn = null; return; }
    const d = day(turn.t);
    d.sessions.add(session);
    d.turns++;
    if (turn.nudge) { d.nudges++; if (turn.saved) d.nudgeSaved++; }
    if (turn.held) { d.holds++; if (turn.heldSaved) d.holdSaved++; }
    if (turn.saved && !turn.nudge && !turn.held && !turn.lessonAsked) d.unprompted += turn.saved;
    const p = extractUserPrompt(turn.prompt);
    const t3Session = T3.available ? T3.sessions.get(session) : undefined;
    const t3Hit = matchT3Turn(t3Session, p || turn.prompt, turn.t);
    const t3Origin = t3Hit ? `${t3Hit.message.createdBy}:${t3Hit.message.creationSource}` : '';
    const t3Run = t3Hit?.run;
    if (t3Hit) {
      t3Stats.matchedTurns++;
      if (t3Hit.message.createdBy === 'agent') {
        t3Stats.agentTurns++;
        if (turn.nudge || turn.held) {
          t3Stats.agentLeaks++;
          add('t3-agent-leak', turn.prompt, `T3 origin ${t3Origin} triggered ${turn.held ? 'Stop hold' : `${turn.nudge} nudge`}`);
        }
      }
      if (t3Run && !t3SeenRuns.has(t3Run.id)) {
        t3SeenRuns.add(t3Run.id);
        t3Stats.checkpointFilesTotal += t3Run.checkpointFiles.length;
        if (t3Run.status === 'interrupted' || t3Run.status === 'rolled_back') {
          t3Stats.interruptedRuns++;
          add('t3-interrupted', p || turn.prompt, `T3 run ${t3Run.status}${t3Run.durationMs ? ` after ${Math.round(t3Run.durationMs / 1000)}s` : ''}${t3Run.checkpointFiles.length ? `, ${t3Run.checkpointFiles.length} files` : ''}`);
        }
      }
      if (turn.held && !turn.heldSaved && t3Run) {
        t3Stats.wastedHoldCount++;
        t3Stats.wastedHoldOutputTokens += t3Run.outputTokens;
        t3Stats.wastedHoldDurationMs += t3Run.durationMs ?? 0;
      }
    }
    const t3Note = t3Origin ? ` [t3:${t3Origin}${t3Run?.outputTokens ? `, ${t3Run.outputTokens} out tok` : ''}]` : '';
    // the user's own words: a tool's or agent's message, or pasted text, states no rule of theirs
    const own = machineSent(turn.prompt) || t3Hit?.message.createdBy === 'agent' ? '' : userWords(turn.prompt);
    if (USER_FLAG.test(p)) add('user-flag', p);
    if (turn.nudge && !turn.attempts) add('nudge-ignored', p || turn.prompt, `${turn.nudge} nudge, no nsit remember${t3Note}`);
    if (turn.held && !turn.heldSaved) add('hold-wasted', p || turn.prompt, `Stop held the turn, nothing was recorded after it${t3Note}`);
    if (turn.lessonAsked && !turn.attempts) add('lesson-ignored', turn.lessonText, `lesson check asked, nothing recorded${t3Note}`);
    if (!turn.nudge && !turn.attempts && RULEISH.test(own)) {
      const hit = own.split(/(?<=[.!?])\s+|\n+/).find((s) => RULEISH.test(s)) ?? own;
      add('silent-rule', hit, `plugin detector says: ${durableSignal(p.slice(0, 4000)) ?? 'nothing'}${t3Note}`);
    }
    if (own && CORRECTION.test(own.trim())) add('correction', own, `${turn.recalled ? 'a memory was recalled this turn' : 'no memory in play'}${t3Note}`);
    for (const s of own.split(/(?<=[.!?])\s+|\n+/)) {
      if (!RULEISH.test(s)) continue;
      const set = tokenSet(s);
      if (set.size >= 5) sentences.push({ set, text: s, session, project, t: turn.t, where: `${file}:${turn.line}`, cwd, opener: idOf(p.slice(0, 200)) });
    }
    turn = null;
  };

  lines.forEach((raw, i) => {
    if (!raw) return;
    /** @type {Line} */
    let o;
    try { o = JSON.parse(raw); } catch { return; }
    if (!o || typeof o !== 'object' || o.isSidechain) return;
    if (typeof o.cwd === 'string' && !cwd) { cwd = o.cwd; project = path.basename(cwd); }
    if (typeof o.sessionId === 'string' && !session) session = o.sessionId;
    const t = typeof o.timestamp === 'string' ? o.timestamp : '';
    if (!active && o.attachment?.hookEvent === 'SessionStart' && raw.includes('nsit remember')) active = true;
    if (t && Date.parse(t) < SINCE) return;

    // hook output
    const a = o.attachment;
    if (a && typeof a === 'object' && typeof a.type === 'string' && a.type.startsWith('hook_')) {
      const ours = typeof a.command === 'string' && a.command.includes('hooks/hook.mjs');
      if (ours && t && (a.timedOut || a.type === 'hook_cancelled')) day(t).timeouts++;
      else if (ours && typeof a.durationMs === 'number' && t) day(t).ms.push(a.durationMs);
      if (typeof a.stderr === 'string' && a.stderr.includes('never-say-it-twice hook error') && turn) {
        day(turn.t).errors++;
        add('hook-error', a.stderr, a.hookName, i + 1);
      }
      if (!turn) return;
      const d = day(turn.t);
      if (a.type === 'hook_additional_context') {
        const text = textOf(a.content) || (Array.isArray(a.content) ? a.content.join('\n') : '');
        const mine = /nsit remember|^Project memor|Lesson check:|Guard warning|failed 3 times the same way/m.test(text);
        if (!mine) return;
        d.chars += text.length;
        if (a.hookEvent === 'UserPromptSubmit' && text.includes('nsit remember')) turn.nudge = /CLAUDE\.md/.test(text) ? 'strong' : 'weak';
        const mem = /^Project memor[^\n]*\n((?:- .*\n?)+)/m.exec(text);
        if (mem) { const n = mem[1].split('\n').filter((l) => l.startsWith('- ')).length; turn.recalled += n; d.recalled += n; }
        if (text.includes('Lesson check:')) { turn.lessonAsked++; d.lessonAsked++; turn.lessonText = text; }
        if (text.includes('Guard warning')) { turn.warned++; d.warned++; }
        if (text.includes('failed 3 times the same way')) { turn.steered++; d.steered++; }
      } else if (a.type === 'hook_blocking_error' && a.hookEvent === 'Stop') {
        const text = JSON.stringify(a.blockingError ?? '');
        if (/nsit remember|contradict a memory/.test(text)) { turn.held = true; d.chars += text.length; }
      }
      return;
    }

    const content = o.message?.content;
    if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === 'tool_use' && b.name === 'Bash' && typeof b.input?.command === 'string') bash.set(b.id ?? '', b.input.command);
      }
      return;
    }
    if (o.type !== 'user') return;
    const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
    if (results.length) {
      for (const r of results) {
        const out = textOf(r.content);
        const command = bash.get(r.tool_use_id ?? '');
        if (turn && r.is_error && /Why: [^\n]*\[[\w-]+\]\s*$|This would keep a secret/.test(out)) {
          day(turn.t).blocked++;
          add('blocked', command ?? out, out, i + 1);
          continue;
        }
        if (!command || !turn) continue;
        seq++;
        if (runsNsitRemember(command)) {
          turn.attempts++;
          if (r.is_error) { day(turn.t).refused++; add('refused', command, out, i + 1); }
          else { turn.saved++; day(turn.t).saved++; if (turn.held) turn.heldSaved = true; }
          continue;
        }
        const cmd = safe(command, cwd);
        recentFails = recentFails.filter((f) => seq - f.seq <= 20);
        if (r.is_error) {
          if (neverRan(out)) continue;
          recentFails.push({ seq, command: cmd, used: false });
          const fid = idOf('failed', session, r.tool_use_id ?? String(i));
          failed.set(fid, { id: fid, t: t || turn.t, project, session: session.slice(0, 8), plugin: active, command: cmd, error: safe(out, cwd).slice(0, 160), lesson: false, where: `${file}:${i + 1}` });
          turn.failedIds.push(fid);
          const key = cmd.replace(/\s+/g, ' ');
          const f = failures.get(key) ?? { sessions: new Set(), t: turn.t, where: `${file}:${i + 1}`, project };
          f.sessions.add(session);
          failures.set(key, f);
        } else {
          const f = [...recentFails].reverse().find((x) => !x.used && similarCommands(x.command, cmd));
          if (f) {
            f.used = true;
            if (f.command !== cmd && !turn.lessonAsked) add('lesson-unasked', `${f.command} failed, then ${cmd} worked`, 'no lesson check followed', i + 1);
          }
        }
      }
      return;
    }
    if (o.isMeta || o.isCompactSummary) return;
    const prompt = textOf(content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (!prompt || /^(?:<command-|<local-command|<task-notification|<side-sessions-event|\[Request interrupted|Caveat:)/.test(prompt)) return;
    closeTurn();
    const opener = idOf(prompt.slice(0, 200));
    promptSessions.set(opener, (promptSessions.get(opener) ?? new Set()).add(session));
    turn = { t: t || new Date().toISOString(), line: i + 1, prompt, lessonText: '', failedIds: [], nudge: null, held: false, heldSaved: false, recalled: 0, lessonAsked: 0, warned: 0, steered: 0, attempts: 0, saved: 0 };
  });
  closeTurn();
  if (active && T3.available && T3.sessions.has(session)) t3Stats.matchedSessions++;
}

let sessionCount = 0;
for (const file of transcripts(ROOT)) {
  // the cwd and entrypoint are on the first lines; skip throwaway and headless sessions
  if (!ALL) {
    let head = '';
    try { const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(65536); head = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8'); fs.closeSync(fd); } catch { continue; }
    const cwd = /"cwd":"([^"]+)"/.exec(head)?.[1] ?? '';
    if (TEMP_CWD.test(cwd) || /"entrypoint":"sdk-cli"/.test(head)) continue;
  }
  sessionCount++;
  readSession(file);
}

// said twice: the same rule-like sentence in two different sessions
const seenRepeat = new Set();
for (let i = 0; i < sentences.length; i++) {
  for (let j = 0; j < i; j++) {
    const a = sentences[j];
    const b = sentences[i];
    if (a.session === b.session || jaccard(a.set, b.set) < 0.6) continue;
    if ((promptSessions.get(a.opener)?.size ?? 0) > 1 || (promptSessions.get(b.opener)?.size ?? 0) > 1) continue;
    const id = idOf('repeat', b.session, b.t, b.text);
    if (seenRepeat.has(id)) break;
    seenRepeat.add(id);
    candidates.push({ id, kind: 'repeat', t: b.t, project: b.project, session: b.session.slice(0, 8), where: b.where, clip: safe(b.text, b.cwd), evidence: `said before in ${a.project} (${a.where}): ${safe(a.text, a.cwd)}` });
    break;
  }
}
for (const [cmd, f] of failures) {
  if (f.sessions.size < 2) continue;
  candidates.push({ id: idOf('fail-repeat', cmd), kind: 'fail-repeat', t: f.t, project: f.project, session: [...f.sessions][0].slice(0, 8), where: f.where, clip: cmd, evidence: `failed in ${f.sessions.size} sessions` });
}

// merge labels
/** @type {Map<string, { label: string, note: string }>} */
const labels = new Map();
try {
  for (const l of fs.readFileSync(LABELS, 'utf8').split('\n')) {
    if (!l) continue;
    const v = JSON.parse(l);
    if (typeof v.id === 'string' && VERDICTS.includes(v.label)) labels.set(v.id, { label: v.label, note: typeof v.note === 'string' ? v.note : '' });
  }
} catch { /* none yet */ }
for (const c of candidates) {
  const l = labels.get(c.id);
  if (l) { c.label = l.label; if (l.note) c.note = l.note; }
}

/** Review order: what the user flagged first, then what costs the most. */
/** @type {Kind[]} */
const ORDER = ['user-flag', 'hook-error', 'repeat', 'blocked', 'refused', 'hold-wasted', 't3-agent-leak', 't3-interrupted', 'correction', 'silent-rule', 'nudge-ignored', 'lesson-ignored', 'lesson-unasked', 'fail-repeat'];
candidates.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || x.t.localeCompare(y.t));

/** @param {number} n @param {number} of @returns {string} */
const pct = (n, of) => (of ? `${Math.round((100 * n) / of)}%` : '-');
/** @param {number[]} xs @param {number} q @returns {number} */
const quantile = (xs, q) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))] : 0);

const out = [`# never-say-it-twice: real use since ${new Date(SINCE).toISOString().slice(0, 16)}Z`, '', `${sessionCount} sessions read. Generated ${new Date().toISOString().slice(0, 16)}Z.`, ''];
out.push('## Per day', '', '| day | sessions | turns | nudges | saved after nudge | holds | saved after hold | recalls | lesson asks | warned | blocked | saved | unprompted saves | refused | tokens in | hook p95 ms | hook timeouts | errors |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const [k, d] of [...days].sort()) {
  out.push(`| ${k} | ${d.sessions.size} | ${d.turns} | ${d.nudges} | ${pct(d.nudgeSaved, d.nudges)} | ${d.holds} | ${pct(d.holdSaved, d.holds)} | ${d.recalled} | ${d.lessonAsked} | ${d.warned} | ${d.blocked} | ${d.saved} | ${d.unprompted} | ${d.refused} | ${Math.round(d.chars / 4)} | ${quantile(d.ms, 0.95)} | ${d.timeouts} | ${d.errors} |`);
}
if (T3.available && t3Stats.matchedSessions > 0) {
  const avgHoldSec = t3Stats.wastedHoldCount ? Math.round(t3Stats.wastedHoldDurationMs / t3Stats.wastedHoldCount / 1000) : 0;
  out.push(
    '',
    '## T3 Code enrichment',
    '',
    `- Matched active sessions in T3 Code V2 DB: ${t3Stats.matchedSessions} (${t3Stats.matchedTurns} turns matched, ${t3Stats.agentTurns} agent-sent)`,
    `- Agent-sent prompt leaks (nudged or held): ${t3Stats.agentLeaks}`,
    `- Interrupted / rolled-back runs flagged for review: ${t3Stats.interruptedRuns}`,
    `- Wasted Stop holds with T3 usage: ${t3Stats.wastedHoldCount} (${t3Stats.wastedHoldOutputTokens.toLocaleString()} output tokens, avg ${avgHoldSec}s/turn)`,
    `- Checkpoint-tracked files across matched runs: ${t3Stats.checkpointFilesTotal}`,
  );
}
out.push('', '## Candidates', '', '| kind | found | to judge | bug | fine |', '|---|---|---|---|---|');
for (const kind of ORDER) {
  const list = candidates.filter((c) => c.kind === kind);
  if (!list.length) continue;
  const n = (/** @type {string} */ v) => list.filter((c) => c.label === v).length;
  out.push(`| ${kind} | ${list.length} | ${list.filter((c) => !c.label).length} | ${n('bug')} | ${n('fine')} |`);
}
out.push('', '## To judge', '');
for (const c of candidates.filter((x) => !x.label).slice(0, 60)) {
  out.push(`- \`${c.id}\` **${c.kind}** ${c.t.slice(0, 16)}Z ${c.project}: ${c.clip}${c.evidence ? `\n  - ${c.evidence}` : ''}\n  - ${c.where}`);
}
const misses = candidates.filter((c) => c.label === 'bug');
if (misses.length) {
  out.push('', '## Confirmed bugs (each needs an eval case and a fix)', '');
  for (const c of misses) out.push(`- \`${c.id}\` **${c.kind}** ${c.project}: ${c.clip}${c.note ? ` (${c.note})` : ''}`);
}

fs.mkdirSync(OUT, { recursive: true });
const FAILED = path.join(OUT, 'failures.jsonl');
try {
  for (const l of fs.readFileSync(FAILED, 'utf8').split('\n')) {
    if (!l) continue;
    /** @type {Failed} */
    const f = JSON.parse(l);
    if (typeof f.id === 'string' && !failed.has(f.id)) failed.set(f.id, f);
  }
} catch { /* first run */ }
const allFailed = [...failed.values()].sort((x, y) => x.t.localeCompare(y.t));
fs.writeFileSync(FAILED, allFailed.map((f) => JSON.stringify(f)).join('\n') + (allFailed.length ? '\n' : ''));

/** @param {string} command @returns {string} the program and its first argument: `yarn test`, `git push` */
const shape = (command) => {
  const part = commandParts(command).find((w) => w.length && !['cd', 'export', 'set', 'source'].includes(w[0]));
  const words = (part ?? []).filter((w) => !w.startsWith('-'));
  return words.slice(0, 2).join(' ') || '(empty)';
};
/** @param {(f: Failed) => string} keyOf @returns {[string, Failed[]][]} */
const groups = (keyOf) => {
  /** @type {Map<string, Failed[]>} */
  const m = new Map();
  for (const f of allFailed) m.set(keyOf(f), [...(m.get(keyOf(f)) ?? []), f]);
  return [...m].sort((x, y) => y[1].length - x[1].length);
};
out.push('', `## Failed commands (${allFailed.length} kept in failures.jsonl)`, '', '| day | failed | with the plugin running | followed by a lesson check |', '|---|---|---|---|');
for (const [k, list] of groups((f) => f.t.slice(0, 10)).sort()) {
  out.push(`| ${k} | ${list.length} | ${list.filter((f) => f.plugin).length} | ${list.filter((f) => f.lesson).length} |`);
}
out.push('', 'Most often, by program and first argument:', '', '| command | failed | sessions | projects | last error |', '|---|---|---|---|---|');
for (const [k, list] of groups((f) => shape(f.command)).slice(0, 15)) {
  out.push(`| \`${k.replace(/\|/g, '\\|')}\` | ${list.length} | ${new Set(list.map((f) => f.session)).size} | ${new Set(list.map((f) => f.project)).size} | ${clip(list[list.length - 1].error, 80).replace(/\|/g, '\\|')} |`);
}
const again = groups((f) => f.command).filter(([, list]) => new Set(list.map((f) => f.session)).size > 1);
if (again.length) {
  out.push('', 'The exact same command failing in more than one session:', '');
  for (const [k, list] of again.slice(0, 15)) out.push(`- \`${clip(k, 160)}\` (${list.length} times, ${new Set(list.map((f) => f.session)).size} sessions): ${clip(list[list.length - 1].error, 100)}`);
}

fs.writeFileSync(path.join(OUT, 'candidates.jsonl'), candidates.map((c) => JSON.stringify(c)).join('\n') + (candidates.length ? '\n' : ''));
fs.writeFileSync(path.join(OUT, 'report.md'), out.join('\n') + '\n');
const open = candidates.filter((c) => !c.label).length;
console.log(`${allFailed.length} failed commands kept`);
console.log(`${sessionCount} sessions, ${candidates.length} candidates (${open} to judge, ${misses.length} confirmed bugs)`);
console.log(path.join(OUT, 'report.md'));
