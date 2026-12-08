#!/usr/bin/env node
// @ts-check
// Two-tier eval runner for the never-say-it-twice plugin. Zero dependencies.
//
//   node evals/runner.mjs [--tier 1|2|all] [--category NAME] [--job N] [--split train|holdout|all]
//                         [--case ID] [--verbose] [--json] [--save FILE] [--compare FILE] [--relock]
//
// Env: NSIT_PLUGIN_ROOT, NSIT_CASES_DIR, NSIT_PRIVATE_CASES, NSIT_KEEP_TMP, NSIT_CONCURRENCY (see evals/README.md).
// A run of every case (no filter, the default case folder) also runs evals/secret-corpus.mjs, and
// evals/learned-fuzz.mjs in suite
// mode after the cases; a leak or crash it finds fails the run like a secret leak.
// Exit: 0 all pass, 1 a case fails, 2 usage error, 3 a regression against --compare, 4 a secret leak or a fuzz leak,
//       5 a holdout case file changed since evals/cases/holdout.lock (nothing was run; --relock rewrites it).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EVALS, REPO, defaultConcurrency, hasTimedStep, loadCases, runAll, staticSessionTokens } from './lib/engine.mjs';
import { LOCK_NAME, verifyLock, writeLock } from './lib/holdout-lock.mjs';
import { detectorSummary } from './detector/score.mjs';

const TIER1_BUDGET_MS = 3000;
const USAGE = 'usage: node evals/runner.mjs [--tier 1|2|all] [--category NAME] [--job N] [--split train|holdout|all] [--case ID] [--verbose] [--json] [--save FILE] [--compare FILE] [--relock]';

/** @typedef {import('./lib/engine.mjs').CaseResult} CaseResult */
/** @typedef {import('./lib/engine.mjs').LoadedCase} LoadedCase */
/** @typedef {import('./lib/engine.mjs').Problem} Problem */
/** @typedef {import('./lib/engine.mjs').Tier} Tier */

/**
 * @typedef {object} Options
 * @property {Tier | 'all'} tier
 * @property {string | null} category
 * @property {number | null} job
 * @property {'train' | 'holdout' | 'all'} split
 * @property {string | null} caseId
 * @property {boolean} verbose
 * @property {boolean} json
 * @property {string | null} save
 * @property {string | null} compare
 * @property {boolean} relock
 */

/**
 * @typedef {object} Totals
 * @property {number} passed
 * @property {number} total
 */

/**
 * The JSON document printed by --json and written by --save.
 * @typedef {object} RunReport
 * @property {string} pluginRoot
 * @property {{ id: string, tier: Tier, category: string, job: number, split: string, mode: string | null, title: string, pass: boolean, failure: string | null, ms: number, tokens: number }[]} cases
 * @property {Record<string, { tier: Tier, train: Totals, holdout: Totals, all: Totals, tokens: number }>} categories
 * @property {{ '1': Totals & { ms: number }, '2': Totals & { ms: number } }} tiers
 * @property {Totals & { percent: number }} total
 * @property {{ total: number, hooks: number, static: number, staticPerSession: number, perCase: number, byCategory: Record<string, { hooks: number, static: number, total: number }> }} tokens
 * @property {{ id: string, files: string[] }[]} leaks
 * @property {string} scoreboard
 */

/**
 * @param {string[]} argv
 * @returns {Options}
 */
