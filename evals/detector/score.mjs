#!/usr/bin/env node
// @ts-check
// Detector benchmark: runs the plugin's durableSignal (solution/src/text.mjs) over every row of
// evals/detector/prompts.jsonl and scores it against what docs/CONTRACT.md says it should return,
// then scores evals/detector/council.jsonl (prompts and expectations fixed by an independent review
// council, kept apart so the main table can't absorb them) on its own line.
// A measurement, not a gate: it always exits 0 and never touches the case scoreboard.
//
//   node evals/detector/score.mjs            per-row results, then precision / recall, then the council file
//   node evals/detector/score.mjs --misses   only the rows where the detector disagrees
//   node evals/detector/score.mjs --json     one JSON document
//
// Env: NSIT_PLUGIN_ROOT (default solution/).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROWS = path.join(HERE, 'prompts.jsonl');
const COUNCIL = path.join(HERE, 'council.jsonl');

/** @typedef {'strong' | 'weak' | 'none'} Level */

/**
 * @typedef {object} Row
 * @property {string} family    the detector pattern family the row exercises (STRONG, WEAK, ONE_OFF ...)
 * @property {string} prompt    a made-up prompt
 * @property {Level} expected   what docs/CONTRACT.md says durableSignal should return
 * @property {string} why
 * @property {boolean} [knownMiss]  the detector is known to miss this row; it still counts as a miss
 */

/**
 * @typedef {object} Scored
 * @property {Row} row
 * @property {Level} got
 * @property {boolean} ok
 */

/**
 * @typedef {object} PR
 * @property {number} tp
 * @property {number} fp
 * @property {number} fn
 * @property {number} precision   tp / (tp + fp), 1 when nothing was predicted
 * @property {number} recall      tp / (tp + fn), 1 when nothing was expected
 */

/**
 * @typedef {object} Score
 * @property {number} rows
 * @property {number} exact       rows where the level matches exactly
 * @property {PR} anyNudge        positive = strong or weak
 * @property {PR} strong          positive = strong
 * @property {Record<string, { rows: number, exact: number }>} byFamily
 * @property {Scored[]} results
 */

/** @typedef {(prompt: string) => 'strong' | 'weak' | null} Detector */

/**
 * @param {string} [file]
 * @returns {Row[]}
 */
export function loadRows(file = ROWS) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l, i) => {
    const v = JSON.parse(l);
    if (typeof v.prompt !== 'string' || !['strong', 'weak', 'none'].includes(v.expected) || typeof v.family !== 'string' || typeof v.why !== 'string') {
      throw new Error(`${path.basename(file)} line ${i + 1}: needs {family, prompt, expected: strong|weak|none, why}`);
    }
    return /** @type {Row} */ (v);
  });
}

/**
 * @param {Scored[]} results
 * @param {(l: Level) => boolean} positive
 * @returns {PR}
 */
function pr(results, positive) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const r of results) {
    const want = positive(r.row.expected);
    const have = positive(r.got);
    if (want && have) tp++;
    else if (have) fp++;
    else if (want) fn++;
  }
  return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1 };
}

/**
 * @param {Detector} detect
 * @param {Row[]} rows
 * @returns {Score}
 */
export function score(detect, rows) {
  /** @type {Scored[]} */
  const results = rows.map((row) => {
    const got = detect(row.prompt) ?? 'none';
    return { row, got, ok: got === row.expected };
  });
  /** @type {Score['byFamily']} */
  const byFamily = {};
  for (const r of results) {
    const f = (byFamily[r.row.family] ??= { rows: 0, exact: 0 });
    f.rows++;
    if (r.ok) f.exact++;
  }
  return {
    rows: results.length,
    exact: results.filter((r) => r.ok).length,
    anyNudge: pr(results, (l) => l !== 'none'),
    strong: pr(results, (l) => l === 'strong'),
    byFamily,
    results,
  };
}

/**
 * The plugin's detector, or null when the plugin under test has none (the selftest's fake plugin).
 * @param {string} pluginRoot
 * @returns {Promise<Detector | null>}
 */
export async function loadDetector(pluginRoot) {
  const file = path.join(pluginRoot, 'src', 'text.mjs');
  if (!fs.existsSync(file)) return null;
  const mod = await import(pathToFileURL(file).href);
  return typeof mod.durableSignal === 'function' ? /** @type {Detector} */ (mod.durableSignal) : null;
}

