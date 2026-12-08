// @ts-check
// `nsit check` logic, shared with SessionStart: retire memories whose `until`
// is met, mark memories with a broken anchor stale (and back to active once fixed).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadMemories, updateMemory, today } from './store.mjs';
import { brokenDep } from './deps.mjs';
import { escapeRegExp } from './text.mjs';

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

/** @type {Map<string, 'merged' | 'open' | 'merged-deleted' | 'missing' | 'unknown'>} */
const branchCache = new Map();

/**
 * The refs a `gitBranchMerged` name has here (local, then origin), or null when git fails.
 * @param {string} projectDir
 * @param {string} name
 * @returns {string[] | null}
 */
function branchRefs(projectDir, name) {
  const refs = git(projectDir, ['for-each-ref', '--format=%(refname)', `refs/heads/${name}`, `refs/remotes/origin/${name}`]);
  if (!refs || refs.status !== 0) return null;
  return refs.stdout.split('\n').filter((r) => r === `refs/heads/${name}` || r === `refs/remotes/origin/${name}`);
}

/**
 * The baseline `nsit remember` records beside a `gitBranchMerged` end condition: the HEAD
 * commit at save time, when the branch exists then. Undefined otherwise.
 * @param {string} projectDir
 * @param {string} name
 * @returns {string | undefined}
 */
export function branchBase(projectDir, name) {
  if (name.startsWith('-') || !branchRefs(projectDir, name)?.length) return undefined;
  const head = git(projectDir, ['rev-parse', '--verify', '-q', 'HEAD']);
  const sha = head && head.status === 0 ? head.stdout.trim() : '';
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}

/**
 * Where a `gitBranchMerged` branch stands: merged into HEAD, still open, merged and
 * deleted (a merge commit subject names it), missing (exists nowhere, no merge found),
 * or unknown (no git, or a value starting with `-`, which is never handed to git).
 * An existing branch is merged only when HEAD is not on it, every ref of it (local and
 * origin) is an ancestor of HEAD, and it had work of its own: a ref with commits that were
 * not in `base` (HEAD when the memory was saved), or a merge commit in HEAD that merged it.
 * So a branch with no commits of its own yet is never merged.
 * @param {string} projectDir
 * @param {string} name
 * @param {string} [base]
 * @returns {'merged' | 'open' | 'merged-deleted' | 'missing' | 'unknown'}
 */
function branchState(projectDir, name, base) {
  const key = `${projectDir}\u0000${name}\u0000${base ?? ''}`;
  const cached = branchCache.get(key);
  if (cached) return cached;
  /** @type {'merged' | 'open' | 'merged-deleted' | 'missing' | 'unknown'} */
  let state = 'unknown';
  if (!name.startsWith('-')) {
    const refs = branchRefs(projectDir, name);
    if (refs && refs.length) state = existingBranchState(projectDir, name, refs, base);
    else if (refs) {
      const log = git(projectDir, ['log', '--merges', '--format=%s', 'HEAD']);
      const esc = escapeRegExp(name);
      const subject = new RegExp(`^(?:Merge branch '${esc}'(?: into .*)?|Merge pull request #\\d+ from [^/\\s]+/${esc})$`, 'm');
      state = log && log.status === 0 && subject.test(log.stdout) ? 'merged-deleted' : 'missing';
    }
  }
  branchCache.set(key, state);
  return state;
}

/**
 * @param {string} projectDir
 * @param {string} name
 * @param {string[]} refs existing refs of the branch
 * @param {string} [base]
 * @returns {'merged' | 'open'}
 */
function existingBranchState(projectDir, name, refs, base) {
  const head = git(projectDir, ['symbolic-ref', '-q', '--short', 'HEAD']);
  if (head && head.stdout.trim() === name) return 'open';
  const ancestor = (/** @type {string} */ a, /** @type {string} */ b) => git(projectDir, ['merge-base', '--is-ancestor', a, b])?.status === 0;
  if (!refs.every((ref) => ancestor(ref, 'HEAD'))) return 'open';
  if (base && refs.some((ref) => !ancestor(ref, base))) return 'merged';
  const tips = git(projectDir, ['rev-parse', ...refs]);
  const shas = tips && tips.status === 0 ? tips.stdout.split('\n').filter(Boolean) : [];
  const merges = git(projectDir, ['log', '--merges', '--format=%P', 'HEAD']);
  if (!shas.length || !merges || merges.status !== 0) return 'open';
  return merges.stdout.split('\n').some((line) => line.split(' ').slice(1).some((p) => shas.includes(p))) ? 'merged' : 'open';
}

