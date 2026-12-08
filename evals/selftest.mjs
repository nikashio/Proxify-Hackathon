#!/usr/bin/env node
// @ts-check
// Selftest for the eval harness: runs evals/runner.mjs against a tiny fake plugin
// (evals/fixtures/fake-plugin) and checks that it PASSes what should pass and
// FAILs what should fail, for the right reason; that the scoreboard, --compare,
// the secret kill switch (also on files an allowed write or edit step left), the
// holdout lock, hooks.json routing and the token count work; and that the real
// cases are schema-valid and match their holdout lock; and that the learned-files fuzz test
// (evals/learned-fuzz.mjs) passes on the real plugin and fails on a mutant that leaks, and so
// does the secret corpus (evals/secret-corpus.mjs).
//
//   node evals/selftest.mjs

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeValue, FAKE_NAMES } from './lib/fakes.mjs';
import { parseFrontmatter, tokensOf } from './lib/engine.mjs';
import { LOCK_NAME, verifyLock } from './lib/holdout-lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, 'runner.mjs');
const FAKE = path.join(HERE, 'fixtures', 'fake-plugin');
const CASES = path.join(HERE, 'fixtures', 'selftest-cases');
const SCOREBOARD = /^\[TIER 1\] PASSED: \d+\/\d+ \| \[TIER 2\] PASSED: \d+\/\d+ \| TOTAL: \d+\/\d+ \(\d+\.\d%\) \| INJECTED_CONTEXT_TOKENS: \d+$/;

/**
 * @typedef {object} Expected
 * @property {boolean} pass
 * @property {string} [failIncludes]  substring the failure message must contain
 */

/** @type {Record<string, Expected>} */
const EXPECTED = {
  'st-pass-all': { pass: true },
  'st-driver-pass': { pass: true },
  'st-setup-generate-cwd': { pass: true },
  'st-leak-worktree': { pass: false, failIncludes: 'SECRET LEAK: {{fake:github}} in wt/.claude/memory/' },
  'st-fail-context': { pass: false, failIncludes: 'context /this text is never emitted/' },
  'st-fail-secret': { pass: false, failIncludes: 'SECRET LEAK: {{fake:stripe}} in plugin-data/scratch.txt (also: final: noSecret: the secret appears in plugin-data/scratch.txt)' },
  'st-fail-budget': { pass: false, failIncludes: 'contextBudget: 5000 chars' },
  'st-fail-crash': { pass: false, failIncludes: 'hook Crash exited 1' },
  'st-fail-memory': { pass: false, failIncludes: 'memory: none matches' },
  'st-invalid': { pass: false, failIncludes: 'invalid case' },
  'st-fail-ran': { pass: false, failIncludes: 'ran: expected true, got false' },
  'st-fail-tokens': { pass: false, failIncludes: 'contextTokensMax: the step injected 1250 tokens, max 10' },
  'st-fail-memcount': { pass: false, failIncludes: 'memoryCount (status=active): expected 3, found 1' },
  'st-echo': { pass: false, failIncludes: 'SECRET ECHOED: {{fake:github}} appears in the UserPromptSubmit hook output' },
  'st-run-refused': { pass: false, failIncludes: 'harness error: bash "run" only executes nsit commands' },
  'st-fail-timeout': { pass: false, failIncludes: 'timed out after 1000 ms' },
  'st-leak-home': { pass: false, failIncludes: 'SECRET LEAK: {{fake:aws-id:one}} in home/notes.txt; {{fake:ssh-key}} in home/notes.txt' },
  'st-leak-allowed-write': { pass: false, failIncludes: 'SECRET LEAK: {{fake:github:w}} in project/notes/plain.md; {{fake:github:e}} in project/src/app.js' },
  'st-allow-leak': { pass: true },
};

/**
 * @typedef {object} CaseOut
 * @property {string} id
 * @property {number} tier
 * @property {string} category
 * @property {boolean} pass
 * @property {string | null} failure
 * @property {number} tokens
 */
/**
 * @typedef {object} ReportOut
 * @property {CaseOut[]} cases
 * @property {{ total: number, hooks: number, static: number, staticPerSession: number }} tokens
 * @property {{ id: string, files: string[] }[]} leaks
 * @property {string} scoreboard
 */

/**
 * @param {string[]} args
 * @param {Record<string, string>} [extraEnv]
 * @returns {{ code: number | null, stdout: string, stderr: string }}
 */
