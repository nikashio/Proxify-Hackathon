#!/usr/bin/env node
// @ts-check
// Ground truth for the rule detector: build a labelling batch from real prompts, then score a
// plugin's UserPromptSubmit nudges against hand labels (precision, recall, F1). Not part of the
// plugin: nothing in solution/ imports this. No model, no network. Prompt text never goes in the
// repository: batches, label files and reports live in ~/.nsit-flywheel/truth/.
//
//   node evals/flywheel/truth.mjs extract                                  # -> ~/.nsit-flywheel/truth/batch.jsonl
//   node evals/flywheel/truth.mjs score --truth ~/.nsit-flywheel/truth/truth.jsonl [--plugin DIR] [--raw]
//   node evals/flywheel/truth.mjs score --truth FILE --compare /tmp/old/solution solution
//
// A truth line is {id, text, expected: "rule" | "not"} plus any other fields. `--raw` scores the
// original prompt (looked up by id in the transcripts) instead of the redacted, clipped text.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { listSessions, readLines, promptOf, pastedOnly, rng, shuffle, pluginEnv, adoptEnv, readSignal } from './lib.mjs';
import { redact } from '../../solution/src/secrets.mjs';
import { clip } from '../../solution/src/text.mjs';

/** @typedef {import('./lib.mjs').Line} Line */
/** @typedef {{ id: string, project: string, text: string, pool: 'rule-worded' | 'random' | 'human-label', humanLabel?: string, humanKind?: string, humanNote?: string }} BatchLine */
/** @typedef {{ id: string, text: string, expected: 'rule' | 'not' }} TruthLine */
/** @typedef {'strong' | 'weak' | 'none'} Signal */

const HERE = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
/** @param {string} name @returns {string | undefined} */
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const FLY = path.join(os.homedir(), '.nsit-flywheel');
const OUT = path.join(FLY, 'truth');
const ROOT = path.resolve(opt('root') ?? path.join(os.homedir(), '.claude', 'projects'));
const SEED = opt('seed') ?? 'nsit';
const RANDOM = Number(opt('random') ?? 200);
const MAX_TEXT = 600;

/**
 * Standing-rule wording, generous on purpose: this is the recall pool, so a rule the plugin
 * misses because of its phrasing should still land in the batch.
 */
const RULE_WORDED = /\b(?:always|never|from now on|from here on|going forward|in (?:the )?future|every ?time|each time|whenever|we (?:decided|agreed|always|never|don'?t)|i (?:decided|want you to always)|(?:don'?t|do not) ever|make sure(?: to)?|should(?:n'?t| not)?|the rule is|rule of thumb|by default|must(?:n'?t| not)?|no more|stop (?:doing|using|adding)|remember (?:that|to)|prefer|instead of)\b/i;

// ---- extract ---------------------------------------------------------------------------------

/**
 * Every unique typed prompt (not tool-sent, not only pasted text), keyed by its transcript uuid.
 * @param {(text: string) => boolean} [keep] read only these into memory
 * @returns {Promise<Map<string, { text: string, project: string, cwd: string }>>}
 */
async function typedPrompts(keep = () => true) {
  /** @type {Map<string, { text: string, project: string, cwd: string }>} */
  const out = new Map();
  for (const s of listSessions(ROOT)) {
    for await (const { o } of readLines(s.path, s.bytes)) {
      if (!o.uuid || out.has(o.uuid)) continue;
      const p = promptOf(o);
      if (!p || p.toolSent || pastedOnly(p.text) || !keep(p.text)) continue;
      out.set(o.uuid, { text: p.text, project: path.basename(o.cwd ?? s.cwd) || s.folder, cwd: o.cwd ?? s.cwd });
    }
  }
  return out;
}

/** @param {string} file @param {number} n @returns {Promise<Line | null>} line n (1-based) of a transcript */
async function lineAt(file, n) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return null; }
  for await (const { o, line } of readLines(file, size)) {
    if (line === n) return o;
    if (line > n) break;
  }
  return null;
}

/**
 * The human labels from collect.mjs, resolved to prompt lines through candidates.jsonl.
 * @returns {Promise<{ resolved: { id: string, label: string, kind: string, note: string, text: string, cwd: string }[], unresolved: string[] }>}
 */