/**
 * The branch a memory waits for when that branch exists nowhere and left no merge, or null.
 * @param {Memory} m
 * @param {string} projectDir
 * @returns {string | null}
 */
export function waitingBranch(m, projectDir) {
  const name = m.until?.gitBranchMerged;
  return name && m.status === 'active' && branchState(projectDir, name, m.until?.base) === 'missing' ? name : null;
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
    const b = branchState(projectDir, until.gitBranchMerged, until.base);
    if (b === 'merged') return `until met: branch ${until.gitBranchMerged} is merged`;
    if (b === 'merged-deleted') return `until met: branch ${until.gitBranchMerged} was merged and deleted`;
    return null;
  }
  return null;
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
 * Whether `check` may write a status change back to `m.file` on disk.
 * In a linked worktree, a shared memory loaded from the main checkout belongs to another
 * working tree: a branch-local file deletion must not dirty or retire main's copy.
 * @param {Memory} m
 * @param {string} projectDir
 * @returns {boolean}
 */
function mayWriteStatus(m, projectDir) {
  if (m.tier !== 'shared') return true;
  const root = path.resolve(projectDir);
  const file = path.resolve(m.file);
  return file === root || file.startsWith(root + path.sep);
}

/**
 * Apply a status update to `m`, writing to disk only when `m` belongs to `projectDir`.
 * @param {Memory} m
 * @param {string} projectDir
 * @param {(x: Memory) => void} change
 * @returns {void}
 */
function applyStatus(m, projectDir, change) {
  if (mayWriteStatus(m, projectDir)) Object.assign(m, updateMemory(m, change));
  else change(m);
}

/**
 * Evaluate every active (and stale) memory; write status changes.
 * @param {string} projectDir
 * @param {boolean} [withRenames] look up renamed files for the reason (nsit check; SessionStart does it only for the lines it shows)
 * @returns {{ changes: CheckChange[], memories: Memory[] }}
 */
export function runCheck(projectDir, withRenames = true) {
  const memories = loadMemories(projectDir);
  /** @type {CheckChange[]} */
  const changes = [];
  for (const m of memories) {
    if (m.status === 'retired') continue;
    const from = m.status;
    const met = m.until ? untilMet(m.until, projectDir) : null;
    if (met) {
      applyStatus(m, projectDir, (x) => { x.status = 'retired'; x.retiredReason = met; });
      changes.push({ id: m.id, from, to: 'retired', reason: met });
      continue;
    }
    const broken = m.anchors && m.anchors.length ? brokenAnchor(m.anchors, projectDir, withRenames && from === 'active') : null;
    if (broken && from === 'active') {
      applyStatus(m, projectDir, (x) => { x.status = 'stale'; });
      changes.push({ id: m.id, from, to: 'stale', reason: broken.reason });
    } else if (!broken && from === 'stale' && m.anchors && m.anchors.length) {
      applyStatus(m, projectDir, (x) => { x.status = 'active'; });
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
 * @param {(m: Memory, to: 'retired' | 'stale', reason: string) => void} [onChange] told about a status it wrote
 * @returns {boolean}
 */
export function stillActive(m, projectDir, onChange) {
  if (m.status !== 'active') return false;
  const met = m.until ? untilMet(m.until, projectDir) : null;
  if (met) {
    applyStatus(m, projectDir, (x) => { x.status = 'retired'; x.retiredReason = met; });
    onChange?.(m, 'retired', met);
    return false;
  }
  const broken = m.anchors && m.anchors.length ? brokenAnchor(m.anchors, projectDir) : null;
  if (broken) {
    applyStatus(m, projectDir, (x) => { x.status = 'stale'; });
    onChange?.(m, 'stale', broken.reason);
    return false;
  }
  return true;
}
