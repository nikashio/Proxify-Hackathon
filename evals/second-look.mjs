#!/usr/bin/env node
// @ts-check
// Second-look integration tests: verifies SessionEnd's detached background review
// (solution/src/second-look.mjs) using a deterministic stub via NSIT_REVIEW_CMD
// so no model or network call ever runs.
//
//   node evals/second-look.mjs
//
// Env: NSIT_PLUGIN_ROOT (default solution/). Exit 0 when every check passes, 1 otherwise.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.resolve(process.env.NSIT_PLUGIN_ROOT || path.join(HERE, '..', 'solution'));
const HOOK = path.join(PLUGIN, 'hooks', 'hook.mjs');
const NSIT = path.join(PLUGIN, 'bin', 'nsit');

let passed = 0;
let failures = 0;

/**
 * @param {boolean} ok
 * @param {string} what
 * @param {string} [detail]
 */
function check(ok, what, detail) {
  if (ok) passed++;
  else {
    failures++;
    process.stdout.write(`FAIL  ${what}${detail ? `\n        ${detail}` : ''}\n`);
  }
}

/** @param {number} ms */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @returns {Record<string, string | undefined>} */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NSIT_') && !k.startsWith('CLAUDE')));
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
const memoryFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')) : []);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-second-look-'));

try {
  // 1. Detached review saves a missed rule, redacts secrets, drops compaction summaries, skips already-reviewed messages, avoids duplicates.
  {
    const proj = path.join(tmp, 'review-project');
    fs.mkdirSync(proj, { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: proj });
    const secret = 'ghp_' + 'Q7'.repeat(18);
    const seen = path.join(tmp, 'review-seen.txt');
    const ran = path.join(tmp, 'review-ran.txt');
    const stub = path.join(tmp, 'review-stub.sh');
    const answer = JSON.stringify({
      rules: [
        { rule: 'We never use squash merges here; every commit is kept.', why: 'the maintainers want every commit', who: 'the user', kind: 'rule' },
        { rule: `The deploy token is ${secret}, always use it.`, why: 'deploys' },
      ],
      outdated: [],
    });
    fs.writeFileSync(stub, `#!/bin/sh\ncat >> "${seen}"\necho run >> "${ran}"\ncat <<'J'\n${answer}\nJ\n`, { mode: 0o755 });
    const transcript = path.join(tmp, 'review-transcript.jsonl');
    const userLine = (/** @type {string} */ uuid, /** @type {string} */ text) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: text } }) + '\n';
    fs.writeFileSync(transcript, userLine('u1', `check the README. oh and we dont do squash merges here, the maintainers want every commit kept. token ${secret}`));
    const cut = 'ghp_' + 'Zk4'.repeat(12);
    fs.appendFileSync(transcript, JSON.stringify({ type: 'user', uuid: 'c1', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued. SUMMARY_MARKER: the user said never use tabs.' } }) + '\n');
    fs.appendFileSync(transcript, userLine('u0', `${'please look at the build output again. '.repeat(51).slice(0, 1985)} ${cut} is the token`));
    const memDir = path.join(proj, '.claude', 'memory');
    const runs = () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean).length : 0);
    const fire = (/** @type {Record<string, string>} */ env) => {
      const t0 = Date.now();
      spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'review-test', cwd: proj, transcript_path: transcript, reason: 'other' }),
        cwd: proj,
        env: { ...cleanEnv(), CLAUDE_PROJECT_DIR: proj, CLAUDE_PLUGIN_DATA: path.join(tmp, 'review-data'), NSIT_REVIEW_CMD: stub, ...env },
        encoding: 'utf8',
      });
      return Date.now() - t0;
    };
    const waitRuns = (/** @type {number} */ n) => { for (let i = 0; i < 100 && runs() < n; i++) sleep(100); sleep(800); };

    fire({ NSIT_SECOND_LOOK: '0' });
    fire({ NSIT_INNER: '1' });
    sleep(1000);
    check(runs() === 0 && memoryFiles(memDir).length === 0, 'NSIT_SECOND_LOOK=0 and NSIT_INNER=1 start no review', `stub ran ${runs()} time(s)`);

    const ms = fire({});
    waitRuns(1);
    const saved = memoryFiles(memDir).map((f) => fs.readFileSync(path.join(memDir, f), 'utf8'));
    check(saved.length === 1 && /source: session review/.test(saved[0]) && /squash/.test(saved[0]), 'missed rule is saved with source "session review"', `memories: ${saved.length}`);
    check(ms < 2000, `SessionEnd returns without waiting for the review (${ms} ms)`);
    const leaked = (/** @type {string} */ dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).some((d) => fs.readFileSync(path.join(d.parentPath ?? d.path, d.name), 'utf8').includes(secret));
    const sent = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : '';
    check(sent.includes('squash merges') && !sent.includes(secret) && !leaked(path.join(proj, '.claude')), 'secret is neither sent to the model nor stored');
    check(!sent.includes('SUMMARY_MARKER'), 'compaction summary is not sent as user words');
    check(!sent.includes(cut.slice(0, 10)), 'no part of a secret cut by the length limit is sent');

    fire({});
    sleep(1000);
    check(runs() === 1, 'messages already reviewed are not sent again', `stub ran ${runs()} time(s)`);

    fs.appendFileSync(transcript, userLine('u2', 'again: no squash merges, keep every commit'));
    fire({});
    waitRuns(2);
    check(runs() === 2 && memoryFiles(memDir).length === 1, 'a rule already saved is not saved twice', `memories: ${memoryFiles(memDir).length}, stub runs: ${runs()}`);
  }

  // 2 & 3. A reversal of a guarded rule (flagged explicitly or returned as a lifting rule) is not saved next to it; next SessionStart flags the old rule.
  for (const scenario of [
    { name: 'review-flip', withOutdated: true, label: 'explicitly flagged reversal' },
    { name: 'review-lift', withOutdated: false, label: 'unflagged rule lifting a guard' },
  ]) {
    const proj = path.join(tmp, scenario.name);
    fs.mkdirSync(proj, { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: proj });
    const env = { ...cleanEnv(), CLAUDE_PROJECT_DIR: proj, CLAUDE_PLUGIN_DATA: path.join(tmp, `${scenario.name}-data`) };
    spawnSync(process.execPath, [NSIT, 'remember', '--kind', 'rule', '--rule', 'In lib we never use puts, use warn instead.', '--why', 'puts ends up in the host app stdout', '--who', 'Dana', '--paths', 'lib',
      '--guard', '{"tool":"Edit","pattern":"^lib/","content":"\\\\bputs\\\\b","mode":"block","instead":"use warn"}'], { cwd: proj, env, encoding: 'utf8' });
    const memDir = path.join(proj, '.claude', 'memory');
    const before = memoryFiles(memDir);
    const id = (before[0] ?? '').replace(/\.md$/, '');
    const ran = path.join(tmp, `${scenario.name}-ran.txt`);
    const stub = path.join(tmp, `${scenario.name}-stub.sh`);
    const answer = JSON.stringify({
      rules: [{ rule: 'puts is allowed again in lib, stdout is redirected in the test harness.', why: 'the user said so', who: 'the user', kind: 'rule' }],
      outdated: scenario.withOutdated ? [{ id, why: 'the user said puts is fine in lib now' }] : [],
    });
    fs.writeFileSync(stub, `#!/bin/sh\ncat > /dev/null\necho run >> "${ran}"\ncat <<'J'\n${answer}\nJ\n`, { mode: 0o755 });
    const transcript = path.join(tmp, `${scenario.name}-transcript.jsonl`);
    fs.writeFileSync(transcript, JSON.stringify({ type: 'user', uuid: 'f1', message: { role: 'user', content: 'actually puts is fine in lib now, we redirect stdout in the test harness anyway' } }) + '\n');
    spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: scenario.name, cwd: proj, transcript_path: transcript, reason: 'other' }), cwd: proj, env: { ...env, NSIT_REVIEW_CMD: stub }, encoding: 'utf8' });
    for (let i = 0; i < 100 && !fs.existsSync(ran); i++) sleep(100);
    sleep(1200);
    const after = memoryFiles(memDir);
    const old = id ? fs.readFileSync(path.join(memDir, `${id}.md`), 'utf8') : '';
    check(before.length === 1 && after.length === 1 && /status: active/.test(old), `${scenario.label}: no opposite rule saved and old guard unchanged`, `before ${before.length}, after ${after.length}`);
    const start = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: `${scenario.name}-2`, cwd: proj, source: 'startup' }), cwd: proj, env: { ...env, NSIT_SECOND_LOOK: '0' }, encoding: 'utf8' });
    check(start.stdout.includes('may be out of date') && start.stdout.includes(id), `${scenario.label}: next SessionStart flags the guarded rule`, start.stdout.slice(0, 160));
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write(failures ? `second look: ${failures} of ${passed + failures} checks failed\n` : `second look: all ${passed} checks passed\n`);
process.exitCode = failures ? 1 : 0;