async function humanLabels() {
  /** @type {{ id: string, label: string, note?: string }[]} */
  let labels = [];
  /** @type {Map<string, { kind: string, where: string }>} */
  const candidates = new Map();
  try { labels = fs.readFileSync(path.join(FLY, 'labels.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
  try {
    for (const l of fs.readFileSync(path.join(FLY, 'candidates.jsonl'), 'utf8').split('\n')) {
      if (!l) continue;
      const c = JSON.parse(l);
      candidates.set(c.id, { kind: c.kind, where: c.where });
    }
  } catch { /* none */ }
  const resolved = [];
  const unresolved = [];
  for (const l of labels) {
    const c = candidates.get(l.id);
    if (!c) { unresolved.push(`${l.id} (${l.label}): not in candidates.jsonl any more`); continue; }
    const m = /^(.*):(\d+)$/.exec(c.where);
    const o = m ? await lineAt(m[1], Number(m[2])) : null;
    const p = o ? promptOf(o) : null;
    if (!o || !p || !o.uuid) { unresolved.push(`${l.id} (${l.label}, ${c.kind}): ${o ? 'points at a tool call, not a prompt' : 'transcript line not found'}`); continue; }
    resolved.push({ id: o.uuid, label: l.label, kind: c.kind, note: l.note ?? '', text: p.text, cwd: o.cwd ?? '' });
  }
  return { resolved, unresolved };
}

/** @param {string} text @param {string} cwd @returns {string} */
const safe = (text, cwd) => clip(redact(text.slice(0, 4000), cwd && fs.existsSync(cwd) ? cwd : os.tmpdir()), MAX_TEXT);

async function extract() {
  const prompts = await typedPrompts();
  const { resolved, unresolved } = await humanLabels();
  /** @type {Map<string, BatchLine>} */
  const batch = new Map();
  for (const h of resolved) {
    batch.set(h.id, { id: h.id, project: path.basename(h.cwd), text: safe(h.text, h.cwd), pool: 'human-label', humanLabel: h.label, humanKind: h.kind, ...(h.note ? { humanNote: h.note } : {}) });
  }
  const ids = [...prompts.keys()].sort();
  let ruleWorded = 0;
  /** @type {string[]} */
  const others = [];
  for (const id of ids) {
    const p = /** @type {{ text: string, project: string, cwd: string }} */ (prompts.get(id));
    if (!RULE_WORDED.test(p.text)) { others.push(id); continue; }
    ruleWorded++;
    if (!batch.has(id)) batch.set(id, { id, project: p.project, text: safe(p.text, p.cwd), pool: 'rule-worded' });
  }
  const picked = shuffle(others, rng(SEED)).filter((id) => !batch.has(id)).slice(0, RANDOM);
  for (const id of picked) {
    const p = /** @type {{ text: string, project: string, cwd: string }} */ (prompts.get(id));
    batch.set(id, { id, project: p.project, text: safe(p.text, p.cwd), pool: 'random' });
  }
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, 'batch.jsonl');
  fs.writeFileSync(file, [...batch.values()].map((b) => JSON.stringify(b)).join('\n') + '\n');
  const pools = [...batch.values()].reduce((m, b) => m.set(b.pool, (m.get(b.pool) ?? 0) + 1), new Map());
  console.log(`${prompts.size} unique typed prompts; ${ruleWorded} have rule wording, ${others.length} do not`);
  console.log(`batch: ${batch.size} lines (rule-worded ${pools.get('rule-worded') ?? 0}, random ${pools.get('random') ?? 0}, human-label ${pools.get('human-label') ?? 0}) -> ${file}`);
  console.log(`human labels: ${resolved.length} resolved (${new Set(resolved.map((r) => r.id)).size} distinct prompts), ${unresolved.length} not resolved${unresolved.length ? ':' : ''}`);
  for (const u of unresolved) console.log(`  - ${u}`);
  console.log('To label: copy it to truth.jsonl and add "expected": "rule" or "not" to each line you judge.');
}

// ---- score -----------------------------------------------------------------------------------

/**
 * The UserPromptSubmit signal a plugin returns for each prompt, each in a fresh session of a
 * throwaway git project with no memory.
 * @param {string} pluginDir
 * @param {string[]} texts
 * @returns {Promise<Signal[]>}
 */
async function signals(pluginDir, texts) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-truth-'));
  try {
    const projectDir = path.join(work, 'p');
    const dataDir = path.join(work, 'd');
    fs.mkdirSync(projectDir);
    spawnSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q', projectDir], { env: process.env, stdio: 'ignore' });
    const { handlers } = /** @type {{ handlers: Record<string, (input: Record<string, unknown>, ctx: { projectDir: string, dataDir: string }) => Promise<Parameters<typeof readSignal>[1]>> }} */ (await import(pathToFileURL(path.join(pluginDir, 'src', 'events.mjs')).href));
    /** @type {Signal[]} */
    const out = [];
    for (let i = 0; i < texts.length; i++) {
      const r = await handlers.UserPromptSubmit({ hook_event_name: 'UserPromptSubmit', session_id: `truth-${i}`, cwd: projectDir, prompt: texts[i] }, { projectDir, dataDir });
      out.push(readSignal('UserPromptSubmit', r).nudge ?? 'none');
    }
    return out;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** @param {number} x @returns {string} */
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '-');

/**
 * @param {TruthLine[]} truth
 * @param {Signal[]} got
 * @param {(s: Signal) => boolean} positive
 */
function confusion(truth, got, positive) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  /** @type {{ fp: TruthLine[], fn: TruthLine[] }} */
  const errors = { fp: [], fn: [] };
  truth.forEach((t, i) => {
    const p = positive(got[i]);
    if (t.expected === 'rule' && p) tp++;
    else if (t.expected === 'rule') { fn++; errors.fn.push(t); }
    else if (p) { fp++; errors.fp.push(t); }
    else tn++;
  });
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  const f1 = (2 * precision * recall) / (precision + recall);
  return { tp, fp, fn, tn, precision, recall, f1, errors };
}

/** @param {TruthLine} t @returns {string} */
const example = (t) => clip(redact(t.text, os.tmpdir()).replace(/\s+/g, ' '), 200);

async function score() {
  const file = opt('truth');
  if (!file) { console.error('usage: truth.mjs score --truth FILE [--plugin DIR] [--compare DIR_A DIR_B] [--raw]'); return; }
  /** @type {TruthLine[]} */
  const all = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const truth = all.filter((t) => t.expected === 'rule' || t.expected === 'not');
  console.log(`${truth.length} labelled lines (${truth.filter((t) => t.expected === 'rule').length} rule, ${truth.filter((t) => t.expected === 'not').length} not), ${all.length - truth.length} without a label skipped`);
  let texts = truth.map((t) => t.text);
  if (args.includes('--raw')) {
    const want = new Set(truth.map((t) => t.id));
    const raw = await typedPrompts();
    let found = 0;
    texts = truth.map((t) => { const r = want.has(t.id) ? raw.get(t.id) : undefined; if (r) found++; return r ? r.text : t.text; });
    console.log(`--raw: ${found} of ${truth.length} found in the transcripts by id (the rest use the text in the file)`);
  }
  const ci = args.indexOf('--compare');
  const dirs = ci >= 0 ? args.slice(ci + 1, ci + 3).map((d) => path.resolve(d)) : [path.resolve(opt('plugin') ?? path.join(HERE, '../../solution'))];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-truth-home-'));
  adoptEnv(pluginEnv(home, dirs[0]));
  /** @type {{ dir: string, got: Signal[] }[]} */
  const runs = [];
  for (const dir of dirs) runs.push({ dir, got: await signals(dir, texts) });
  fs.rmSync(home, { recursive: true, force: true });

  const kinds = /** @type {const} */ ([['any nudge', (/** @type {Signal} */ s) => s !== 'none'], ['strong only', (/** @type {Signal} */ s) => s === 'strong']]);
  const header = `${'metric'.padEnd(24)}${runs.map((r) => path.basename(path.dirname(r.dir)) + '/' + path.basename(r.dir)).map((x) => x.slice(-28).padStart(30)).join('')}`;
  for (const [name, positive] of kinds) {
    const cs = runs.map((r) => confusion(truth, r.got, positive));
    console.log(`\n${name}\n${header}`);
    for (const [k, fmt] of /** @type {[keyof ReturnType<typeof confusion>, (x: number) => string][]} */ ([['precision', f3], ['recall', f3], ['f1', f3], ['tp', String], ['fp', String], ['fn', String], ['tn', String]])) {
      console.log(`${String(k).padEnd(24)}${cs.map((c) => fmt(/** @type {number} */ (c[k])).padStart(30)).join('')}`);
    }
    if (runs.length === 1) {
      for (const [kind, list] of /** @type {[string, TruthLine[]][]} */ ([[`false positives (${name}, expected not)`, cs[0].errors.fp], [`false negatives (${name}, expected rule)`, cs[0].errors.fn]])) {
        if (!list.length) continue;
        console.log(`\n  ${kind}, ${Math.min(10, list.length)} of ${list.length}:`);
        for (const t of list.slice(0, 10)) console.log(`  - [${t.id.slice(0, 8)}] ${example(t)}`);
      }
    }
  }
  if (runs.length === 2) {
    const flips = truth.map((t, i) => ({ t, a: runs[0].got[i], b: runs[1].got[i] })).filter((x) => x.a !== x.b);
    const better = flips.filter((x) => (x.t.expected === 'rule') === (x.b !== 'none') && (x.t.expected === 'rule') !== (x.a !== 'none')).length;
    const worse = flips.filter((x) => (x.t.expected === 'rule') === (x.a !== 'none') && (x.t.expected === 'rule') !== (x.b !== 'none')).length;
    console.log(`\n${flips.length} prompts changed signal: ${better} now right on "any nudge", ${worse} now wrong, the rest moved between strong and weak`);
    for (const x of flips.slice(0, 10)) console.log(`  - [${x.t.id.slice(0, 8)}] expected ${x.t.expected}: ${x.a} -> ${x.b}  ${example(x.t)}`);
  }
}

const cmd = args[0];
if (cmd === 'extract') await extract();
else if (cmd === 'score') await score();
else console.error('usage: truth.mjs extract | score --truth FILE [--plugin DIR] [--compare DIR_A DIR_B] [--raw]');
process.exitCode = 0; // a measurement, not a gate