/**
 * @param {number} x
 * @returns {string}
 */
const f2 = (x) => x.toFixed(2);

/**
 * One line for the runner's report, or null when the plugin has no detector.
 * @param {string} pluginRoot
 * @returns {Promise<string | null>}
 */
export async function detectorSummary(pluginRoot) {
  const detect = await loadDetector(pluginRoot);
  if (!detect) return null;
  const s = score(detect, loadRows());
  const c = score(detect, loadRows(COUNCIL));
  return `Detector table: ${s.exact}/${s.rows} rows exact | any nudge P ${f2(s.anyNudge.precision)} R ${f2(s.anyNudge.recall)} | strong P ${f2(s.strong.precision)} R ${f2(s.strong.recall)} | council ${c.exact}/${c.rows} exact (node evals/detector/score.mjs)`;
}

/**
 * @param {string} s
 * @param {number} n
 * @returns {string}
 */
function pad(s, n) {
  return s.length >= n ? s + ' ' : s + ' '.repeat(n - s.length);
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
async function main(argv) {
  const pluginRoot = path.resolve(process.env.NSIT_PLUGIN_ROOT || path.join(HERE, '..', '..', 'solution'));
  const detect = await loadDetector(pluginRoot);
  if (!detect) {
    process.stderr.write(`no durableSignal in ${path.join(pluginRoot, 'src', 'text.mjs')}\n`);
    return 2;
  }
  const s = score(detect, loadRows());
  const c = score(detect, loadRows(COUNCIL));
  /** @param {Score} x */
  const rowsOf = (x) => x.results.map((r) => ({ ...r.row, got: r.got, ok: r.ok }));
  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify({ ...s, results: rowsOf(s), council: { ...c, results: rowsOf(c) } }, null, 2) + '\n');
    return 0;
  }
  const only = argv.includes('--misses');
  const out = [`${pad('', 6)}${pad('expected', 9)}${pad('got', 7)}${pad('family', 17)}prompt`];
  /** @param {Scored} r */
  const line = (r) => {
    const prompt = r.row.prompt.replace(/\s+/g, ' ');
    out.push(`${pad(r.ok ? 'ok' : r.row.knownMiss ? 'KNOWN' : 'MISS', 6)}${pad(r.row.expected, 9)}${pad(r.got, 7)}${pad(r.row.family, 17)}${prompt.length > 90 ? prompt.slice(0, 89) + '…' : prompt}`);
    if (!r.ok) out.push(`${' '.repeat(39)}why: ${r.row.why}`);
  };
  for (const r of s.results) if (!only || !r.ok) line(r);
  out.push('', 'By family (exact / rows)');
  for (const [fam, v] of Object.entries(s.byFamily)) out.push(`  ${pad(fam, 18)}${v.exact}/${v.rows}`);
  out.push('',
    `Exact level: ${s.exact}/${s.rows}`,
    `Any nudge (strong or weak): precision ${f2(s.anyNudge.precision)} recall ${f2(s.anyNudge.recall)} (tp ${s.anyNudge.tp}, fp ${s.anyNudge.fp}, fn ${s.anyNudge.fn})`,
    `Strong (may hold Stop):     precision ${f2(s.strong.precision)} recall ${f2(s.strong.recall)} (tp ${s.strong.tp}, fp ${s.strong.fp}, fn ${s.strong.fn})`,
    `Known misses (counted as misses above): ${s.results.filter((r) => !r.ok && r.row.knownMiss).length}`);
  out.push('', `Council file (${path.relative(process.cwd(), COUNCIL) || COUNCIL}), scored on its own:`);
  for (const r of c.results) if (!r.ok) line(r);
  out.push(
    `Council exact level: ${c.exact}/${c.rows} (${((100 * c.exact) / c.rows).toFixed(0)}%)`,
    `Council any nudge: precision ${f2(c.anyNudge.precision)} recall ${f2(c.anyNudge.recall)} (tp ${c.anyNudge.tp}, fp ${c.anyNudge.fp}, fn ${c.anyNudge.fn})`,
    `Council strong:    precision ${f2(c.strong.precision)} recall ${f2(c.strong.recall)} (tp ${c.strong.tp}, fp ${c.strong.fp}, fn ${c.strong.fn})`);
  process.stdout.write(out.join('\n') + '\n');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