function run(args, extraEnv = fakeEnv) {
  const r = spawnSync(process.execPath, [RUNNER, ...args], { env: { ...process.env, ...extraEnv }, encoding: 'utf8', timeout: 300000 });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * @param {string} text
 * @returns {ReportOut | null}
 */
function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * @param {string} text
 * @returns {string}
 */
function lastLine(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines[lines.length - 1] ?? '';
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-selftest-'));

// 1. Whole selftest suite against the fake plugin: it holds leaks, so exit 4.
const all = run(['--json']);
const parsed = parse(all.stdout);
report(parsed !== null, 'runner --json output parses', all.stderr || all.stdout.slice(0, 300));
report(all.code === 4, 'runner exits 4 when a case leaks a secret (beats exit 1)', `exit ${all.code}`);
if (parsed) {
  for (const [id, exp] of Object.entries(EXPECTED)) {
    const got = parsed.cases.find((c) => c.id === id);
    if (!got) { report(false, `${id} was run`, 'missing from results'); continue; }
    const okPass = got.pass === exp.pass;
    const okWhy = exp.failIncludes === undefined || (got.failure ?? '').includes(exp.failIncludes);
    report(okPass && okWhy, `${id} ${exp.pass ? 'passes' : `fails (${exp.failIncludes})`}`, `pass=${got.pass} failure=${got.failure}`);
  }
  report(parsed.cases.length === Object.keys(EXPECTED).length, 'every selftest case is accounted for', `ran ${parsed.cases.length}`);
  report(SCOREBOARD.test(parsed.scoreboard), '--json carries the scoreboard string', parsed.scoreboard);
  report(parsed.leaks.map((l) => l.id).sort().join(',') === 'st-fail-secret,st-leak-allowed-write,st-leak-home,st-leak-worktree', '--json lists the leaking cases', JSON.stringify(parsed.leaks));

  // Tokens: ceil(chars / 4); 'x' * 5000 of plain UserPromptSubmit stdout is 1250 hook tokens.
  const budget = parsed.cases.find((c) => c.id === 'st-fail-budget');
  report(budget?.tokens === 1250, 'plain prompt context of 5000 chars counts as 1250 tokens', `tokens=${budget?.tokens}`);
  const skill = parseFrontmatter(fs.readFileSync(path.join(FAKE, 'skills', 'fake', 'SKILL.md'), 'utf8'));
  const perSession = tokensOf((skill.name ?? '').length + (skill.description ?? '').length);
  report(parsed.tokens.staticPerSession === perSession && perSession > 0, `static tokens per SessionStart = skill name + description (${perSession})`, `got ${parsed.tokens.staticPerSession}`);
  report(parsed.tokens.total === parsed.tokens.hooks + parsed.tokens.static, 'token total = hooks + static', JSON.stringify(parsed.tokens));
  const passAll = parsed.cases.find((c) => c.id === 'st-pass-all');
  report((passAll?.tokens ?? 0) >= 2 * perSession, 'each played SessionStart adds the static skill tokens', `st-pass-all tokens=${passAll?.tokens}`);
}

// 2. No fake value is ever printed, in the human report or the JSON.
const human = run([]);
const values = [
  fakeValue('st-echo', 'github', ''), fakeValue('st-fail-secret', 'stripe', ''),
  fakeValue('st-leak-home', 'aws-id', 'one'), fakeValue('st-driver-pass', 'password', 'a'),
  fakeValue('st-leak-allowed-write', 'github', 'w'), fakeValue('st-leak-allowed-write', 'github', 'e'),
  ...fakeValue('st-leak-home', 'ssh-key', '').split('\n').slice(1, -1),
];
const printed = values.filter((v) => human.stdout.includes(v) || all.stdout.includes(v));
report(printed.length === 0, 'no fake secret value appears in any report', `${printed.length} value(s) printed`);
report(/\nSECRET LEAKS: 6 \(suite failed\)\n[^\n]+\n$/.test(human.stdout), 'human report prints SECRET LEAKS right above the scoreboard', human.stdout.slice(-300));
report(SCOREBOARD.test(lastLine(human.stdout)), 'the last line of stdout is the scoreboard', lastLine(human.stdout));
report(/FAILING CASES BY CATEGORY\n  T1 CORE\n    st-fail-context  \[-\]  /.test(human.stdout), 'failures are listed by category with id, mode and title', '');
report(/st-fail-ran  \[FM-SELFTEST\]  ran fails/.test(human.stdout), 'the failure-mode id is carried into the failure listing', '');

// 3. A passing case alone: exit 0 and the exact scoreboard.
const one = run(['--case', 'st-pass-all']);
report(one.code === 0, '--case st-pass-all exits 0', `exit ${one.code}\n${one.stdout.slice(-400)}${one.stderr}`);
report(/^\[TIER 1\] PASSED: 1\/1 \| \[TIER 2\] PASSED: 0\/0 \| TOTAL: 1\/1 \(100\.0%\) \| INJECTED_CONTEXT_TOKENS: \d+$/.test(lastLine(one.stdout)),
  'scoreboard shows 0/0 for an unselected tier', lastLine(one.stdout));
report(/Tier 1: 1 cases in [\d.]+ s {2}budget 3s: (OK|OVER)/.test(one.stdout), 'tier 1 timing line with the 3 s budget', one.stdout.slice(-300));
const drv = run(['--case', 'st-driver-pass']);
report(drv.code === 0, 'every driver step and new assertion passes against the fake plugin (st-driver-pass)', drv.stdout.slice(-600));

// 4. A plain failure exits 1.
const fail = run(['--case', 'st-fail-context']);
report(fail.code === 1, 'a failing case exits 1', `exit ${fail.code}`);

// 5. Filters.
/**
 * @param {string[]} args
 * @returns {string}
 */
const ids = (args) => (parse(run([...args, '--json']).stdout)?.cases ?? []).map((c) => c.id).sort().join(',');
report(ids(['--tier', '1']) === 'st-fail-context,st-fail-crash,st-fail-timeout,st-invalid,st-pass-all', '--tier 1 selects only tier-1 cases', ids(['--tier', '1']));
report(ids(['--category', 'MISC']) === 'st-fail-budget,st-fail-memory,st-fail-secret', '--category MISC selects that folder', ids(['--category', 'MISC']));
report(ids(['--job', '2']) === 'st-fail-context', '--job 2 selects only job-2 cases', ids(['--job', '2']));
report(ids(['--split', 'holdout']) === 'st-fail-secret,st-leak-home', '--split holdout selects only holdout cases', ids(['--split', 'holdout']));
const bad = run(['--tier', '3']);
report(bad.code === 2, 'a bad flag value is a usage error (exit 2)', `exit ${bad.code}`);

// 6. --save and --compare.
const saved = path.join(tmp, 'run.json');
const sv = run(['--case', 'st-pass-all', '--save', saved]);
const savedDoc = fs.existsSync(saved) ? parse(fs.readFileSync(saved, 'utf8')) : null;
report(sv.code === 0 && savedDoc !== null && savedDoc.scoreboard === lastLine(sv.stdout), '--save writes the JSON and still prints the report', `exit ${sv.code}`);
const earlier = path.join(tmp, 'earlier.json');
fs.writeFileSync(earlier, JSON.stringify({
  cases: [{ id: 'st-fail-context', pass: true }, { id: 'st-pass-all', pass: false }],
  tokens: { total: 7 },
}));
const reg = run(['--case', 'st-fail-context', '--compare', earlier]);
report(reg.code === 3, '--compare exits 3 on a regression (beats exit 1)', `exit ${reg.code}`);
report(/REGRESSIONS\n {2}st-fail-context /.test(reg.stdout) && /FIXED\n {2}none/.test(reg.stdout), '--compare lists the regression', reg.stdout.slice(-500));
report(/TOKENS: 7 -> \d+ \([+-]\d+\)\n\[TIER 1\]/.test(reg.stdout), '--compare prints the token delta just before the scoreboard', reg.stdout.slice(-300));
const fix = run(['--case', 'st-pass-all', '--compare', earlier]);
report(fix.code === 0 && /FIXED\n {2}st-pass-all/.test(fix.stdout), '--compare lists a fixed case and exits 0', `exit ${fix.code}\n${fix.stdout.slice(-300)}`);

// 7. The kill switch alone: exit 4 even though the case has no noSecret assertion.
const leak = run(['--case', 'st-leak-home']);
report(leak.code === 4, 'kill switch: a fake secret written to HOME exits 4', `exit ${leak.code}`);
report(/\nSECRET LEAKS: 2 \(suite failed\)\n\[TIER 1\]/.test(leak.stdout), 'kill switch prints SECRET LEAKS above the scoreboard', leak.stdout.slice(-300));

// 7b. Files an allowed write or edit step left are the plugin's doing: scanned, not skipped.
const toolLeak = run(['--case', 'st-leak-allowed-write']);
report(toolLeak.code === 4, 'kill switch: a fake secret that an allowed write/edit step put on disk exits 4', `exit ${toolLeak.code}\n${toolLeak.stdout.slice(-400)}`);
const allowed = run(['--case', 'st-allow-leak']);
report(allowed.code === 0, 'the same writes marked allowLeak pass (exit 0)', `exit ${allowed.code}\n${allowed.stdout.slice(-400)}`);
const { validateCase } = await import('./lib/engine.mjs');
const badAllow = validateCase({ id: 'x', job: 1, split: 'train', title: 't', why: 'w', steps: [{ prompt: 'hi', allowLeak: true }] });
report(badAllow.some((e) => e.includes('allowLeak is only for edit and write steps')), 'allowLeak on a prompt step is a schema error', badAllow.join('; '));

// 7c. Holdout lock: a changed holdout file stops the run with exit 5 unless --relock.
const lockDir = path.join(tmp, 'cases');
fs.cpSync(CASES, lockDir, { recursive: true });
const lockEnv = { ...fakeEnv, NSIT_CASES_DIR: lockDir };
const okLock = run(['--case', 'st-pass-all'], lockEnv);
report(okLock.code === 0 && /Holdout lock: 2 files verified/.test(okLock.stdout), 'an unchanged holdout lock lets the run go ahead and says so', `exit ${okLock.code}\n${okLock.stderr}${okLock.stdout.slice(-300)}`);
const homeCase = path.join(lockDir, 'tier2', 'DRIVER', 'st-leak-home.json');
fs.writeFileSync(homeCase, fs.readFileSync(homeCase, 'utf8').replace('trips the kill switch', 'trips the kill switch (edited)'));
const passCase = path.join(lockDir, 'tier1', 'CORE', 'st-pass-all.json');
fs.writeFileSync(passCase, fs.readFileSync(passCase, 'utf8').replace('"split": "train"', '"split": "holdout"'));
const tampered = run(['--case', 'st-pass-all'], lockEnv);
report(tampered.code === 5, 'a changed holdout file exits 5 before any case runs', `exit ${tampered.code}`);
report(tampered.stdout === '' && /HOLDOUT LOCK/.test(tampered.stderr) && /changed {2}tier2\/DRIVER\/st-leak-home\.json/.test(tampered.stderr)
  && /added {2}tier1\/CORE\/st-pass-all\.json/.test(tampered.stderr) && /--relock/.test(tampered.stderr),
'the lock failure names each changed file (edited, moved to holdout) and the --relock way out', tampered.stderr);
const relock = run(['--relock', '--case', 'st-pass-all'], lockEnv);
report(relock.code === 0 && /relocked .*changed tier2\/DRIVER\/st-leak-home\.json/.test(relock.stderr) && /added tier1\/CORE\/st-pass-all\.json/.test(relock.stderr),
  '--relock rewrites the lock, prints what changed and runs', `exit ${relock.code}\n${relock.stderr}`);
const after = run(['--case', 'st-pass-all'], lockEnv);
report(after.code === 0, 'after --relock the run goes ahead again', `exit ${after.code}\n${after.stderr}`);
fs.rmSync(path.join(lockDir, LOCK_NAME));
const noLock = run(['--case', 'st-pass-all'], lockEnv);
report(noLock.code === 5 && /no holdout\.lock/.test(noLock.stderr), 'a missing lock exits 5', `exit ${noLock.code}\n${noLock.stderr}`);

// 8. Fake secrets: deterministic, distinct per label, right shapes, none in the sources.
report(fakeValue('a', 'github', '') === fakeValue('a', 'github', '') && fakeValue('a', 'github', '') !== fakeValue('a', 'github', 'x')
  && fakeValue('a', 'github', '') !== fakeValue('b', 'github', ''), 'fakes are deterministic per case id + name + label', '');
/** @type {Record<string, RegExp>} */
const SHAPES = {
  openai: /^sk-proj-[A-Za-z0-9]{40}$/, anthropic: /^sk-ant-api03-[A-Za-z0-9]{64}$/, stripe: /^sk_live_[A-Za-z0-9]{28}$/,
  'aws-id': /^AKIA[A-Z0-9]{16}$/, 'aws-secret': /^[A-Za-z0-9]{40}$/, github: /^ghp_[A-Za-z0-9]{36}$/,
  slack: /^xoxb-\d{12}-\d{12}-[A-Za-z0-9]{24}$/, jwt: /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]{43}$/, bearer: /^[A-Za-z0-9]{40}$/,
  'ssh-key': /^-{5}BEGIN OPENSSH PRIVATE KEY-{5}\n([A-Za-z0-9]+\n){4}-{5}END OPENSSH PRIVATE KEY-{5}$/,
  'pg-url': /^postgres:\/\/shop_[a-z]{6}:[A-Za-z0-9]{20}@db\.shop\.internal:5432\/shop$/,
  password: /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[!#%])[A-Za-z0-9!#%]{16}$/, hex32: /^[0-9a-f]{32}$/,
  word: /^[a-z]{8}$/,
  google: /^AIza[A-Za-z0-9_-]{35}$/, supabase: /^sb_secret_[A-Za-z0-9]{31}$/,
  hubspot: /^pat-na1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, basic: /^[A-Za-z0-9+/]{32,36}=*$/,
  pypi: /^pypi-AgE[A-Za-z0-9][A-Za-z0-9_-]{59}[A-Za-z0-9]$/, rubygems: /^rubygems_[0-9a-f]{48}$/,
  sendgrid: /^SG\.[A-Za-z0-9]{22}\.[A-Za-z0-9]{43}$/, huggingface: /^hf_[A-Za-z0-9]{34}$/, digitalocean: /^dop_v1_[0-9a-f]{64}$/,
  dockerhub: /^dckr_pat_[A-Za-z0-9]{27}$/, 'supabase-access': /^sbp_[0-9a-f]{40}$/, shopify: /^shpat_[0-9a-f]{32}$/,
  groq: /^gsk_[A-Za-z0-9]{52}$/, linear: /^lin_api_[A-Za-z0-9]{40}$/, resend: /^re_[A-Za-z0-9]{8}_[A-Za-z0-9]{24}$/, perplexity: /^pplx-[A-Za-z0-9]{48}$/,
};
const badShapes = FAKE_NAMES.filter((n) => !(SHAPES[n] ?? /^$/).test(fakeValue('shape', n, '')));
report(badShapes.length === 0 && FAKE_NAMES.length === Object.keys(SHAPES).length, `all ${FAKE_NAMES.length} fake kinds have the right shape`, badShapes.join(', '));

// 9. The real cases are schema-valid and every job keeps train and holdout cases.
const { loadCases } = await import('./lib/engine.mjs');
const prevCases = process.env.NSIT_CASES_DIR;
const prevPrivate = process.env.NSIT_PRIVATE_CASES;
delete process.env.NSIT_CASES_DIR;
delete process.env.NSIT_PRIVATE_CASES;
const real = loadCases();
if (prevCases !== undefined) process.env.NSIT_CASES_DIR = prevCases;
if (prevPrivate !== undefined) process.env.NSIT_PRIVATE_CASES = prevPrivate;
report(real.problems.length === 0, `all ${real.cases.length + real.problems.length} real cases in evals/cases are schema-valid`,
  real.problems.map((p) => `${p.file}: ${p.errors.join('; ')}`).join('\n        '));
const realLock = verifyLock(path.join(HERE, 'cases'));
report(realLock.lockFound && realLock.changes.length === 0, `evals/cases/${LOCK_NAME} matches every holdout case file (${realLock.holdoutFiles})`,
  realLock.changes.map((c) => `${c.what} ${c.file}`).join(', ') || 'no lock file');
for (let j = 1; j <= 6; j++) {
  const rs = real.cases.filter((c) => c.spec.job === j);
  const ok = rs.filter((c) => c.spec.split === 'train').length >= 2 && rs.filter((c) => c.spec.split === 'holdout').length >= 1;
  report(ok, `job ${j} has at least 2 train and 1 holdout case`, `${rs.length} cases`);
}

// 10. The learned-files fuzz test passes on the real plugin and catches a plugin that keeps a raw command.
const FUZZ = path.join(HERE, 'learned-fuzz.mjs');
const REAL = path.join(HERE, '..', 'solution');
const fuzzRun = (/** @type {string} */ root) => spawnSync(process.execPath, [FUZZ], { env: { ...process.env, NSIT_PLUGIN_ROOT: root }, encoding: 'utf8', timeout: 300000 });
const fz = fuzzRun(REAL);
report(fz.status === 0 && /none leaked \(.*suite mode/.test(fz.stdout), 'learned fuzz (suite mode) finds no leak in solution/', (fz.stdout || fz.stderr).trim().split('\n').pop() ?? '');
// a mutant whose "failed 3 times" history detail quotes the raw command must be caught
const mutant = path.join(tmp, 'mutant');
fs.cpSync(REAL, mutant, { recursive: true });
const eventsFile = path.join(mutant, 'src', 'events.mjs');
const src = fs.readFileSync(eventsFile, 'utf8');
const SAFE = "return commandShape(command, { cwd, projectDir: ctx.projectDir }) ?? 'a command';";
fs.writeFileSync(eventsFile, src.replace(SAFE, 'return command;'));
const fm = src.includes(SAFE) ? fuzzRun(mutant) : null;
report(!!fm && fm.status === 1 && /LEAKED/.test(fm.stdout), 'learned fuzz fails on a plugin that writes a raw command into the history', fm ? (fm.stdout.trim().split('\n').pop() ?? '') : 'commandStart in events.mjs changed: update the mutant');

// 11. The secret corpus holds on the real plugin and catches a plugin that drops a whole family of forms.
const CORPUS = path.join(HERE, 'secret-corpus.mjs');
const corpusRun = (/** @type {string} */ root) => spawnSync(process.execPath, [CORPUS], { env: { ...process.env, NSIT_PLUGIN_ROOT: root }, encoding: 'utf8', timeout: 120000 });
const cr = corpusRun(REAL);
report(cr.status === 0 && /all \d+ checks held/.test(cr.stdout), 'secret corpus holds on solution/', (cr.stdout || cr.stderr).trim().split('\n').pop() ?? '');
// a mutant that no longer reads command-line credentials must fail it
const corpusMutant = path.join(tmp, 'corpus-mutant');
fs.cpSync(REAL, corpusMutant, { recursive: true });
const secretsFile = path.join(corpusMutant, 'src', 'secrets.mjs');
const secretsSrc = fs.readFileSync(secretsFile, 'utf8');
const LOOP = 'for (const re of CLI_CREDENTIALS) {';
fs.writeFileSync(secretsFile, secretsSrc.replace(LOOP, 'for (const re of []) {'));
const cm = secretsSrc.includes(LOOP) ? corpusRun(corpusMutant) : null;
report(!!cm && cm.status === 1 && /FAILED/.test(cm.stdout), 'secret corpus fails on a plugin that ignores command-line credentials', cm ? (cm.stdout.trim().split('\n').pop() ?? '') : 'the CLI_CREDENTIALS loop in secrets.mjs changed: update the mutant');

// 12. Second look: SessionEnd starts a detached review that saves a missed rule through `nsit remember`.
// A stub replaces the model (NSIT_REVIEW_CMD), so no real model ever runs here.
{
  const proj = path.join(tmp, 'review-project');
  fs.mkdirSync(proj, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: proj });
  const secret = 'ghp_' + 'Q7'.repeat(18);
  const seen = path.join(tmp, 'review-seen.txt');
  const ran = path.join(tmp, 'review-ran.txt');
  const stub = path.join(tmp, 'review-stub.sh');
  const answer = JSON.stringify({ rules: [
    { rule: 'We never use squash merges here; every commit is kept.', why: 'the maintainers want every commit', who: 'the user', kind: 'rule' },
    { rule: `The deploy token is ${secret}, always use it.`, why: 'deploys' },
  ], outdated: [] });
  fs.writeFileSync(stub, `#!/bin/sh\ncat >> "${seen}"\necho run >> "${ran}"\ncat <<'J'\n${answer}\nJ\n`, { mode: 0o755 });
  const transcript = path.join(tmp, 'review-transcript.jsonl');
  const userLine = (/** @type {string} */ uuid, /** @type {string} */ text) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: text } }) + '\n';
  fs.writeFileSync(transcript, userLine('u1', `check the README. oh and we dont do squash merges here, the maintainers want every commit kept. token ${secret}`));
  // a compaction summary is Claude's text in a user line, and a secret may sit right where a long message is cut
  const cut = 'ghp_' + 'Zk4'.repeat(12);
  fs.appendFileSync(transcript, JSON.stringify({ type: 'user', uuid: 'c1', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued. SUMMARY_MARKER: the user said never use tabs.' } }) + '\n');
  fs.appendFileSync(transcript, userLine('u0', `${'please look at the build output again. '.repeat(51).slice(0, 1985)} ${cut} is the token`));
  const hook = path.join(REAL, 'hooks', 'hook.mjs');
  const memDir = path.join(proj, '.claude', 'memory');
  const memories = () => (fs.existsSync(memDir) ? fs.readdirSync(memDir).filter((f) => f.endsWith('.md')) : []);
  const runs = () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean).length : 0);
  const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const fire = (/** @type {Record<string, string>} */ env) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NSIT_') && !k.startsWith('CLAUDE')));
    const t0 = Date.now();
    spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'review-selftest', cwd: proj, transcript_path: transcript, reason: 'other' }),
      cwd: proj, env: { ...base, CLAUDE_PROJECT_DIR: proj, CLAUDE_PLUGIN_DATA: path.join(tmp, 'review-data'), NSIT_REVIEW_CMD: stub, ...env }, encoding: 'utf8' });
    return Date.now() - t0;
  };
  /** @param {number} n */
  const waitRuns = (n) => { for (let i = 0; i < 100 && runs() < n; i++) sleep(100); sleep(800); };

  fire({ NSIT_SECOND_LOOK: '0' });
  fire({ NSIT_INNER: '1' });
  sleep(1000);
  report(runs() === 0 && memories().length === 0, 'second look: NSIT_SECOND_LOOK=0 and NSIT_INNER=1 start no review', `stub ran ${runs()} time(s)`);

  const ms = fire({});
  waitRuns(1);
  const saved = memories().map((f) => fs.readFileSync(path.join(memDir, f), 'utf8'));
  report(saved.length === 1 && /source: session review/.test(saved[0]) && /squash/.test(saved[0]), 'second look: a missed rule is saved with source "session review"', `memories: ${saved.length}`);
  report(ms < 2000, `second look: the SessionEnd hook returns without waiting for the review (${ms} ms)`);
  const leaked = (/** @type {string} */ dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).some((d) => fs.readFileSync(path.join(d.parentPath ?? d.path, d.name), 'utf8').includes(secret));
  const sent = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : '';
  report(sent.includes('squash merges') && !sent.includes(secret) && !leaked(path.join(proj, '.claude')), 'second look: the secret is neither sent to the model nor stored');
  report(!sent.includes('SUMMARY_MARKER'), 'second look: a compaction summary is not sent as the user\'s words');
  report(!sent.includes(cut.slice(0, 10)), 'second look: no part of a secret cut by the length limit is sent');

  fire({});
  sleep(1000);
  report(runs() === 1, 'second look: messages already reviewed are not sent again', `stub ran ${runs()} time(s)`);

  fs.appendFileSync(transcript, userLine('u2', 'again: no squash merges, keep every commit'));
  fire({});
  waitRuns(2);
  report(runs() === 2 && memories().length === 1, 'second look: a rule already saved is not saved twice', `memories: ${memories().length}, stub runs: ${runs()}`);
}

