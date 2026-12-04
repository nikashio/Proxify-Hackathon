#!/usr/bin/env node
// @ts-check
// Selftest for the eval harness: runs evals/run.mjs against a tiny fake plugin
// (evals/fixtures/fake-plugin) and checks that it PASSes what should pass and
// FAILs what should fail, for the right reason. Also schema-checks the real cases.
//
//   node evals/selftest.mjs

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = path.join(HERE, 'run.mjs');
const FAKE = path.join(HERE, 'fixtures', 'fake-plugin');
const CASES = path.join(HERE, 'fixtures', 'selftest-cases');

/**
 * @typedef {object} Expected
 * @property {boolean} pass
 * @property {string} [failIncludes]  substring the failure message must contain
 */

/** @type {Record<string, Expected>} */
const EXPECTED = {
  'st-pass-all': { pass: true },
  'st-fail-context': { pass: false, failIncludes: 'context /this text is never emitted/' },
  'st-fail-secret': { pass: false, failIncludes: 'noSecret: the secret appears in plugin-data/scratch.txt' },
  'st-fail-budget': { pass: false, failIncludes: 'contextBudget: 5000 chars' },
  'st-fail-crash': { pass: false, failIncludes: 'hook exited 1' },
  'st-fail-memory': { pass: false, failIncludes: 'memory: none matches' },
  'st-invalid': { pass: false, failIncludes: 'invalid case' },
};

/**
 * @typedef {object} CaseOut
 * @property {string} id
 * @property {boolean} pass
 * @property {string | null} failure
 */

/**
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} extraEnv
 * @returns {{ code: number | null, stdout: string, stderr: string }}
 */
function run(args, extraEnv) {
  const r = spawnSync(process.execPath, [RUN, ...args], { env: { ...process.env, ...extraEnv }, encoding: 'utf8', timeout: 300000 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

let failures = 0;
/**
 * @param {boolean} ok
 * @param {string} what
 * @param {string} [detail]
 */
function report(ok, what, detail) {
  if (!ok) failures++;
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${what}${!ok && detail ? `\n        ${detail}` : ''}\n`);
}

const fakeEnv = { NSIT_PLUGIN_ROOT: FAKE, NSIT_CASES_DIR: CASES, NSIT_PRIVATE_CASES: '' };

// 1. Whole selftest suite against the fake plugin: mixed results, so exit 1.
const all = run(['--json'], fakeEnv);
/** @type {{ cases: CaseOut[] } | null} */
let parsed = null;
try { parsed = JSON.parse(all.stdout); } catch { /* reported below */ }
report(parsed !== null, 'harness --json output parses', all.stderr || all.stdout.slice(0, 300));
report(all.code === 1, 'harness exits 1 when any case fails', `exit ${all.code}`);
if (parsed) {
  for (const [id, exp] of Object.entries(EXPECTED)) {
    const got = parsed.cases.find((c) => c.id === id);
    if (!got) { report(false, `${id} was run`, 'missing from results'); continue; }
    const okPass = got.pass === exp.pass;
    const okWhy = exp.failIncludes === undefined || (got.failure ?? '').includes(exp.failIncludes);
    report(okPass && okWhy, `${id} ${exp.pass ? 'passes' : `fails (${exp.failIncludes})`}`, `pass=${got.pass} failure=${got.failure}`);
  }
  report(parsed.cases.length === Object.keys(EXPECTED).length, 'every selftest case is accounted for', `ran ${parsed.cases.length}`);
}

// 2. Selecting only the passing case: exit 0 and the table shows it.
const one = run(['--case', 'st-pass-all'], fakeEnv);
report(one.code === 0, '--case st-pass-all exits 0', `exit ${one.code}\n${one.stdout}${one.stderr}`);
report(/Score: 1\/1 = 100\.0%/.test(one.stdout), 'text output prints the score line', one.stdout.slice(-300));

// 3. Filters: --job and --split select the right cases.
const job2 = run(['--job', '2', '--json'], fakeEnv);
try {
  const ids = /** @type {{ cases: CaseOut[] }} */ (JSON.parse(job2.stdout)).cases.map((c) => c.id);
  report(ids.length === 1 && ids[0] === 'st-fail-context', '--job 2 selects only job-2 cases', ids.join(','));
} catch { report(false, '--job 2 --json parses', job2.stdout.slice(0, 300)); }
const hold = run(['--split', 'holdout', '--json'], fakeEnv);
try {
  const ids = /** @type {{ cases: CaseOut[] }} */ (JSON.parse(hold.stdout)).cases.map((c) => c.id);
  report(ids.length === 1 && ids[0] === 'st-fail-secret', '--split holdout selects only holdout cases', ids.join(','));
} catch { report(false, '--split holdout --json parses', hold.stdout.slice(0, 300)); }

// 4. The real cases are schema-valid.
const { loadCases } = await import('./run.mjs');
const prevCases = process.env.NSIT_CASES_DIR;
const prevPrivate = process.env.NSIT_PRIVATE_CASES;
delete process.env.NSIT_CASES_DIR;
delete process.env.NSIT_PRIVATE_CASES;
const real = loadCases();
if (prevCases !== undefined) process.env.NSIT_CASES_DIR = prevCases;
if (prevPrivate !== undefined) process.env.NSIT_PRIVATE_CASES = prevPrivate;
report(real.problems.length === 0, `all ${real.cases.length + real.problems.length} real cases in evals/cases are schema-valid`,
  real.problems.map((p) => `${p.file}: ${p.errors.join('; ')}`).join('\n        '));
for (let j = 1; j <= 6; j++) {
  const rs = real.cases.filter((c) => c.job === j);
  const ok = rs.filter((c) => c.split === 'train').length >= 2 && rs.filter((c) => c.split === 'holdout').length >= 1;
  report(ok, `job ${j} has at least 2 train and 1 holdout case`, `${rs.length} cases`);
}

process.stdout.write(failures ? `\n${failures} selftest check(s) failed\n` : '\nselftest: all checks passed\n');
process.exitCode = failures ? 1 : 0;