function parseOptions(argv) {
  /** @type {Options} */
  const o = { tier: 'all', category: null, job: null, split: 'all', caseId: null, verbose: false, json: false, save: null, compare: null, relock: false };
  /** @param {number} i */
  const val = (i) => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) throw new Error(`${argv[i - 1]} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tier') {
      const t = val(++i);
      if (t !== '1' && t !== '2' && t !== 'all') throw new Error(`--tier must be 1|2|all, got ${t}`);
      o.tier = t === 'all' ? 'all' : t === '1' ? 1 : 2;
    } else if (a === '--category') o.category = val(++i);
    else if (a === '--job') {
      const j = Number(val(++i));
      if (!(j >= 1 && j <= 6)) throw new Error('--job must be 1..6');
      o.job = j;
    } else if (a === '--split') {
      const s = val(++i);
      if (s !== 'train' && s !== 'holdout' && s !== 'all') throw new Error(`--split must be train|holdout|all, got ${s}`);
      o.split = s;
    } else if (a === '--case') o.caseId = val(++i);
    else if (a === '--save') o.save = val(++i);
    else if (a === '--compare') o.compare = val(++i);
    else if (a === '--json') o.json = true;
    else if (a === '--relock') o.relock = true;
    else if (a === '--verbose' || a === '-v') o.verbose = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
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
 * @param {CaseResult[]} rs
 * @returns {Totals}
 */
function totals(rs) {
  return { passed: rs.filter((r) => r.pass).length, total: rs.length };
}

/**
 * @param {Totals} t
 * @returns {string}
 */
function frac(t) {
  return t.total ? `${t.passed}/${t.total}` : '-';
}

/**
 * Sort key: tier, category, id.
 * @param {CaseResult} a
 * @param {CaseResult} b
 * @returns {number}
 */
function byPlace(a, b) {
  return a.tier - b.tier || a.category.localeCompare(b.category) || a.id.localeCompare(b.id);
}

/**
 * @param {Problem} p
 * @returns {CaseResult}
 */
function problemResult(p) {
  return {
    id: p.id, tier: p.tier, category: p.category, job: p.job, split: p.split, mode: p.mode ?? null, title: p.file,
    pass: false, failure: `invalid case (${p.file}): ${p.errors.join('; ')}`, leaks: [], contextChars: 0,
    tokens: { hooks: 0, static: 0, total: 0 }, ms: 0, log: [],
  };
}

/**
 * @param {CaseResult[]} results
 * @param {{ 1: number, 2: number }} tierMs
 * @param {string} pluginRoot
 * @returns {RunReport}
 */
function buildReport(results, tierMs, pluginRoot) {
  /** @type {RunReport['categories']} */
  const categories = {};
  /** @type {RunReport['tokens']['byCategory']} */
  const byCategory = {};
  for (const cat of [...new Set(results.map((r) => r.category))].sort()) {
    const rs = results.filter((r) => r.category === cat);
    const hooks = rs.reduce((s, r) => s + r.tokens.hooks, 0);
    const stat = rs.reduce((s, r) => s + r.tokens.static, 0);
    categories[cat] = {
      tier: rs[0].tier,
      train: totals(rs.filter((r) => r.split === 'train')),
      holdout: totals(rs.filter((r) => r.split === 'holdout')),
      all: totals(rs),
      tokens: hooks + stat,
    };
    byCategory[cat] = { hooks, static: stat, total: hooks + stat };
  }
  const t1 = totals(results.filter((r) => r.tier === 1));
  const t2 = totals(results.filter((r) => r.tier === 2));
  const all = totals(results);
  const percent = all.total ? Math.round((1000 * all.passed) / all.total) / 10 : 0;
  const hooks = results.reduce((s, r) => s + r.tokens.hooks, 0);
  const stat = results.reduce((s, r) => s + r.tokens.static, 0);
  const scoreboard = `[TIER 1] PASSED: ${t1.passed}/${t1.total} | [TIER 2] PASSED: ${t2.passed}/${t2.total} | TOTAL: ${all.passed}/${all.total} (${percent.toFixed(1)}%) | INJECTED_CONTEXT_TOKENS: ${hooks + stat}`;
  return {
    pluginRoot,
    cases: results.map((r) => ({
      id: r.id, tier: r.tier, category: r.category, job: r.job, split: r.split, mode: r.mode, title: r.title,
      pass: r.pass, failure: r.failure, ms: r.ms, tokens: r.tokens.total,
    })),
    categories,
    tiers: { '1': { ...t1, ms: tierMs[1] }, '2': { ...t2, ms: tierMs[2] } },
    total: { ...all, percent },
    tokens: { total: hooks + stat, hooks, static: stat, staticPerSession: staticSessionTokens(pluginRoot), perCase: results.length ? Math.round((10 * (hooks + stat)) / results.length) / 10 : 0, byCategory },
    leaks: results.filter((r) => r.leaks.length).map((r) => ({ id: r.id, files: r.leaks })),
    scoreboard,
  };
}

/**
 * @param {CaseResult} r
 * @param {boolean} verbose
 * @returns {string}
 */
function caseLine(r, verbose) {
  const head = `${r.pass ? 'PASS' : 'FAIL'}  [T${r.tier} ${pad(r.category, 28)}${pad(r.split, 8)}] ${r.id}${verbose ? `  (${r.ms} ms, ${r.tokens.total} tokens)` : ''}`;
  const lines = [head];
  if (verbose) lines.push(...r.log);
  if (!r.pass && r.failure) lines.push(`        ${r.failure}`);
  return lines.join('\n');
}

/**
 * The human report, without the scoreboard line.
 * @param {CaseResult[]} results
 * @param {RunReport} report
 * @param {Options} opts
 * @param {string[]} extra  lines printed after the timing lines (holdout lock, detector table)
 * @returns {string[]}
 */
function humanReport(results, report, opts, extra) {
  const out = [`Plugin: ${path.relative(process.cwd(), report.pluginRoot) || '.'}  Cases: ${results.length}`, ''];
  for (const tier of /** @type {Tier[]} */ ([1, 2])) {
    const rs = results.filter((r) => r.tier === tier);
    if (!rs.length) continue;
    out.push(`TIER ${tier}`);
    for (const r of rs) out.push(caseLine(r, opts.verbose));
    out.push('');
  }
  out.push(`${pad('Category', 34)}${pad('train', 8)}${pad('holdout', 9)}${pad('all', 8)}tokens`);
  for (const tier of /** @type {Tier[]} */ ([1, 2])) {
    for (const [cat, c] of Object.entries(report.categories).filter(([, c]) => c.tier === tier)) {
      out.push(`${pad(`T${tier} ${cat}`, 34)}${pad(frac(c.train), 8)}${pad(frac(c.holdout), 9)}${pad(frac(c.all), 8)}${c.tokens}`);
    }
  }
  const train = totals(results.filter((r) => r.split === 'train'));
  const hold = totals(results.filter((r) => r.split === 'holdout'));
  out.push(`${pad('Total', 34)}${pad(frac(train), 8)}${pad(frac(hold), 9)}${pad(frac(report.total), 8)}${report.tokens.total}`, '');

  out.push('FAILING CASES BY CATEGORY');
  const failing = results.filter((r) => !r.pass);
  if (!failing.length) out.push('  none');
  for (const cat of [...new Set(failing.map((r) => `T${r.tier} ${r.category}`))]) {
    out.push(`  ${cat}`);
    for (const r of failing.filter((f) => `T${f.tier} ${f.category}` === cat)) {
      out.push(`    ${r.id}  [${r.mode ?? '-'}]  ${r.title}`);
      out.push(`        ${r.failure ?? ''}`);
    }
  }
  out.push('');
  out.push(`HOLDOUT: ${hold.passed}/${hold.total} passed (train ${train.passed}/${train.total})`);
  out.push(`Tokens: ${report.tokens.total} (hooks ${report.tokens.hooks}, static ${report.tokens.static} = ${report.tokens.staticPerSession} per SessionStart; ${report.tokens.perCase} per case over ${results.length} cases)`);
  if (report.tiers['1'].total) {
    const ms = report.tiers['1'].ms;
    out.push(`Tier 1: ${report.tiers['1'].total} cases in ${(ms / 1000).toFixed(2)} s  budget 3s: ${ms <= TIER1_BUDGET_MS ? 'OK' : 'OVER'}`);
  }
  if (report.tiers['2'].total) out.push(`Tier 2: ${report.tiers['2'].total} cases in ${(report.tiers['2'].ms / 1000).toFixed(2)} s`);
  out.push(...extra);
  return out;
}

/**
 * Compare with an earlier saved run.
 * @param {RunReport} now
 * @param {string} file
 * @returns {{ lines: string[], regressions: number }}
 */
function compareWith(now, file) {
  /** @type {RunReport} */
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));
  const prev = new Map(before.cases.map((c) => [c.id, c]));
  const regressed = now.cases.filter((c) => !c.pass && prev.get(c.id)?.pass === true);
  const fixed = now.cases.filter((c) => c.pass && prev.get(c.id)?.pass === false);
  const delta = now.tokens.total - before.tokens.total;
  const lines = [`COMPARE with ${file}`, 'REGRESSIONS'];
  if (!regressed.length) lines.push('  none');
  for (const c of regressed) lines.push(`  ${c.id}  [${c.mode ?? '-'}]  ${c.failure ?? ''}`);
  lines.push('FIXED');
  if (!fixed.length) lines.push('  none');
  for (const c of fixed) lines.push(`  ${c.id}`);
  lines.push(`TOKENS: ${before.tokens.total} -> ${now.tokens.total} (${delta >= 0 ? '+' : ''}${delta})`);
  return { lines, regressions: regressed.length };
}

/**
 * Run the learned-files fuzz test (suite mode) against the plugin under test.
 * @param {string} pluginRoot
 * @returns {{ ok: boolean, line: string }}
 */
function runFuzz(pluginRoot) {
  const r = spawnSync(process.execPath, [path.join(EVALS, 'learned-fuzz.mjs')], { env: { ...process.env, NSIT_PLUGIN_ROOT: pluginRoot }, encoding: 'utf8', timeout: 300000 });
  const out = (r.stdout ?? '').trim().split('\n');
  const last = out.pop() || `no result (exit ${r.status}${r.error ? `, ${r.error.message}` : ''})`;
  return { ok: r.status === 0, line: `Learned fuzz: ${last.replace(/^learned fuzz: /, '')}${r.status === 0 ? '' : ` (suite failed${out.length ? `; first: ${out[0]}` : ''})`}` };
}

/**
 * Run the secret corpus (every secret form a review found, every ordinary rule a fix once
 * refused) against the plugin under test.
 * @param {string} pluginRoot
 * @returns {{ ok: boolean, line: string }}
 */
function runCorpus(pluginRoot) {
  const r = spawnSync(process.execPath, [path.join(EVALS, 'secret-corpus.mjs')], { env: { ...process.env, NSIT_PLUGIN_ROOT: pluginRoot }, encoding: 'utf8', timeout: 120000 });
  const out = (r.stdout ?? '').trim().split('\n');
  const last = out.pop() || `no result (exit ${r.status}${r.error ? `, ${r.error.message}` : ''})`;
  return { ok: r.status === 0, line: `Secret corpus: ${last.replace(/^secret corpus: /, '')}${r.status === 0 ? '' : ` (suite failed${out.length ? `; first: ${out[0]}` : ''})`}` };
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} exit code
 */
export async function main(argv) {
  /** @type {Options} */
  let opts;
  try { opts = parseOptions(argv); } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n${USAGE}\n`);
    return 2;
  }
  const pluginRoot = path.resolve(process.env.NSIT_PLUGIN_ROOT || path.join(REPO, 'solution'));
  const casesDir = process.env.NSIT_CASES_DIR ? path.resolve(process.env.NSIT_CASES_DIR) : path.join(EVALS, 'cases');
  const lockRel = path.relative(process.cwd(), path.join(casesDir, LOCK_NAME)) || LOCK_NAME;
  /** @type {string} */
  let lockLine;
  if (opts.relock) {
    const changes = writeLock(casesDir);
    process.stderr.write(`relocked ${lockRel}: ${changes.length ? changes.map((c) => `${c.what} ${c.file}`).join(', ') : 'no holdout file changed'}\n`);
    lockLine = `Holdout lock: rewritten (${changes.length} change${changes.length === 1 ? '' : 's'})`;
  } else {
    const lock = verifyLock(casesDir);
    if (!lock.lockFound || lock.changes.length) {
      const what = lock.lockFound
        ? lock.changes.map((c) => `  ${c.what}  ${c.file}`).join('\n')
        : `  no ${LOCK_NAME} in ${casesDir}`;
      process.stderr.write(`HOLDOUT LOCK: holdout case files changed since ${lockRel} was written:\n${what}\n`
        + 'Holdout cases judge whether a plugin change generalises, so they are not edited next to one. Nothing was run.\n'
        + 'If the change is deliberate (a new holdout case, a fixed typo), rerun with --relock and commit the lock on its own.\n');
      return 5;
    }
    lockLine = `Holdout lock: ${lock.holdoutFiles} files verified`;
  }
  const { cases, problems } = loadCases();
  /** @param {{ id: string, job: number, split: string, tier: Tier, category: string }} c */
  const selected = (c) => (opts.tier === 'all' || c.tier === opts.tier)
    && (opts.category === null || c.category === opts.category)
    && (opts.job === null || c.job === opts.job)
    && (opts.split === 'all' || c.split === opts.split)
    && (opts.caseId === null || c.id === opts.caseId);
  /** @param {LoadedCase} lc */
  const flat = (lc) => ({ id: lc.spec.id, job: lc.spec.job, split: lc.spec.split, tier: lc.tier, category: lc.category });
  const todo = cases.filter((lc) => selected(flat(lc)));
  const invalid = problems.filter(selected).map(problemResult);
  if (!todo.length && !invalid.length) {
    process.stderr.write('no cases selected\n');
    return 2;
  }

  /** @type {CaseResult[]} */
  const results = [...invalid];
  const tierMs = { 1: 0, 2: 0 };
  for (const tier of /** @type {Tier[]} */ ([1, 2])) {
    const batch = todo.filter((lc) => lc.tier === tier);
    if (!batch.length) continue;
    const t0 = Date.now();
    // Cases that promise a time bound run one at a time after the rest, so load from other
    // cases cannot push them over their budget (the budgets themselves are not loosened).
    results.push(...await runAll(batch.filter((lc) => !hasTimedStep(lc)), pluginRoot, { verbose: opts.verbose, concurrency: defaultConcurrency() }));
    results.push(...await runAll(batch.filter(hasTimedStep), pluginRoot, { verbose: opts.verbose, concurrency: 1 }));
    tierMs[tier] = Date.now() - t0;
  }
  results.sort(byPlace);

  const report = buildReport(results, tierMs, pluginRoot);
  if (opts.save) {
    fs.mkdirSync(path.dirname(path.resolve(opts.save)), { recursive: true });
    fs.writeFileSync(opts.save, JSON.stringify(report, null, 2) + '\n');
  }
  let regressions = 0;
  /** @type {string[]} */
  let compareLines = [];
  if (opts.compare) {
    try {
      ({ lines: compareLines, regressions } = compareWith(report, opts.compare));
    } catch (e) {
      process.stderr.write(`--compare ${opts.compare}: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  const leakCount = report.leaks.reduce((s, l) => s + l.files.length, 0);
  // only a run of every case runs the fuzz test: a filtered run is for working on cases
  const everything = opts.tier === 'all' && opts.category === null && opts.job === null && opts.split === 'all' && opts.caseId === null && !process.env.NSIT_CASES_DIR;
  const fuzz = everything ? runFuzz(pluginRoot) : null;
  const corpus = everything ? runCorpus(pluginRoot) : null;

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    // The detector table is a measurement beside the scoreboard: it never changes the scoreboard or the exit code.
    const detector = await detectorSummary(pluginRoot).catch((e) => `Detector table: not run (${e instanceof Error ? e.message : String(e)})`);
    const lines = humanReport(results, report, opts, [lockLine, ...(detector ? [detector] : [])]);
    if (compareLines.length) lines.push('', ...compareLines);
    if (fuzz) lines.push(fuzz.line);
    if (corpus) lines.push(corpus.line);
    if (leakCount) lines.push(`SECRET LEAKS: ${leakCount} (suite failed)`);
    lines.push(report.scoreboard);
    process.stdout.write(lines.join('\n') + '\n');
  }
  if (leakCount || (fuzz && !fuzz.ok) || (corpus && !corpus.ok)) return 4;
  if (regressions) return 3;
  return results.every((r) => r.pass) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
