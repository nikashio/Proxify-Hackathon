// @ts-check
// First-run hint (docs/CONTRACT.md section 3, SessionStart): on the first `startup` in a
// project with no memory at all, say once what the plugin already does here, inferred from
// the repository with no question and no model call. Prohibitions in the instruction files
// are counted with rules-guard.mjs; the package manager comes from the lockfiles in the
// repository root only (never a tree walk). A manager with competing sibling tools gets one
// starter rule queued as a proposal (proposals.mjs), never saved as a memory.

import fs from 'node:fs';
import path from 'node:path';
import { tierPath, ensureLocalExcluded } from './store.mjs';
import { claudeMdGuards } from './rules-guard.mjs';
import { proposalId } from './proposals.mjs';
import { REVIEW_COMMAND } from './history.mjs';

/** @typedef {import('./history.mjs').Journal} Journal */

/** One-time marker in the local tier folder: once it exists the hint never comes again. */
export const FIRST_RUN_MARKER = 'first-run';

/**
 * Lockfile name to the manager it commits the repository to, grouped by ecosystem.
 * `siblings` are the tools of the same family that would write a different lockfile
 * (the families of lint.mjs); an ecosystem without siblings gets no starter rule.
 * @type {{ siblings: string[], locks: Record<string, string> }[]}
 */
const ECOSYSTEMS = [
  { siblings: ['npm', 'yarn', 'pnpm', 'bun'], locks: { 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'bun.lock': 'bun', 'bun.lockb': 'bun', 'package-lock.json': 'npm' } },
  { siblings: ['pip', 'poetry', 'uv', 'pipenv'], locks: { 'poetry.lock': 'poetry', 'uv.lock': 'uv', 'Pipfile.lock': 'pipenv' } },
  { siblings: [], locks: { 'Gemfile.lock': 'bundler' } },
  { siblings: [], locks: { 'Cargo.lock': 'cargo' } },
  { siblings: [], locks: { 'go.sum': 'go' } },
  { siblings: [], locks: { 'composer.lock': 'composer' } },
];

/**
 * @typedef {object} Starter
 * @property {string} id    proposal id of the text
 * @property {string} text  the starter rule
 * @property {string} file  the lockfile it was inferred from
 */

/**
 * Managers the repository root commits to: one per ecosystem whose lockfiles all name the
 * same manager (two competing lockfiles of one ecosystem infer nothing for it).
 * @param {Set<string>} names  file names in the repository root
 * @returns {{ manager: string, file: string, siblings: string[] }[]}
 */
export function inferManagers(names) {
  /** @type {{ manager: string, file: string, siblings: string[] }[]} */
  const out = [];
  for (const eco of ECOSYSTEMS) {
    const found = Object.keys(eco.locks).filter((f) => names.has(f));
    const managers = new Set(found.map((f) => eco.locks[f]));
    if (managers.size === 1) out.push({ manager: eco.locks[found[0]], file: found[0], siblings: eco.siblings });
  }
  return out;
}

/**
 * "pip, uv or pipenv"
 * @param {string[]} words
 * @returns {string}
 */
function orList(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
}

/**
 * Starter rules for the inferred managers that have competing sibling tools.
 * @param {Set<string>} names  file names in the repository root
 * @returns {Starter[]}
 */
export function starterRules(names) {
  return inferManagers(names)
    .filter((m) => m.siblings.includes(m.manager))
    .map((m) => {
      const text = `Use ${m.manager}, not ${orList(m.siblings.filter((s) => s !== m.manager))}: the lockfile is ${m.file}.`;
      return { id: proposalId(text), text, file: m.file };
    });
}

/**
 * Claim the one-time marker. False when it already exists or cannot be written (then the
 * hint is skipped rather than shown at every startup).
 * @param {string} projectDir
 * @returns {boolean}
 */
function claimMarker(projectDir) {
  try {
    const dir = tierPath(projectDir, 'local');
    const file = path.join(dir, FIRST_RUN_MARKER);
    if (fs.existsSync(file)) return false;
    fs.mkdirSync(dir, { recursive: true });
    ensureLocalExcluded(projectDir);
    fs.writeFileSync(file, `${new Date().toISOString()}\n`, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Where the watched rules come from: the one file, or how many files.
 * @param {string[]} whos  `<file>:<line>` of each watched rule
 * @returns {string}
 */
function ruleSource(whos) {
  const files = [...new Set(whos.map((w) => w.replace(/:\d+$/, '')))];
  return files.length === 1 ? files[0] : `${files.length} rule files`;
}

/**
 * Show the first-run hint once: notice parts on the journal, one `first-run` history entry,
 * and one `suggested` entry per starter rule (the proposal queue reads those). The caller
 * checks the trigger (source `startup`, no memory at all). Never throws.
 * @param {string} projectDir
 * @param {Journal} j
 * @returns {boolean} the hint was shown (the marker was claimed by this call)
 */
export function firstRunHint(projectDir, j) {
  try {
    if (!claimMarker(projectDir)) return false;
    const watched = claudeMdGuards(projectDir, []);
    /** @type {Set<string>} */
    let names = new Set();
    try { names = new Set(fs.readdirSync(projectDir)); } catch { /* unreadable root: nothing inferred */ }
    const starters = starterRules(names);
    /** @type {string[]} */
    const parts = [];
    if (watched.length) parts.push(`watching ${watched.length} rule${watched.length === 1 ? '' : 's'} from ${ruleSource(watched.map((m) => m.who))}`);
    if (starters.length) {
      const n = starters.length;
      parts.push(`found ${starters.map((s) => s.file).join(', ')}, ${n} starter rule${n === 1 ? '' : 's'} suggested (${REVIEW_COMMAND})`);
    }
    if (parts.length) {
      j.say(`new project: ${parts[0]}`);
      for (const p of parts.slice(1)) j.say(p);
    } else {
      j.say('say a rule once ("from now on we ...") and it is kept for this project');
    }
    j.log('first-run', undefined, parts.length ? parts.join('; ').replace(/ \(\/never-say-it-twice:review\)$/, '') : 'nothing inferred; showed how to save a rule');
    for (const s of starters) j.log('suggested', [s.id], `inferred from ${s.file}: "${s.text}"`);
    return true;
  } catch {
    return false;
  }
}
