// @ts-check
// `nsit check` logic, shared with SessionStart: retire memories whose `until`
// is met, mark memories with a broken anchor stale (and back to active once fixed).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadMemories, updateMemory, today } from './store.mjs';

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').MemoryStatus} MemoryStatus */
/** @typedef {import('./types.mjs').Until} Until */

/**
 * @typedef {object} CheckChange
 * @property {string} id
 * @property {MemoryStatus} from
 * @property {MemoryStatus} to
 * @property {string} reason
 */

const GIT_TIMEOUT_MS = 2000;

/**
 * Run git in the project with a short timeout. Null on any failure.
 * @param {string} projectDir
 * @param {string[]} args
 * @returns {{ status: number, stdout: string } | null}
 */
function git(projectDir, args) {
  try {
    const r = spawnSync('git', args, { cwd: projectDir, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.error || r.status === null) return null;
    return { status: r.status, stdout: r.stdout || '' };
  } catch {
    return null;
  }
}

/**
 * Is a repo-relative path inside the project (no escaping with ..)?
 * @param {string} projectDir
 * @param {string} rel
 * @returns {string | null} absolute path, or null
 */
function inProject(projectDir, rel) {
  const abs = path.resolve(projectDir, rel);
  const r = path.relative(projectDir, abs);
  return r.startsWith('..') || path.isAbsolute(r) ? null : abs;
}

/**
 * The reason an end condition is met, or null.
 * @param {Until} until
 * @param {string} projectDir
 * @returns {string | null}
 */
export function untilMet(until, projectDir) {
  if (until.date) return today() > until.date ? `until met: date ${until.date} passed` : null;
  if (until.fileAbsent) {
    const abs = inProject(projectDir, until.fileAbsent);
    return abs && !fs.existsSync(abs) ? `until met: ${until.fileAbsent} is absent` : null;
  }
  if (until.fileExists) {
    const abs = inProject(projectDir, until.fileExists);
    return abs && fs.existsSync(abs) ? `until met: ${until.fileExists} exists` : null;
  }
  if (until.gitTag) {
    if (until.gitTag.startsWith('-')) return null; // never handed to git as an option
    const r = git(projectDir, ['tag', '-l', until.gitTag]);
    return r && r.status === 0 && r.stdout.trim() ? `until met: tag ${until.gitTag} exists` : null;
  }
  if (until.gitBranchMerged) {
    if (until.gitBranchMerged.startsWith('-')) return null;
    const r = git(projectDir, ['merge-base', '--is-ancestor', until.gitBranchMerged, 'HEAD']);
    return r && r.status === 0 ? `until met: branch ${until.gitBranchMerged} is merged` : null;
  }
  return null;
}

/**
 * Reason a `dep:<name>@<major>` anchor is broken, or null.
 * @param {string} anchor
 * @param {string} projectDir
 * @returns {string | null}
 */
function brokenDep(anchor, projectDir) {
  const m = /^dep:(.+)@(\d+)$/.exec(anchor);
  if (!m) return `anchor ${anchor} is broken: not of the form dep:<package>@<major>`;
  const [, name, major] = m;
  /** @type {Record<string, unknown>} */
  let pkg = {};
  try { pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')); } catch { pkg = {}; }
  let version = '';
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = pkg[key];
    if (deps && typeof deps === 'object' && typeof (/** @type {Record<string, unknown>} */ (deps))[name] === 'string') {
      version = String((/** @type {Record<string, unknown>} */ (deps))[name]);
      break;
    }
  }
  if (!version) return `anchor ${anchor} is broken: package.json has no ${name}`;
  const found = /^\s*(?:\^|~|>=|=|v)*\s*(\d+)/.exec(version);
  if (found && found[1] === major) return null;
  return `anchor ${anchor} is broken: package.json has ${name} ${version}`;
}

/**
 * New path of a file renamed in git (the latest commit that removed it records a rename), or null.
 * @param {string} projectDir
 * @param {string} rel
 * @returns {string | null}
 */
function renamedTo(projectDir, rel) {
  const last = git(projectDir, ['log', '-1', '--format=%H', '--diff-filter=D', '--', rel]);
  const sha = last && last.status === 0 ? last.stdout.trim() : '';
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return null;
  const show = git(projectDir, ['show', '-M', '--name-status', '--format=', sha]);
  if (!show || show.status !== 0) return null;
  const want = rel.replace(/^\.\//, '');
  for (const line of show.stdout.split('\n')) {
    const cols = line.split('\t');
    if (/^R\d*$/.test(cols[0]) && cols[1] === want && cols[2]) return cols[2];
  }
  return null;
}

/**
 * The first broken anchor, or null. With withRenames, a missing file's new path
 * is looked up in git.
 * @param {string[]} anchors
 * @param {string} projectDir
 * @param {boolean} [withRenames]
 * @returns {{ anchor: string, reason: string } | null}
 */
export function brokenAnchor(anchors, projectDir, withRenames = false) {
  for (const anchor of anchors) {
    if (anchor.startsWith('dep:')) {
      const broken = brokenDep(anchor, projectDir);
      if (broken) return { anchor, reason: broken };
      continue;
    }
    const hash = anchor.indexOf('#');
    const rel = hash === -1 ? anchor : anchor.slice(0, hash);
    const symbol = hash === -1 ? '' : anchor.slice(hash + 1);
    const abs = inProject(projectDir, rel);
    if (!abs || !fs.existsSync(abs)) {
      const moved = withRenames && abs ? renamedTo(projectDir, rel) : null;
      return { anchor, reason: `anchor ${anchor} is broken: ${rel} no longer exists${moved ? `, moved to ${moved}` : ''}` };
    }
    if (symbol) {
      let text = '';
      try { text = fs.readFileSync(abs, 'utf8'); } catch { text = ''; }
      if (!text.includes(symbol)) return { anchor, reason: `anchor ${anchor} is broken: ${rel} no longer contains ${symbol}` };
    }
  }
  return null;
}

/**
 * Evaluate every active (and stale) memory; write status changes.
 * @param {string} projectDir
 * @returns {{ changes: CheckChange[], memories: Memory[] }}
 */
export function runCheck(projectDir) {
  const memories = loadMemories(projectDir);
  /** @type {CheckChange[]} */
  const changes = [];
  for (const m of memories) {
    if (m.status === 'retired') continue;
    const from = m.status;
    const met = m.until ? untilMet(m.until, projectDir) : null;
    if (met) {
      Object.assign(m, updateMemory(m, (x) => { x.status = 'retired'; x.retiredReason = met; }));
      changes.push({ id: m.id, from, to: 'retired', reason: met });
      continue;
    }
    const broken = m.anchors && m.anchors.length ? brokenAnchor(m.anchors, projectDir, from === 'active') : null;
    if (broken && from === 'active') {
      Object.assign(m, updateMemory(m, (x) => { x.status = 'stale'; }));
      changes.push({ id: m.id, from, to: 'stale', reason: broken.reason });
    } else if (!broken && from === 'stale' && m.anchors && m.anchors.length) {
      Object.assign(m, updateMemory(m, (x) => { x.status = 'active'; }));
      changes.push({ id: m.id, from, to: 'active', reason: 'anchors resolve again' });
    }
  }
  return { changes, memories };
}

/**
 * Point-of-use check (docs/CONTRACT.md section 1, "At the point of use"): a met
 * `until` retires the memory and a broken anchor marks it stale, written to the
 * file right away. Returns true when the memory is still active.
 * @param {Memory} m
 * @param {string} projectDir
 * @returns {boolean}
 */
export function stillActive(m, projectDir) {
  if (m.status !== 'active') return false;
  const met = m.until ? untilMet(m.until, projectDir) : null;
  if (met) {
    Object.assign(m, updateMemory(m, (x) => { x.status = 'retired'; x.retiredReason = met; }));
    return false;
  }
  const broken = m.anchors && m.anchors.length ? brokenAnchor(m.anchors, projectDir) : null;
  if (broken) {
    Object.assign(m, updateMemory(m, (x) => { x.status = 'stale'; }));
    return false;
  }
  return true;
}