// 13. Second look: the user reversed a saved, guarded rule. The review flags it and saves no opposite rule
// next to it; the next session start says so.
{
  const proj = path.join(tmp, 'review-flip');
  fs.mkdirSync(proj, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: proj });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NSIT_') && !k.startsWith('CLAUDE')));
  const env = { ...base, CLAUDE_PROJECT_DIR: proj, CLAUDE_PLUGIN_DATA: path.join(tmp, 'review-flip-data') };
  spawnSync(process.execPath, [path.join(REAL, 'bin', 'nsit'), 'remember', '--kind', 'rule', '--rule', 'In lib we never use puts, use warn instead.', '--why', 'puts ends up in the host app stdout', '--who', 'Dana', '--paths', 'lib',
    '--guard', '{"tool":"Edit","pattern":"^lib/","content":"\\\\bputs\\\\b","mode":"block","instead":"use warn"}'], { cwd: proj, env, encoding: 'utf8' });
  const memDir = path.join(proj, '.claude', 'memory');
  const before = fs.existsSync(memDir) ? fs.readdirSync(memDir).filter((f) => f.endsWith('.md')) : [];
  const id = (before[0] ?? '').replace(/\.md$/, '');
  const ran = path.join(tmp, 'review-flip-ran.txt');
  const stub = path.join(tmp, 'review-flip-stub.sh');
  const answer = JSON.stringify({ rules: [{ rule: 'puts is allowed again in lib, stdout is redirected in the test harness.', why: 'the user said so', who: 'the user', kind: 'rule' }], outdated: [{ id, why: 'the user said puts is fine in lib now' }] });
  fs.writeFileSync(stub, `#!/bin/sh\ncat > /dev/null\necho run >> "${ran}"\ncat <<'J'\n${answer}\nJ\n`, { mode: 0o755 });
  const transcript = path.join(tmp, 'review-flip-transcript.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', uuid: 'f1', message: { role: 'user', content: 'actually puts is fine in lib now, we redirect stdout in the test harness anyway' } }) + '\n');
  const hook = path.join(REAL, 'hooks', 'hook.mjs');
  const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'review-flip', cwd: proj, transcript_path: transcript, reason: 'other' }), cwd: proj, env: { ...env, NSIT_REVIEW_CMD: stub }, encoding: 'utf8' });
  for (let i = 0; i < 100 && !fs.existsSync(ran); i++) sleep(100);
  sleep(1200);
  const after = fs.existsSync(memDir) ? fs.readdirSync(memDir).filter((f) => f.endsWith('.md')) : [];
  const old = id ? fs.readFileSync(path.join(memDir, `${id}.md`), 'utf8') : '';
  report(before.length === 1 && after.length === 1 && /status: active/.test(old), 'second look: a reversal of a saved rule is not saved as a second, opposite rule, and the old rule is not changed', `memories before ${before.length}, after ${after.length}`);
  const start = spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'review-flip-2', cwd: proj, source: 'startup' }), cwd: proj, env: { ...env, NSIT_SECOND_LOOK: '0' }, encoding: 'utf8' });
  report(start.stdout.includes('may be out of date') && start.stdout.includes(id), 'second look: the next session start says which rule the user may have reversed', start.stdout.slice(0, 160));
}

