// @ts-check
// Holdout lock: `holdout.lock` in a case folder holds the sha256 of every case file that
// carries a holdout case. The runner refuses to run (exit 5) when a holdout file changed,
// appeared or left the holdout since the lock was written, unless it is run with --relock.
// A holdout case is only a check that a change generalises while nobody edits it next to
// the plugin change it is meant to judge.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LOCK_NAME = 'holdout.lock';

const HEADER = [
  '# sha256 of every case file that holds a holdout case, relative to this folder.',
  '# Checked by evals/runner.mjs before every run; it exits 5 when one changed.',
  '# Rewrite only on purpose (a new holdout case, a fixed typo): node evals/runner.mjs --relock',
];

/**
 * @typedef {object} LockChange
 * @property {string} file                         relative to the case folder, `/` separated
 * @property {'changed' | 'added' | 'removed'} what added: a new holdout file or a case moved to holdout; removed: deleted or moved to train
 */

/**
 * @param {string} dir
 * @returns {string[]}
 */
function jsonFiles(dir) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...jsonFiles(p));
    else if (e.isFile() && e.name.endsWith('.json')) out.push(p);
  }
  return out;
}

/**
 * @param {Buffer} buf
 * @returns {boolean}
 */
function holdsHoldout(buf) {
  try {
    const v = JSON.parse(buf.toString('utf8'));
    return (Array.isArray(v) ? v : [v]).some((c) => c && typeof c === 'object' && c.split === 'holdout');
  } catch {
    return false;
  }
}

/**
 * The lock as it would be written now: relative path -> sha256 of every file holding a holdout case.
 * @param {string} casesDir
 * @returns {Map<string, string>}
 */
export function currentHashes(casesDir) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const file of jsonFiles(casesDir).sort()) {
    const buf = fs.readFileSync(file);
    if (!holdsHoldout(buf)) continue;
    out.set(path.relative(casesDir, file).split(path.sep).join('/'), crypto.createHash('sha256').update(buf).digest('hex'));
  }
  return out;
}

/**
 * @param {string} casesDir
 * @returns {Map<string, string> | null}  null when there is no lock file
 */
export function readLock(casesDir) {
  const file = path.join(casesDir, LOCK_NAME);
  if (!fs.existsSync(file)) return null;
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line.trim());
    if (m) out.set(m[2], m[1]);
  }
  return out;
}

/**
 * Compare the lock with the case folder. With a lock file missing, every holdout file counts as added.
 * @param {string} casesDir
 * @returns {{ lockFound: boolean, changes: LockChange[], holdoutFiles: number }}
 */
export function verifyLock(casesDir) {
  const now = currentHashes(casesDir);
  const lock = readLock(casesDir);
  /** @type {LockChange[]} */
  const changes = [];
  for (const [file, hash] of now) {
    const was = lock?.get(file);
    if (was === undefined) changes.push({ file, what: 'added' });
    else if (was !== hash) changes.push({ file, what: 'changed' });
  }
  for (const file of lock?.keys() ?? []) if (!now.has(file)) changes.push({ file, what: 'removed' });
  changes.sort((a, b) => a.file.localeCompare(b.file));
  return { lockFound: lock !== null, changes, holdoutFiles: now.size };
}

/**
 * Write the lock for the case folder as it is now. Returns what changed against the old lock.
 * @param {string} casesDir
 * @returns {LockChange[]}
 */
export function writeLock(casesDir) {
  const { changes } = verifyLock(casesDir);
  const now = currentHashes(casesDir);
  const lines = [...HEADER, ...[...now].map(([file, hash]) => `${hash}  ${file}`)];
  fs.writeFileSync(path.join(casesDir, LOCK_NAME), lines.join('\n') + '\n');
  return changes;
}