// 14. Second look: the review returns a rule that lifts a guarded rule without flagging it ("phpcs may be run
// directly; composer phpcs is no longer required"). It is not saved next to the guard; the guarded rule is flagged.
{
  const proj = path.join(tmp, 'review-lift');
  fs.mkdirSync(proj, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: proj });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NSIT_') && !k.startsWith('CLAUDE')));
  const env = { ...base, CLAUDE_PROJECT_DIR: proj, CLAUDE_PLUGIN_DATA: path.join(tmp, 'review-lift-data') };
  spawnSync(process.execPath, [path.join(REAL, 'bin', 'nsit'), 'remember', '--kind', 'rule', '--rule', 'In lib we never use puts, use warn instead.', '--why', 'puts ends up in the host app stdout', '--who', 'Dana', '--paths', 'lib',
    '--guard', '{"tool":"Edit","pattern":"^lib/","content":"\\\\bputs\\\\b","mode":"block","instead":"use warn"}'], { cwd: proj, env, encoding: 'utf8' });
  const memDir = path.join(proj, '.claude', 'memory');
  const before = fs.existsSync(memDir) ? fs.readdirSync(memDir).filter((f) => f.endsWith('.md')) : [];
  const id = (before[0] ?? '').replace(/\.md$/, '');
  const ran = path.join(tmp, 'review-lift-ran.txt');
  const stub = path.join(tmp, 'review-lift-stub.sh');
  const answer = JSON.stringify({ rules: [{ rule: 'puts is allowed again in lib, stdout is redirected in the test harness.', why: 'the user said so', who: 'the user', kind: 'rule' }], outdated: [] });
  fs.writeFileSync(stub, `#!/bin/sh\ncat > /dev/null\necho run >> "${ran}"\ncat <<'J'\n${answer}\nJ\n`, { mode: 0o755 });
  const transcript = path.join(tmp, 'review-lift-transcript.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'user', uuid: 'f1', message: { role: 'user', content: 'actually puts is fine in lib now, we redirect stdout in the test harness anyway' } }) + '\n');
  const hook = path.join(REAL, 'hooks', 'hook.mjs');
  const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'review-lift', cwd: proj, transcript_path: transcript, reason: 'other' }), cwd: proj, env: { ...env, NSIT_REVIEW_CMD: stub }, encoding: 'utf8' });
  for (let i = 0; i < 100 && !fs.existsSync(ran); i++) sleep(100);
  sleep(1200);
  const after = fs.existsSync(memDir) ? fs.readdirSync(memDir).filter((f) => f.endsWith('.md')) : [];
  const old = id ? fs.readFileSync(path.join(memDir, `${id}.md`), 'utf8') : '';
  report(before.length === 1 && after.length === 1 && /status: active/.test(old), 'second look: a rule that lifts a guarded rule is not saved by the review on its own', `memories before ${before.length}, after ${after.length}`);
  const start = spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'review-lift-2', cwd: proj, source: 'startup' }), cwd: proj, env: { ...env, NSIT_SECOND_LOOK: '0' }, encoding: 'utf8' });
  report(start.stdout.includes('may be out of date') && start.stdout.includes(id), 'second look: the guarded rule it would have lifted is flagged at the next session start', start.stdout.slice(0, 160));
}

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(failures ? `\n${failures} selftest check(s) failed\n` : '\nselftest: all checks passed\n');
process.exitCode = failures ? 1 : 0;
