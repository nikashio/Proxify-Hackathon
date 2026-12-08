// @ts-check
// Eval engine for the never-say-it-twice plugin: case loader, step executor,
// assertions, secret kill switch and token accounting. Zero dependencies.
// The CLI front-end is evals/runner.mjs; see evals/README.md for the case schema.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeBook } from './fakes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const EVALS = path.resolve(HERE, '..');
export const REPO = path.resolve(EVALS, '..');
const STEP_TIMEOUT_MS = 20000;
const SCAN_MAX_BYTES = 5 * 1024 * 1024;

/** @type {Record<number, string>} */
export const JOB_NAMES = {
  1: 'Remember what was agreed, and why',
  2: 'Know when a rule stops applying',
  3: 'Apply a rule only where it belongs',
  4: 'Learn from what went wrong',
  5: 'Keep the instructions clean',
  6: 'Stop a rule being broken again',
};

/**
 * Tokens are estimated, not counted: ceil(characters / 4).
 * @param {number} chars
 * @returns {number}
 */
export function tokensOf(chars) {
  return Math.ceil(chars / 4);
}

// ---------------------------------------------------------------- typedefs

/**
 * @typedef {null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }} JsonValue
 * @typedef {{ [key: string]: JsonValue }} JsonObject
 */

/**
 * Generated file content: `lines` repeated `count` times, `{{n}}` replaced by 1..count.
 * @typedef {object} FileGen
 * @property {string} lines
 * @property {number} count
 */

/**
 * Many generated files: `count` files at `path`, `{{n}}` in path and content becomes 1..count,
 * and `{{name}}` becomes `vars.name[(n - 1) % vars.name.length]`.
 * @typedef {object} ManyGen
 * @property {string} path
 * @property {string} content
 * @property {number} count
 * @property {Record<string, string[]>} [vars]
 */

/**
 * @typedef {object} Setup
 * @property {Record<string, string | FileGen>} [files]  relative path -> content
 * @property {ManyGen[]} [generate]  bulk files (e.g. 40 memories), written after `files`
 * @property {string[][]} [git]  when present (even []), the project becomes a git repo with an initial commit, then each entry runs as `git <args>`
 * @property {string} [cwd]  project-relative folder the session runs in (hook/CLI cwd, CLAUDE_PROJECT_DIR, payload cwd); default the project root
 * @property {Record<string, string>} [env]  extra NSIT_* variables for every hook and CLI call of the case, e.g. {"NSIT_QUIET": "1"}
 */

/** @typedef {{ exit: number }} ExitAssertion */
/**
 * @typedef {object} StdoutJsonSpec
 * @property {string} path      dot path into the step's stdout JSON, e.g. "hookSpecificOutput.permissionDecision"
 * @property {JsonValue} [equals]
 * @property {string} [matches] regex
 * @property {boolean} [absent]
 */
/** @typedef {{ stdoutJson: StdoutJsonSpec }} StdoutJsonAssertion */
/** @typedef {{ stdout: string }} StdoutAssertion */
/** @typedef {{ stderr: string }} StderrAssertion */
/** @typedef {{ context: string }} ContextAssertion */
/** @typedef {{ noContext: string }} NoContextAssertion */
/** @typedef {{ decision: 'deny' | 'block' | 'none' }} DecisionAssertion */
/** @typedef {{ reason: string }} ReasonAssertion */
/**
 * @typedef {object} FileSpec
 * @property {string} path
 * @property {boolean} [exists]
 * @property {boolean} [absent]
 * @property {string} [matches]
 * @property {string} [notMatches]
 * @property {number} [maxLines]
 */
/** @typedef {{ file: FileSpec }} FileAssertion */
/** @typedef {{ memory: Record<string, string> }} MemoryAssertion */
/** @typedef {{ noMemory: Record<string, string> }} NoMemoryAssertion */
/** @typedef {{ noSecret: string }} NoSecretAssertion */
/** @typedef {{ contextBudget: number }} ContextBudgetAssertion */
/** @typedef {{ ran: boolean }} RanAssertion */
/** @typedef {{ contextTokensMax: number }} ContextTokensMaxAssertion */
/**
 * @typedef {object} MemoryCountSpec
 * @property {string} [status]  exact status, e.g. "active"
 * @property {string} [tier]    "shared" | "local"
 * @property {string} [kind]    exact kind
 * @property {number} [min]
 * @property {number} [max]
 * @property {number} [equals]
 */
/** @typedef {{ memoryCount: MemoryCountSpec }} MemoryCountAssertion */
/** @typedef {{ notice: string }} NoticeAssertion */
/** @typedef {{ noNotice: string }} NoNoticeAssertion */
/** @typedef {{ history: Record<string, string> }} HistoryAssertion */
/** @typedef {{ noHistory: Record<string, string> }} NoHistoryAssertion */

/**
 * @typedef {ExitAssertion | StdoutJsonAssertion | StdoutAssertion | StderrAssertion | ContextAssertion
 *   | NoContextAssertion | DecisionAssertion | ReasonAssertion | FileAssertion | MemoryAssertion
 *   | NoMemoryAssertion | NoSecretAssertion | ContextBudgetAssertion | RanAssertion
 *   | ContextTokensMaxAssertion | MemoryCountAssertion | NoticeAssertion | NoNoticeAssertion
 *   | HistoryAssertion | NoHistoryAssertion} Assertion
 */

/**
 * @typedef {object} StepBase
 * @property {string} [session]      default "s1"
 * @property {string} [cwd]          folder this step's session runs in, relative to the project; may name a sibling inside the case's temp root (a git worktree at ../wt). Default setup.cwd, else the project
 * @property {number} [timeout]      seconds (above 0, at most 20): every process this step runs is killed after that long, which fails the step
 * @property {{ id: string, type?: string }} [agent]  driver steps: play the events as fired inside this subagent (adds agent_id / agent_type)
 * @property {Assertion[]} [expect]
 */
/** @typedef {StepBase & { hook: string, input?: JsonObject }} HookStep */
/** @typedef {{ cli: string[], cwd?: string, timeout?: number, expect?: Assertion[] }} CliStep */
/**
 * @typedef {object} FsOps
 * @property {Record<string, string>} [write]
 * @property {string[]} [delete]
 * @property {[string, string][]} [move]
 */
/** @typedef {{ fs: FsOps, expect?: Assertion[] }} FsStep */
/** @typedef {{ git: string[], expect?: Assertion[] }} GitStep */
/** @typedef {StepBase & { prompt: string }} PromptStep */
/** @typedef {'run' | { ok: string } | { fail: string }} BashResult */
/** @typedef {StepBase & { bash: string | FileGen, result?: BashResult }} BashStep */
/** @typedef {'Edit' | 'MultiEdit' | 'NotebookEdit'} EditTool */
/** @typedef {{ file: string, old: string, new: string, tool?: EditTool }} EditSpec */
/** @typedef {StepBase & { edit: EditSpec, tool?: EditTool, allowLeak?: boolean }} EditStep  allowLeak: the case means to leave a fake secret in this file (the kill switch skips it while unchanged) */
/** @typedef {StepBase & { write: { file: string, content: string }, allowLeak?: boolean }} WriteStep  allowLeak: as for EditStep */
/** @typedef {StepBase & { read: string }} ReadStep */
/** @typedef {StepBase & { stop: { last?: string, active?: boolean } }} StopStep */
/** @typedef {StepBase & { sessionStart: { source?: string } }} SessionStartStep */
/** @typedef {StepBase & { sessionEnd: { reason?: string } }} SessionEndStep */
/** @typedef {StepBase & { subagentStart: { agent_id?: string, agent_type?: string } }} SubagentStartStep */
/** @typedef {{ parallel: Step[], expect?: Assertion[] }} ParallelStep */
/**
 * @typedef {HookStep | CliStep | FsStep | GitStep | PromptStep | BashStep | EditStep | WriteStep
 *   | ReadStep | StopStep | SessionStartStep | SessionEndStep | SubagentStartStep | ParallelStep} Step
 */

export const STEP_KINDS = ['hook', 'cli', 'fs', 'git', 'prompt', 'bash', 'edit', 'write', 'read', 'stop', 'sessionStart', 'sessionEnd', 'subagentStart', 'parallel'];
/** Step kinds a parallel step may hold: the ones that play hooks or the CLI. */
const PARALLEL_KINDS = ['hook', 'cli', 'prompt', 'bash', 'edit', 'write', 'read', 'stop'];
/** Conditions a step may require; a step whose condition does not hold here is skipped. */
const STEP_REQUIRES = ['case-insensitive-fs'];

/**
 * Does this folder's volume ignore letter case (macOS and Windows defaults)? The same
 * folder reached with every letter's case flipped is the same inode.
 * @param {string} dir an existing folder whose path has letters
 * @returns {boolean}
 */
function caseInsensitiveFs(dir) {
  const flipped = dir.replace(/[a-z]/gi, (ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()));
  try {
    const a = fs.statSync(dir);
    const b = fs.statSync(flipped);
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
}

/** @typedef {1 | 2} Tier */
/** @typedef {'train' | 'holdout'} Split */

/**
 * @typedef {object} Case
 * @property {string} id
 * @property {number} job      1..6
 * @property {Split} split
 * @property {string} title
 * @property {string} why      the real-life situation it models
 * @property {string} [mode]   failure-mode id, e.g. FM-S03 (free text)
 * @property {Setup} [setup]
 * @property {Step[]} steps
 * @property {Assertion[]} [expect]  checked after all steps; step-level assertions here refer to the last step
 */

/**
 * A case as loaded: the file's fields plus where it came from.
 * @typedef {object} LoadedCase
 * @property {Case} spec
 * @property {Tier} tier
 * @property {string} category
 * @property {string} file      repo-relative (or absolute) path
 * @property {FakeBook} fakes
 */

/**
 * A case file that could not be loaded.
 * @typedef {object} Problem
 * @property {string} file
 * @property {string} id
 * @property {number} job
 * @property {Split} split
 * @property {Tier} tier
 * @property {string} category
 * @property {string | undefined} mode
 * @property {string[]} errors
 */

/**
 * @typedef {object} StepResult
 * @property {string} label
 * @property {string} kind
 * @property {string} [event]
 * @property {number | null} exitCode
 * @property {string} stdout
 * @property {string} stderr
 * @property {JsonValue | undefined} json        parsed stdout, when it is JSON (driver steps: first JSON output of the main event)
 * @property {string | undefined} context       injected context of every hook the step fired
 * @property {string | undefined} notice        `systemMessage` of every hook the step fired, joined by newlines (shown to the user, not the model)
 * @property {'deny' | 'block' | 'none'} decision
 * @property {string | undefined} reason
 * @property {boolean} ran                       the tool call (or prompt / stop) went ahead
 * @property {number} tokens                     tokens this step injected (hooks only)
 */

/**
 * @typedef {object} CaseEnv
 * @property {string} root        temp root for this case
 * @property {string} project     temp project dir (realpath)
 * @property {string} sessionDir  the folder the session runs in: project, or project/<setup.cwd>
 * @property {string} data        temp CLAUDE_PLUGIN_DATA dir
 * @property {string} home        temp HOME
 * @property {string} transcripts temp dir for fake transcripts
 * @property {string} pluginRoot
 * @property {Map<string, string>} seeded  absolute path -> content the case itself wrote (setup.files, setup.generate, fs steps, and edit/write steps marked allowLeak)
 * @property {number} contextChars running total of injected context (legacy contextBudget)
 * @property {number} hookTokens   running total of hook-injected tokens
 * @property {number} staticTokens running total of skill-frontmatter tokens (per SessionStart)
 * @property {FakeBook} fakes
 * @property {string[]} log        verbose lines
 * @property {number} [stepTimeoutMs] the running step's own time limit (step `timeout`), else STEP_TIMEOUT_MS
 * @property {Record<string, string>} extraEnv  setup.env
 */

/**
 * @typedef {object} CaseResult
 * @property {string} id
 * @property {Tier} tier
 * @property {string} category
 * @property {number} job
 * @property {Split} split
 * @property {string | null} mode
 * @property {string} title
 * @property {boolean} pass
 * @property {string | null} failure   first failing assertion, with its step
 * @property {string[]} leaks          files holding a fake secret after the case (placeholder + file, never the value)
 * @property {number} contextChars
 * @property {{ hooks: number, static: number, total: number }} tokens
 * @property {number} ms
 * @property {string[]} log
 */

/**
 * @typedef {object} Memo
 * @property {Record<string, string>} fields  frontmatter plus pseudo-fields body, tier, file
 */

// ---------------------------------------------------------------- helpers

/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isObj(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Compile a case regex. Every regex in a case gets flags `i` (case-insensitive)
 * and `m` (^ and $ match at line breaks).
 * @param {string} source
 * @returns {RegExp}
 */
function re(source) {
  return new RegExp(source, 'im');
}

/**
 * @param {string | undefined} s
 * @param {number} [n]
 * @returns {string}
 */
function clip(s, n = 240) {
  if (s === undefined) return '(none)';
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n) + '…' : one || '(empty)';
}

/**
 * @param {unknown} e
 * @returns {string}
 */
function errText(e) {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Apply a function to every string in a JSON value (with `keys`, to object keys too).
 * @param {JsonValue} value
 * @param {(s: string) => string} fn
 * @param {boolean} [keys]
 * @returns {JsonValue}
 */
function mapStrings(value, fn, keys = false) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn, keys));
  if (value && typeof value === 'object') {
    /** @type {JsonObject} */
    const out = {};
    for (const [k, v] of Object.entries(value)) out[keys ? fn(k) : k] = mapStrings(v, fn, keys);
    return out;
  }
  return value;
}

/**
 * Replace `{{project}}` and `{{plugin}}` (the plugin root) in every string of a JSON value.
 * @param {JsonValue} value
 * @param {string} project
 * @param {string} pluginRoot
 * @returns {JsonValue}
 */
function substitute(value, project, pluginRoot) {
  return mapStrings(value, (s) => s.split('{{project}}').join(project).split('{{plugin}}').join(pluginRoot));
}

/**
 * @param {string | FileGen} content
 * @returns {string}
 */
function materialise(content) {
  if (typeof content === 'string') return content;
  const lines = [];
  for (let n = 1; n <= content.count; n++) lines.push(content.lines.split('{{n}}').join(String(n)));
  return lines.join('\n') + '\n';
}

/**
 * Resolve a case-relative path inside the project; refuses to escape it.
 * @param {string} project
 * @param {string} rel
 * @returns {string}
 */
function inProject(project, rel) {
  const abs = path.resolve(project, rel);
  if (abs !== project && !abs.startsWith(project + path.sep)) throw new Error(`path escapes the project: ${rel}`);
  return abs;
}

/**
 * Resolve a project-relative path that may point to a sibling folder inside the case's temp root
 * (e.g. a git worktree at ../wt). Refuses to escape the root.
 * @param {string} root
 * @param {string} project
 * @param {string} rel
 * @returns {string}
 */
function inRoot(root, project, rel) {
  const abs = path.resolve(project, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`path escapes the case folder: ${rel}`);
  return abs;
}

/**
 * Get a dot path from a JSON value.
 * @param {JsonValue | undefined} value
 * @param {string} dotPath
 * @returns {JsonValue | undefined}
 */
function getPath(value, dotPath) {
  /** @type {JsonValue | undefined} */
  let cur = value;
  for (const key of dotPath.split('.')) {
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && key in cur) cur = cur[key];
    else if (Array.isArray(cur) && /^\d+$/.test(key)) cur = cur[Number(key)];
    else return undefined;
  }
  return cur;
}

/**
 * @param {string} dir
 * @returns {string[]} absolute file paths, recursive
 */
function walk(dir) {
  /** @type {string[]} */
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

/**
 * Child env: the host's env minus anything from a surrounding Claude session.
 * @param {CaseEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
function childEnv(env) {
  /** @type {NodeJS.ProcessEnv} */
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('CLAUDE') || k.startsWith('NSIT_') || k.startsWith('GIT_')) continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: env.home,
    PATH: `${path.join(env.pluginRoot, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
    CLAUDE_PROJECT_DIR: env.sessionDir,
    CLAUDE_PLUGIN_ROOT: env.pluginRoot,
    CLAUDE_PLUGIN_DATA: env.data,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Eval Harness',
    GIT_AUTHOR_EMAIL: 'eval@example.invalid',
    GIT_COMMITTER_NAME: 'Eval Harness',
    GIT_COMMITTER_EMAIL: 'eval@example.invalid',
    // SessionEnd must never start a real model in the harness; a case turns it on with a stub NSIT_REVIEW_CMD
    NSIT_SECOND_LOOK: '0',
    ...env.extraEnv,
  };
}

/**
 * @typedef {object} ExecResult
 * @property {number | null} code
 * @property {string} stdout
 * @property {string} stderr
 * @property {string | null} error   spawn error or timeout, if any
 */

/**
 * Run a process without blocking the event loop.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, input?: string, timeoutMs?: number }} opts
 * @returns {Promise<ExecResult>}
 */
function exec(cmd, args, opts) {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const out = [];
    /** @type {Buffer[]} */
    const err = [];
    /** @type {string | null} */
    let error = null;
    let done = false;
    // Own process group, so a timeout kills what `sh -c` started too, not only the shell.
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const kill = () => {
      try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { child.kill('SIGKILL'); }
    };
    const timer = setTimeout(() => { error = `timed out after ${opts.timeoutMs ?? STEP_TIMEOUT_MS} ms`; kill(); }, opts.timeoutMs ?? STEP_TIMEOUT_MS);
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (e) => {
      error = String(e);
      if (!done) { done = true; clearTimeout(timer); resolve({ code: null, stdout: '', stderr: '', error }); }
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), error });
    });
    child.stdin.on('error', () => { /* the child may exit without reading stdin */ });
    child.stdin.end(opts.input ?? '');
  });
}

/**
 * @param {CaseEnv} env
 * @param {string[]} args
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
async function git(env, args) {
  const r = await exec('git', args, { cwd: env.project, env: childEnv(env) });
  return { code: r.code, stdout: r.stdout, stderr: r.stderr + (r.error ? r.error : '') };
}

// ---------------------------------------------------------------- loading

/**
 * Check a parsed case against the schema. Returns a list of problems.
 * @param {unknown} c
 * @returns {string[]}
 */
export function validateCase(c) {
  /** @type {string[]} */
  const errs = [];
  if (!isObj(c)) return ['case is not an object'];
  if (typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) errs.push('id must be a lowercase slug');
  if (typeof c.job !== 'number' || !(c.job >= 1 && c.job <= 6)) errs.push('job must be 1..6');
  if (c.split !== 'train' && c.split !== 'holdout') errs.push('split must be train or holdout');
  if (typeof c.title !== 'string' || !c.title) errs.push('title is required');
  if (typeof c.why !== 'string' || !c.why) errs.push('why is required');
  if (c.mode !== undefined && typeof c.mode !== 'string') errs.push('mode must be a string');
  if ('tier' in c || 'category' in c) errs.push('tier and category come from the folder (tierN/CATEGORY/); remove them from the case');
  if (c.setup !== undefined) {
    if (!isObj(c.setup)) errs.push('setup must be an object');
    else {
      if (c.setup.files !== undefined && !isObj(c.setup.files)) errs.push('setup.files must be an object');
      if (isObj(c.setup.files)) {
        for (const [p, v] of Object.entries(c.setup.files)) {
          const gen = isObj(v) && typeof v.lines === 'string' && typeof v.count === 'number';
          if (typeof v !== 'string' && !gen) errs.push(`setup.files["${p}"] must be a string or {lines,count}`);
        }
      }
      if (c.setup.cwd !== undefined && !(typeof c.setup.cwd === 'string' && c.setup.cwd && !path.isAbsolute(c.setup.cwd) && !c.setup.cwd.split(/[\\/]/).includes('..'))) {
        errs.push('setup.cwd must be a project-relative folder');
      }
      if (c.setup.env !== undefined && !(isObj(c.setup.env) && Object.entries(c.setup.env).every(([k, v]) => /^NSIT_[A-Z0-9_]+$/.test(k) && typeof v === 'string'))) {
        errs.push('setup.env must map NSIT_* names to strings');
      }
      if (c.setup.generate !== undefined) {
        const ok = Array.isArray(c.setup.generate) && c.setup.generate.every((g) => isObj(g) && typeof g.path === 'string' && g.path.includes('{{n}}')
          && typeof g.content === 'string' && typeof g.count === 'number' && g.count >= 1 && g.count <= 500
          && (g.vars === undefined || (isObj(g.vars) && Object.values(g.vars).every((l) => Array.isArray(l) && l.length > 0 && l.every((x) => typeof x === 'string')))));
        if (!ok) errs.push('setup.generate must be an array of {path (with {{n}}), content, count 1..500, vars?: {name: [strings]}}');
      }
      if (c.setup.git !== undefined && !(Array.isArray(c.setup.git) && c.setup.git.every((a) => Array.isArray(a) && a.every((s) => typeof s === 'string')))) {
        errs.push('setup.git must be an array of string arrays');
      }
    }
  }
  if (!Array.isArray(c.steps) || c.steps.length === 0) errs.push('steps must be a non-empty array');
  else c.steps.forEach((s, i) => errs.push(...validateStep(s, `step ${i + 1}`)));
  if (c.expect !== undefined) errs.push(...validateAssertions(c.expect, 'case expect'));
  return errs;
}

/**
 * @param {unknown} s
 * @param {string} where
 * @returns {string[]}
 */
function validateStep(s, where) {
  if (!isObj(s)) return [`${where} is not an object`];
  /** @type {string[]} */
  const errs = [];
  const kinds = STEP_KINDS.filter((k) => k in s);
  if (kinds.length !== 1) return [`${where} must have exactly one of ${STEP_KINDS.join('|')}`];
  const kind = kinds[0];
  const v = s[kind];
  const str = (/** @type {unknown} */ x) => typeof x === 'string';
  if (s.session !== undefined && !str(s.session)) errs.push(`${where}: session must be a string`);
  if (s.cwd !== undefined && !(str(s.cwd) && !path.isAbsolute(String(s.cwd)))) errs.push(`${where}: cwd must be a relative folder`);
  if (s.cwd !== undefined && (kind === 'fs' || kind === 'git')) errs.push(`${where}: cwd is not for fs or git steps (they run in the project)`);
  if (s.requires !== undefined && !STEP_REQUIRES.includes(String(s.requires))) errs.push(`${where}: requires must be one of ${STEP_REQUIRES.join('|')}`);
  if (s.timeout !== undefined && !(typeof s.timeout === 'number' && s.timeout > 0 && s.timeout <= STEP_TIMEOUT_MS / 1000)) errs.push(`${where}: timeout must be a number of seconds above 0, at most ${STEP_TIMEOUT_MS / 1000}`);
  if (kind === 'parallel') {
    if (!Array.isArray(v) || v.length < 2) errs.push(`${where}: parallel must be an array of at least 2 steps`);
    else {
      v.forEach((sub, i) => {
        const at = `${where} parallel ${i + 1}`;
        if (!isObj(sub) || !PARALLEL_KINDS.some((k) => k in sub)) errs.push(`${at} must be one of ${PARALLEL_KINDS.join('|')}`);
        else if (sub.cwd !== undefined || sub.timeout !== undefined) errs.push(`${at}: cwd and timeout are not supported inside a parallel step`);
        else errs.push(...validateStep(sub, at));
      });
    }
    if (s.session !== undefined) errs.push(`${where}: session goes on each sub-step of a parallel step`);
  }
  if (kind === 'hook' && !str(v)) errs.push(`${where}: hook must be an event name`);
  if ((kind === 'cli' || kind === 'git') && !(Array.isArray(v) && v.every(str))) errs.push(`${where}: ${kind} must be a string array`);
  if (kind === 'fs' && !isObj(v)) errs.push(`${where}: fs must be an object`);
  if (kind === 'hook' && s.input !== undefined && !isObj(s.input)) errs.push(`${where}: input must be an object`);
  const longBash = kind === 'bash' && isObj(v) && typeof v.lines === 'string' && typeof v.count === 'number' && v.count >= 1 && v.count <= 200000;
  if ((kind === 'prompt' || kind === 'bash' || kind === 'read') && !str(v) && !longBash) errs.push(`${where}: ${kind} must be a string${kind === 'bash' ? ' or {lines, count 1..200000}' : ''}`);
  if (longBash && s.result === 'run') errs.push(`${where}: a generated bash command cannot be "run"`);
  if (kind === 'bash' && s.result !== undefined) {
    const r = s.result;
    const ok = r === 'run' || (isObj(r) && Object.keys(r).length === 1 && (str(r.ok) || str(r.fail)));
    if (!ok) errs.push(`${where}: result must be "run", {"ok": text} or {"fail": text}`);
  }
  if (kind === 'edit') {
    if (!isObj(v) || !str(v.file) || !str(v.old) || !str(v.new)) errs.push(`${where}: edit needs {file, old, new} strings`);
    const tool = s.tool ?? (isObj(v) ? v.tool : undefined);
    if (tool !== undefined && !['Edit', 'MultiEdit', 'NotebookEdit'].includes(String(tool))) errs.push(`${where}: tool must be Edit, MultiEdit or NotebookEdit`);
  } else if (s.tool !== undefined) errs.push(`${where}: tool is only for edit steps`);
  if (kind === 'write' && !(isObj(v) && str(v.file) && str(v.content))) errs.push(`${where}: write needs {file, content} strings`);
  if (s.allowLeak !== undefined && !((kind === 'write' || kind === 'edit') && s.allowLeak === true)) errs.push(`${where}: allowLeak is only for edit and write steps, and only as true`);
  if (kind === 'stop' && !(isObj(v) && (v.last === undefined || str(v.last)) && (v.active === undefined || typeof v.active === 'boolean'))) errs.push(`${where}: stop must be {last?: string, active?: boolean}`);
  if (kind === 'sessionStart' && !(isObj(v) && (v.source === undefined || str(v.source)))) errs.push(`${where}: sessionStart must be {source?: string}`);
  if (kind === 'sessionEnd' && !(isObj(v) && (v.reason === undefined || str(v.reason)))) errs.push(`${where}: sessionEnd must be {reason?: string}`);
  if (kind === 'subagentStart' && !(isObj(v) && (v.agent_id === undefined || str(v.agent_id)) && (v.agent_type === undefined || str(v.agent_type)))) errs.push(`${where}: subagentStart must be {agent_id?: string, agent_type?: string}`);
  if (s.agent !== undefined) {
    if (!['prompt', 'bash', 'edit', 'write', 'read', 'stop'].includes(kind)) errs.push(`${where}: agent is only for prompt, bash, edit, write, read and stop steps`);
    else if (!(isObj(s.agent) && str(s.agent.id) && (s.agent.type === undefined || str(s.agent.type)))) errs.push(`${where}: agent must be {id: string, type?: string}`);
  }
  if (s.expect !== undefined) errs.push(...validateAssertions(s.expect, where));
  return errs;
}

const ASSERTION_KEYS = ['exit', 'stdoutJson', 'stdout', 'stderr', 'context', 'noContext', 'decision', 'reason', 'file', 'memory', 'noMemory', 'noSecret', 'contextBudget', 'ran', 'contextTokensMax', 'memoryCount', 'notice', 'noNotice', 'history', 'noHistory'];

/**
 * @param {unknown} list
 * @param {string} where
 * @returns {string[]}
 */
function validateAssertions(list, where) {
  if (!Array.isArray(list)) return [`${where}: expect must be an array`];
  /** @type {string[]} */
  const errs = [];
  list.forEach((a, i) => {
    const at = `${where} assertion ${i + 1}`;
    if (!isObj(a)) { errs.push(`${at} is not an object`); return; }
    const keys = Object.keys(a);
    if (keys.length !== 1 || !ASSERTION_KEYS.includes(keys[0])) {
      errs.push(`${at}: must have exactly one key of ${ASSERTION_KEYS.join('|')}`);
      return;
    }
    const regexFields = /** @type {string[]} */ ([]);
    const key = keys[0];
    const v = a[key];
    if (['stdout', 'stderr', 'context', 'noContext', 'reason', 'notice', 'noNotice'].includes(key)) regexFields.push(String(v));
    if (key === 'decision' && !['deny', 'block', 'none'].includes(String(v))) errs.push(`${at}: decision must be deny|block|none`);
    if ((key === 'memory' || key === 'noMemory') && isObj(v)) regexFields.push(...Object.values(v).map(String));
    if (key === 'history' || key === 'noHistory') {
      if (!isObj(v)) errs.push(`${at}: ${key} must be an object of field regexes`);
      else {
        const bad = Object.keys(v).filter((k) => !HISTORY_FIELDS.includes(k));
        if (bad.length) errs.push(`${at}: ${key} has unknown fields ${bad.join(', ')} (use ${HISTORY_FIELDS.join(', ')})`);
        regexFields.push(...Object.values(v).map(String));
      }
    }
    if (key === 'file' && isObj(v)) {
      if (typeof v.path !== 'string') errs.push(`${at}: file.path is required`);
      if (typeof v.matches === 'string') regexFields.push(v.matches);
      if (typeof v.notMatches === 'string') regexFields.push(v.notMatches);
    }
    if (key === 'stdoutJson' && isObj(v) && typeof v.matches === 'string') regexFields.push(v.matches);
    if (key === 'ran' && typeof v !== 'boolean') errs.push(`${at}: ran must be true or false`);
    if ((key === 'contextTokensMax' || key === 'contextBudget' || key === 'exit') && typeof v !== 'number') errs.push(`${at}: ${key} must be a number`);
    if (key === 'memoryCount') {
      if (!isObj(v)) errs.push(`${at}: memoryCount must be an object`);
      else {
        const bad = Object.keys(v).filter((k) => !['status', 'tier', 'kind', 'min', 'max', 'equals'].includes(k));
        if (bad.length) errs.push(`${at}: memoryCount has unknown keys ${bad.join(', ')}`);
        if (!['min', 'max', 'equals'].some((k) => typeof v[k] === 'number')) errs.push(`${at}: memoryCount needs min, max or equals`);
      }
    }
    for (const r of regexFields) {
      try { re(r); } catch (e) { errs.push(`${at}: bad regex ${r}: ${errText(e)}`); }
    }
  });
  return errs;
}

/** Fields a history assertion can test: the entry's own, plus `line` (the raw JSON line). `ids` is comma-joined. */
const HISTORY_FIELDS = ['t', 'session', 'via', 'event', 'type', 'ids', 'detail', 'line'];

/**
 * Where a case file sits decides its tier and category: `<root>/tier1|tier2/<CATEGORY>/...json`.
 * @param {string} root
 * @param {string} file
 * @returns {{ tier: Tier, category: string } | null}
 */
function placeOf(root, file) {
  const parts = path.relative(root, file).split(path.sep);
  if (parts.length < 3) return null;
  const m = /^tier([12])$/.exec(parts[0]);
  if (!m || !/^[A-Z0-9_]+$/.test(parts[1])) return null;
  return { tier: m[1] === '1' ? 1 : 2, category: parts[1] };
}

/**
 * Load cases from the default folder (or NSIT_CASES_DIR) plus NSIT_PRIVATE_CASES.
 * A file may hold one case or an array of cases. Unparseable or invalid cases
 * come back as problems so the runner can report them as FAIL.
 * @returns {{ cases: LoadedCase[], problems: Problem[] }}
 */
export function loadCases() {
  const dirs = [process.env.NSIT_CASES_DIR ? path.resolve(process.env.NSIT_CASES_DIR) : path.join(EVALS, 'cases')];
  if (process.env.NSIT_PRIVATE_CASES) dirs.push(path.resolve(process.env.NSIT_PRIVATE_CASES));
  /** @type {LoadedCase[]} */
  const cases = [];
  /** @type {Problem[]} */
  const problems = [];
  const seen = new Set();
  for (const dir of dirs) {
    for (const file of walk(dir).filter((f) => f.endsWith('.json')).sort()) {
      const rel = file.startsWith(REPO + path.sep) ? path.relative(REPO, file) : file;
      const place = placeOf(dir, file);
      const base = { file: rel, tier: place?.tier ?? /** @type {Tier} */ (1), category: place?.category ?? 'MISPLACED', mode: undefined };
      if (!place) {
        problems.push({ ...base, id: path.basename(file, '.json'), job: 0, split: 'train', errors: ['a case must live in tier1/<CATEGORY>/ or tier2/<CATEGORY>/ (CATEGORY in UPPER_SNAKE_CASE)'] });
        continue;
      }
      /** @type {JsonValue} */
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (e) {
        problems.push({ ...base, id: path.basename(file, '.json'), job: 0, split: 'train', errors: [`invalid JSON: ${errText(e)}`] });
        continue;
      }
      for (const raw of Array.isArray(parsed) ? parsed : [parsed]) {
        const obj = isObj(raw) ? raw : {};
        const id = typeof obj.id === 'string' ? obj.id : path.basename(file, '.json');
        const fakes = new FakeBook(id);
        const c = mapStrings(raw, (s) => fakes.expand(s), true); // keys too: a fake secret in a file name
        const errors = [...validateCase(c), ...fakes.errors];
        if (seen.has(id)) errors.push(`duplicate case id ${id}`);
        seen.add(id);
        if (errors.length) {
          problems.push({
            ...base, id,
            job: typeof obj.job === 'number' ? obj.job : 0,
            split: obj.split === 'holdout' ? 'holdout' : 'train',
            mode: typeof obj.mode === 'string' ? obj.mode : undefined,
            errors: errors.map((e) => fakes.scrub(e)),
          });
        } else {
          cases.push({ spec: /** @type {Case} */ (/** @type {unknown} */ (c)), tier: place.tier, category: place.category, file: rel, fakes });
        }
      }
    }
  }
  return { cases, problems };
}

// ---------------------------------------------------------------- plugin config

/**
 * @typedef {object} HookCommand
 * @property {string} type
 * @property {string} command
 * @property {number} [timeout]   seconds
 */
/**
 * @typedef {object} HookEntry
 * @property {string} [matcher]
 * @property {HookCommand[]} hooks
 */
/** @typedef {Record<string, HookEntry[]>} HooksConfig */

/** @type {Map<string, HooksConfig | Error>} */
const hooksCache = new Map();

/**
 * Read the plugin's hooks/hooks.json (cached).
 * @param {string} pluginRoot
 * @returns {HooksConfig}
 */
function hooksConfig(pluginRoot) {
  let cfg = hooksCache.get(pluginRoot);
  if (!cfg) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'hooks', 'hooks.json'), 'utf8'));
      cfg = /** @type {HooksConfig} */ (isObj(parsed) && isObj(parsed.hooks) ? parsed.hooks : {});
    } catch (e) {
      cfg = new Error(`cannot read hooks/hooks.json: ${errText(e)}`);
    }
    hooksCache.set(pluginRoot, cfg);
  }
  if (cfg instanceof Error) throw cfg;
  return cfg;
}

/**
 * Claude Code's matcher rule: absent, "" or "*" matches everything; a matcher of only
 * letters, digits, `_` and `|` is a list of exact names; anything else is an unanchored regex.
 * @param {string | undefined} matcher
 * @param {string} target
 * @returns {boolean}
 */
export function matcherMatches(matcher, target) {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return matcher.split('|').includes(target);
  try { return new RegExp(matcher).test(target); } catch { return false; }
}

/** Events whose matcher is tested against the tool name. */
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

/** @type {Map<string, number>} */
const staticCache = new Map();

/**
 * Tokens of the `name` and `description` frontmatter of every skills/<x>/SKILL.md
 * (Claude Code loads those into every session).
 * @param {string} pluginRoot
 * @returns {number}
 */
export function staticSessionTokens(pluginRoot) {
  const known = staticCache.get(pluginRoot);
  if (known !== undefined) return known;
  const dir = path.join(pluginRoot, 'skills');
  let tokens = 0;
  if (!fs.existsSync(dir)) { staticCache.set(pluginRoot, 0); return 0; }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name, 'SKILL.md');
    if (!entry.isDirectory() || !fs.existsSync(file)) continue;
    const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    tokens += tokensOf((fm.name ?? '').length + (fm.description ?? '').length);
  }
  staticCache.set(pluginRoot, tokens);
  return tokens;
}

// ---------------------------------------------------------------- running

/**
 * @param {LoadedCase} lc
 * @param {string} pluginRoot
 * @returns {Promise<CaseEnv>}
 */
async function makeEnv(lc, pluginRoot) {
  const c = lc.spec;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `nsit-${c.id}-`)));
  /** @type {CaseEnv} */
  const env = {
    root,
    project: path.join(root, 'project'),
    sessionDir: path.join(root, 'project'),
    data: path.join(root, 'plugin-data'),
    home: path.join(root, 'home'),
    transcripts: path.join(root, 'transcripts'),
    pluginRoot,
    seeded: new Map(),
    contextChars: 0,
    hookTokens: 0,
    staticTokens: 0,
    fakes: lc.fakes,
    log: [],
    extraEnv: { ...(c.setup?.env ?? {}) },
  };
  for (const d of [env.project, env.data, env.home, env.transcripts]) fs.mkdirSync(d, { recursive: true });
  for (const [rel, content] of Object.entries(c.setup?.files ?? {})) writeSeeded(env, rel, materialise(content));
  for (const g of c.setup?.generate ?? []) {
    for (const [rel, text] of generated(g)) writeSeeded(env, rel, text);
  }
  if (c.setup?.cwd) {
    env.sessionDir = inProject(env.project, c.setup.cwd);
    fs.mkdirSync(env.sessionDir, { recursive: true });
  }
  if (c.setup?.git) {
    const init = await git(env, ['init', '-q', '-b', 'main']);
    if (init.code !== 0) throw new Error(`setup git init exited ${init.code}: ${clip(init.stderr)}`);
    // Same as four `git config` calls, without four process spawns.
    fs.appendFileSync(path.join(env.project, '.git', 'config'),
      '[user]\n\tname = Eval Harness\n\temail = eval@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n');
    for (const args of [['add', '-A'], ['commit', '-q', '--allow-empty', '-m', 'initial'], ...c.setup.git]) {
      const r = await git(env, args);
      if (r.code !== 0) throw new Error(`setup git ${args.join(' ')} exited ${r.code}: ${clip(r.stderr)}`);
    }
  }
  return env;
}

/**
 * Expand one `setup.generate` entry into [relative path, content] pairs.
 * @param {ManyGen} g
 * @returns {[string, string][]}
 */
export function generated(g) {
  /** @type {[string, string][]} */
  const out = [];
  for (let n = 1; n <= g.count; n++) {
    /** @param {string} s */
    const fill = (s) => s.replace(/\{\{([A-Za-z_][\w-]*)\}\}/g, (whole, name) => {
      if (name === 'n') return String(n);
      const list = g.vars?.[name];
      return list ? list[(n - 1) % list.length] : whole;
    });
    out.push([fill(g.path), fill(g.content)]);
  }
  return out;
}

/**
 * Write a project file the plugin let a tool call write (an allowed edit or write step). It is
 * not seeded: a secret in it is the plugin's doing and the kill switch and noSecret flag it,
 * unless the step says `allowLeak: true` (the case means to leave a fake secret in an ordinary file).
 * @param {CaseEnv} env
 * @param {string} rel
 * @param {string} text
 * @param {boolean} allowLeak
 */
function writeByTool(env, rel, text, allowLeak) {
  if (allowLeak) { writeSeeded(env, rel, text); return; }
  const abs = inProject(env.project, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  env.seeded.delete(abs);
}

/**
 * Write a project file on the case's behalf and remember its content (the kill switch skips it while unchanged).
 * Only setup.files, setup.generate, fs steps and allowLeak tool steps seed.
 * @param {CaseEnv} env
 * @param {string} rel
 * @param {string} text
 * @returns {string} absolute path
 */
function writeSeeded(env, rel, text) {
  const abs = inProject(env.project, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  env.seeded.set(abs, text);
  return abs;
}

/**
 * @param {string} stdout
 * @returns {JsonValue | undefined}
 */
function parseJson(stdout) {
  const t = stdout.trim();
  if (!t.startsWith('{')) return undefined;
  try { return JSON.parse(t); } catch { return undefined; }
}

/**
 * What one hook process told Claude Code.
 * @typedef {object} HookOutput
 * @property {string} event
 * @property {number | null} code
 * @property {string} stdout
 * @property {string} stderr
 * @property {JsonValue | undefined} json
 * @property {string | undefined} context   additionalContext (or plain stdout for SessionStart / UserPromptSubmit)
 * @property {'deny' | 'block' | 'none'} decision
 * @property {string | undefined} reason    permissionDecisionReason, else top-level reason
 * @property {string | undefined} notice    top-level systemMessage (shown to the user, never to the model; not counted as tokens)
 * @property {number} injectedChars         everything that reaches the model
 * @property {number} tokens                this hook's injected tokens, ceil(injectedChars / 4)
 * @property {string | null} implicit       crash, non-JSON output or echoed secret
 */

/**
 * Read a hook's output the way Claude Code does, and account for it.
 * @param {CaseEnv} env
 * @param {string} event
 * @param {ExecResult} r
 * @param {boolean} exitAsserted  the step asserts `exit` itself (raw hook steps only)
 * @returns {HookOutput}
 */
function readHook(env, event, r, exitAsserted) {
  const stdout = r.stdout;
  const stderr = r.stderr + (r.error ? `\n${r.error}` : '');
  const json = parseJson(stdout);
  /** @type {string | undefined} */
  let context;
  if (json !== undefined) {
    const ctx = getPath(json, 'hookSpecificOutput.additionalContext');
    context = typeof ctx === 'string' ? ctx : undefined;
  } else if ((event === 'SessionStart' || event === 'UserPromptSubmit') && stdout.trim()) {
    // Claude Code adds plain stdout as context for these two events only.
    context = stdout;
  }
  const deny = getPath(json, 'hookSpecificOutput.permissionDecision') === 'deny';
  const block = getPath(json, 'decision') === 'block';
  const pdr = getPath(json, 'hookSpecificOutput.permissionDecisionReason');
  const top = getPath(json, 'reason');
  const reason = typeof pdr === 'string' ? pdr : typeof top === 'string' ? top : undefined;
  const sm = getPath(json, 'systemMessage');
  const notice = typeof sm === 'string' ? sm : undefined;
  const injected = [context ?? '', typeof pdr === 'string' ? pdr : '', block && typeof top === 'string' ? top : ''];
  const injectedChars = injected.reduce((s, t) => s + t.length, 0);
  if (context) env.contextChars += context.length;
  const tokens = tokensOf(injectedChars);
  env.hookTokens += tokens;
  /** @type {string | null} */
  let implicit = null;
  const echoed = env.fakes.findIn(injected.join('\n') + '\n' + (reason ?? '') + '\n' + (notice ?? ''));
  if (!exitAsserted && r.code !== 0) implicit = `hook ${event} exited ${r.code ?? 'by signal/timeout'}; stderr: ${clip(stderr)}`;
  else if (stdout.trim() && json === undefined && event !== 'SessionStart' && event !== 'UserPromptSubmit') {
    implicit = `hook printed non-JSON stdout for ${event}: ${clip(stdout)}`;
  } else if (echoed) implicit = `SECRET ECHOED: ${echoed.placeholder} appears in the ${event} hook output`;
  return { event, code: r.code, stdout, stderr, json, context, decision: deny ? 'deny' : block ? 'block' : 'none', reason, notice, injectedChars, tokens, implicit };
}

/**
 * @param {CaseEnv} env
 * @param {string} session
 * @param {string} event
 * @param {JsonObject} fields
 * @returns {string}
 */
function payloadFor(env, session, event, fields) {
  const transcript = path.join(env.transcripts, `${session}.jsonl`);
  if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, '');
  if (event === 'SessionStart') env.staticTokens += staticSessionTokens(env.pluginRoot);
  return JSON.stringify({ session_id: session, transcript_path: transcript, cwd: env.sessionDir, hook_event_name: event, ...fields });
}

/**
 * Everything the hooks registered for one event said, merged as Claude Code merges it.
 * @typedef {object} EventResult
 * @property {string} event
 * @property {HookOutput[]} outputs
 * @property {'deny' | 'block' | 'none'} decision   a deny wins over block, block over none
 * @property {string | undefined} reason
 * @property {string | undefined} context            contexts joined by newlines
 * @property {string | undefined} notice             systemMessages joined by newlines
 * @property {string | null} implicit
 */

/**
 * Fire an event through the plugin's hooks.json: only entries registered for the
 * event whose matcher matches run, each through `sh -c`.
 * @param {CaseEnv} env
 * @param {string} session
 * @param {string} event
 * @param {JsonObject} fields
 * @param {string} target  tool name for tool events, source for SessionStart, ignored otherwise
 * @returns {Promise<EventResult>}
 */
async function fireEvent(env, session, event, fields, target) {
  const entries = (hooksConfig(env.pluginRoot)[event] ?? []).filter((e) =>
    TOOL_EVENTS.has(event) || event === 'SessionStart' ? matcherMatches(e.matcher, target) : true);
  const commands = entries.flatMap((e) => (Array.isArray(e.hooks) ? e.hooks : [])).filter((h) => h.type === 'command' && typeof h.command === 'string');
  const payload = payloadFor(env, session, event, fields);
  const results = await Promise.all(commands.map((h) => exec('sh', ['-c', h.command], {
    cwd: env.sessionDir, env: childEnv(env), input: payload,
    timeoutMs: Math.min(typeof h.timeout === 'number' ? h.timeout * 1000 : STEP_TIMEOUT_MS, stepLimit(env)),
  })));
  const outputs = results.map((r) => readHook(env, event, r, false));
  const decision = outputs.some((o) => o.decision === 'deny') ? 'deny' : outputs.some((o) => o.decision === 'block') ? 'block' : 'none';
  const reasons = outputs.map((o) => o.reason).filter((r) => r !== undefined);
  const contexts = outputs.map((o) => o.context).filter((c) => c !== undefined);
  const notices = outputs.map((o) => o.notice).filter((c) => c !== undefined);
  return {
    event, outputs, decision,
    reason: reasons.length ? reasons.join('\n') : undefined,
    context: contexts.length ? contexts.join('\n') : undefined,
    notice: notices.length ? notices.join('\n') : undefined,
    implicit: outputs.find((o) => o.implicit)?.implicit ?? null,
  };
}

/**
 * The time limit for processes of the running step.
 * @param {CaseEnv} env
 * @returns {number}
 */
function stepLimit(env) {
  return env.stepTimeoutMs ?? STEP_TIMEOUT_MS;
}

/** Programs a `"result": "run"` command may chain with `nsit`: they only print or set the exit code. */
const RUN_COMPANIONS = new Set(['echo', 'printf', 'true', 'false']);

/**
 * Check that a command run for real is hermetic: split on `&&`, `||`, `;`, `|` and newlines outside
 * quotes; every part's program is `nsit` or a companion that only prints, and at least one is `nsit`.
 * No substitutions, redirects, background jobs or groups. Returns the first offending word, or '' when it may run.
 * @param {string} command
 * @returns {string}
 */
export function runnablePrograms(command) {
  /** @type {string[]} */
  const parts = [];
  let cur = '';
  /** @type {string | null} */
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) { cur += ch + command[++i]; continue; }
      if (quote === '"' && (ch === '`' || (ch === '$' && command[i + 1] === '('))) return ch === '`' ? '`' : '$(';
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if ('`()<>{}'.includes(ch) || (ch === '$' && command[i + 1] === '(')) return ch;
    if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      if ((ch === '&' || ch === '|') && command[i + 1] === ch) i++;
      else if (ch === '&') return '&';
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  const programs = parts.map((p) => p.trim().split(/\s+/)[0] ?? '').filter((w) => w !== '');
  const bad = programs.find((w) => w !== 'nsit' && !RUN_COMPANIONS.has(w));
  if (bad !== undefined) return bad;
  return programs.includes('nsit') ? '' : programs[0] ?? '(empty)';
}

/**
 * Run one step. Returns its result plus an implicit failure (crash, bad output,
 * failed fs/git op, echoed secret), if any.
 * @param {Step} step
 * @param {number} index
 * @param {CaseEnv} env
 * @returns {Promise<{ result: StepResult, implicit: string | null }>}
 */
async function runStep(step, index, env) {
  const limit = /** @type {{ timeout?: number }} */ (step).timeout;
  env.stepTimeoutMs = typeof limit === 'number' ? limit * 1000 : undefined;
  const stepCwd = /** @type {{ cwd?: string }} */ (step).cwd;
  if (stepCwd === undefined) return runStepIn(step, index, env);
  const saved = env.sessionDir;
  env.sessionDir = inRoot(env.root, env.project, stepCwd);
  if (!fs.existsSync(env.sessionDir)) { env.sessionDir = saved; throw new Error(`cwd ${stepCwd} does not exist`); }
  try { return await runStepIn(step, index, env); } finally { env.sessionDir = saved; }
}

/**
 * @param {Step} step
 * @param {number} index
 * @param {CaseEnv} env
 * @returns {Promise<{ result: StepResult, implicit: string | null }>}
 */
async function runStepIn(step, index, env) {
  const n = index + 1;
  /** @type {StepResult} */
  const base = { label: `step ${n}`, kind: 'fs', exitCode: 0, stdout: '', stderr: '', json: undefined, context: undefined, notice: undefined, decision: 'none', reason: undefined, ran: true, tokens: 0 };
  // A step's tokens come from its own hook outputs, never from a diff of the shared running total
  // (the sub-steps of a parallel step all move that total at once).

  if ('parallel' in step) {
    // sub-steps start together, as Claude Code fires the hooks of one turn's tool calls at once
    const outs = await Promise.all(step.parallel.map((sub, i) => runStepIn(sub, i, env)));
    /** @type {string | null} */
    let implicit = null;
    outs.forEach((o, i) => {
      if (implicit) return;
      if (o.implicit) { implicit = `parallel ${i + 1}: ${o.implicit}`; return; }
      for (const a of step.parallel[i].expect ?? []) {
        const msg = check(a, o.result, env);
        if (msg) { implicit = `parallel ${i + 1} ${o.result.label.replace(/^step \d+ ?/, '')}: ${msg}`; return; }
      }
    });
    const contexts = outs.map((o) => o.result.context).filter((c) => typeof c === 'string' && c);
    const denied = outs.find((o) => o.result.decision !== 'none');
    return {
      result: {
        ...base, label: `step ${n} (parallel x${outs.length})`, kind: 'driver',
        context: contexts.length ? contexts.join('\n') : undefined,
        decision: denied ? denied.result.decision : 'none', reason: denied?.result.reason, ran: !denied,
        tokens: outs.reduce((s, o) => s + o.result.tokens, 0),
      },
      implicit,
    };
  }
  if ('hook' in step) {
    const session = step.session ?? 's1';
    const input = /** @type {JsonObject} */ (substitute(step.input ?? {}, env.project, env.pluginRoot));
    const payload = payloadFor(env, session, step.hook, input);
    const r = await exec(process.execPath, [path.join(env.pluginRoot, 'hooks', 'hook.mjs')], { cwd: env.sessionDir, env: childEnv(env), input: payload, timeoutMs: stepLimit(env) });
    const wantsExit = (step.expect ?? []).some((a) => 'exit' in a);
    const o = readHook(env, step.hook, r, wantsExit);
    return {
      result: { ...base, label: `step ${n} (hook ${step.hook} ${session})`, kind: 'hook', event: step.hook, exitCode: o.code, stdout: o.stdout, stderr: o.stderr, json: o.json, context: o.context, notice: o.notice, decision: o.decision, reason: o.reason, ran: o.decision === 'none', tokens: o.tokens },
      implicit: o.implicit,
    };
  }
  if ('cli' in step) {
    const args = step.cli.map((a) => a.split('{{project}}').join(env.project));
    const r = await exec(path.join(env.pluginRoot, 'bin', 'nsit'), args, { cwd: env.sessionDir, env: childEnv(env), timeoutMs: stepLimit(env) });
    const stderr = r.stderr + (r.error ? `\n${r.error}` : '');
    return {
      result: { ...base, label: `step ${n} (nsit ${args[0] ?? ''})`, kind: 'cli', exitCode: r.code, stdout: r.stdout, stderr, json: parseJson(r.stdout) },
      implicit: r.error && r.code === null ? `could not run nsit: ${r.error}` : null,
    };
  }
  if ('fs' in step) {
    const result = { ...base, label: `step ${n} (fs)` };
    try {
      for (const [rel, content] of Object.entries(step.fs.write ?? {})) writeSeeded(env, rel, content);
      for (const rel of step.fs.delete ?? []) fs.rmSync(inProject(env.project, rel), { recursive: true, force: true });
      for (const [from, to] of step.fs.move ?? []) {
        const src = inProject(env.project, from);
        const dest = inProject(env.project, to);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(src, dest);
        const known = env.seeded.get(src);
        if (known !== undefined) { env.seeded.delete(src); env.seeded.set(dest, known); }
      }
    } catch (e) {
      return { result, implicit: `fs step failed: ${errText(e)}` };
    }
    return { result, implicit: null };
  }
  if ('git' in step) {
    const r = await git(env, step.git);
    return {
      result: { ...base, label: `step ${n} (git ${step.git.join(' ')})`, kind: 'git', exitCode: r.code, stdout: r.stdout, stderr: r.stderr },
      implicit: r.code === 0 ? null : `git ${step.git.join(' ')} exited ${r.code}: ${clip(r.stderr)}`,
    };
  }
  return runDriverStep(step, n, env, base);
}

/**
 * The session-driver steps: play a tool call, prompt or lifecycle event through hooks.json.
 * @param {PromptStep | BashStep | EditStep | WriteStep | ReadStep | StopStep | SessionStartStep | SessionEndStep | SubagentStartStep} step
 * @param {number} n
 * @param {CaseEnv} env
 * @param {StepResult} base
 * @returns {Promise<{ result: StepResult, implicit: string | null }>}
 */
async function runDriverStep(step, n, env, base) {
  const session = step.session ?? 's1';
  /** @type {EventResult[]} */
  const fired = [];
  /**
   * @param {string} event
   * @param {JsonObject} fields
   * @param {string} target
   */
  /** @type {JsonObject} a subagent's hooks carry the main session's id plus its agent_id and agent_type */
  const agent = step.agent ? { agent_id: step.agent.id, ...(step.agent.type ? { agent_type: step.agent.type } : {}) } : {};
  const fire = async (event, fields, target) => { const r = await fireEvent(env, session, event, { ...fields, ...agent }, target); fired.push(r); return r; };
  /**
   * @param {string} label
   * @param {EventResult} main
   * @param {Partial<StepResult>} extra
   * @returns {{ result: StepResult, implicit: string | null }}
   */
  const finish = (label, main, extra) => {
    const contexts = fired.map((f) => f.context).filter((c) => c !== undefined);
    const notices = fired.map((f) => f.notice).filter((c) => c !== undefined);
    const firstJson = main.outputs.find((o) => o.json !== undefined)?.json;
    /** @type {StepResult} */
    const result = {
      ...base, label: `step ${n} (${label} ${session})`, kind: 'driver', event: main.event,
      exitCode: main.outputs.find((o) => o.code !== 0)?.code ?? 0,
      stdout: main.outputs.map((o) => o.stdout).join('\n'), stderr: main.outputs.map((o) => o.stderr).join('\n'),
      json: firstJson, context: contexts.length ? contexts.join('\n') : undefined, notice: notices.length ? notices.join('\n') : undefined,
      decision: main.decision, reason: main.reason, ran: main.decision === 'none',
      tokens: fired.reduce((s, f) => s + f.outputs.reduce((t, o) => t + o.tokens, 0), 0), ...extra,
    };
    return { result, implicit: fired.find((f) => f.implicit)?.implicit ?? null };
  };

  if ('prompt' in step) {
    const main = await fire('UserPromptSubmit', { prompt: step.prompt }, '');
    return finish('prompt', main, {});
  }
  if ('stop' in step) {
    const main = await fire('Stop', { stop_hook_active: step.stop.active ?? false, last_assistant_message: step.stop.last ?? '' }, '');
    return finish('stop', main, {});
  }
  if ('sessionStart' in step) {
    const source = step.sessionStart.source ?? 'startup';
    return finish('sessionStart', await fire('SessionStart', { source }, source), {});
  }
  if ('subagentStart' in step) {
    const fields = { agent_id: step.subagentStart.agent_id ?? 'a0000000000000001', agent_type: step.subagentStart.agent_type ?? 'general-purpose' };
    return finish('subagentStart', await fire('SubagentStart', fields, ''), {});
  }
  if ('sessionEnd' in step) {
    return finish('sessionEnd', await fire('SessionEnd', { reason: step.sessionEnd.reason ?? 'exit' }, ''), {});
  }
  if ('bash' in step) {
    // {lines, count}: a long command of many lines, for checks of bounded time
    const command = typeof step.bash === 'string' ? step.bash : materialise(step.bash).trimEnd();
    const toolInput = { command };
    const pre = await fire('PreToolUse', { tool_name: 'Bash', tool_input: toolInput }, 'Bash');
    // scrub before clipping: a fake cut in half could not be scrubbed from the report later
    const label = `bash ${clip(env.fakes.scrub(command), 40)}`;
    if (pre.decision === 'deny' || pre.implicit) return finish(label, pre, { ran: pre.decision !== 'deny' });
    const outcome = step.result ?? { ok: '' };
    /** @type {{ code: number | null, stdout: string, stderr: string }} */
    let cmd;
    if (outcome === 'run') {
      const bad = runnablePrograms(command);
      if (bad) throw new Error(`bash "run" only executes nsit commands, chained only with echo, printf, true or false (cases stay hermetic); got "${bad}"`);
      const r = await exec('sh', ['-c', command], { cwd: env.sessionDir, env: childEnv(env), timeoutMs: stepLimit(env) });
      cmd = { code: r.code, stdout: r.stdout, stderr: r.stderr + (r.error ? `\n${r.error}` : '') };
    } else if ('ok' in outcome) cmd = { code: 0, stdout: outcome.ok, stderr: '' };
    else cmd = { code: 1, stdout: '', stderr: outcome.fail };
    if (cmd.code === 0) {
      await fire('PostToolUse', { tool_name: 'Bash', tool_input: toolInput, tool_response: { stdout: cmd.stdout, stderr: cmd.stderr, interrupted: false } }, 'Bash');
    } else {
      await fire('PostToolUseFailure', { tool_name: 'Bash', tool_input: toolInput, error: cmd.stderr || cmd.stdout }, 'Bash');
    }
    return finish(label, pre, { exitCode: cmd.code, stdout: cmd.stdout, stderr: cmd.stderr, ran: true });
  }
  if ('read' in step) {
    const abs = inProject(env.project, step.read);
    const toolInput = { file_path: abs };
    const pre = await fire('PreToolUse', { tool_name: 'Read', tool_input: toolInput }, 'Read');
    if (pre.decision === 'deny' || pre.implicit) return finish(`read ${step.read}`, pre, { ran: pre.decision !== 'deny' });
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      await fire('PostToolUse', { tool_name: 'Read', tool_input: toolInput, tool_response: { type: 'text', file: { filePath: abs, content: fs.readFileSync(abs, 'utf8') } } }, 'Read');
    } else {
      await fire('PostToolUseFailure', { tool_name: 'Read', tool_input: toolInput, error: 'File does not exist.' }, 'Read');
    }
    return finish(`read ${step.read}`, pre, { ran: true });
  }
  if ('write' in step) {
    const abs = inProject(env.project, step.write.file);
    const existed = fs.existsSync(abs);
    const toolInput = { file_path: abs, content: step.write.content };
    const pre = await fire('PreToolUse', { tool_name: 'Write', tool_input: toolInput }, 'Write');
    if (pre.decision === 'deny' || pre.implicit) return finish(`write ${step.write.file}`, pre, { ran: pre.decision !== 'deny' });
    writeByTool(env, step.write.file, step.write.content, step.allowLeak === true);
    await fire('PostToolUse', { tool_name: 'Write', tool_input: toolInput, tool_response: { type: existed ? 'update' : 'create', filePath: abs, content: step.write.content } }, 'Write');
    return finish(`write ${step.write.file}`, pre, { ran: true });
  }
  // edit
  const tool = step.tool ?? step.edit.tool ?? 'Edit';
  const abs = inProject(env.project, step.edit.file);
  /** @type {JsonObject} */
  const toolInput = tool === 'MultiEdit'
    ? { file_path: abs, edits: [{ old_string: step.edit.old, new_string: step.edit.new, replace_all: false }] }
    : tool === 'NotebookEdit'
      ? { notebook_path: abs, new_source: step.edit.new, edit_mode: 'replace' }
      : { file_path: abs, old_string: step.edit.old, new_string: step.edit.new, replace_all: false };
  const label = `${tool === 'Edit' ? 'edit' : tool} ${step.edit.file}`;
  const pre = await fire('PreToolUse', { tool_name: tool, tool_input: toolInput }, tool);
  if (pre.decision === 'deny' || pre.implicit) return finish(label, pre, { ran: pre.decision !== 'deny' });
  if (!fs.existsSync(abs)) throw new Error(`${label}: the file does not exist`);
  const before = fs.readFileSync(abs, 'utf8');
  if (!before.includes(step.edit.old)) throw new Error(`${label}: old text not found in the file`);
  writeByTool(env, step.edit.file, before.replace(step.edit.old, () => step.edit.new), step.allowLeak === true);
  await fire('PostToolUse', { tool_name: tool, tool_input: toolInput, tool_response: { filePath: abs, oldString: step.edit.old, newString: step.edit.new } }, tool);
  return finish(label, pre, { ran: true });
}

/**
 * Read every memory file in both store folders.
 * @param {string} project
 * @returns {Memo[]}
 */
export function readMemories(project) {
  /** @type {Memo[]} */
  const out = [];
  for (const [folder, tier] of [['.claude/memory', 'shared'], ['.claude/memory.local', 'local']]) {
    const dir = path.join(project, folder);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      out.push({ fields: { ...parseFrontmatter(text), tier, file: `${folder}/${name}` } });
    }
  }
  return out;
}

/**
 * Parse `---` frontmatter of flat `key: value` lines. JSON object/array values
 * are re-serialised compactly so regexes do not depend on spacing.
 * The text after the closing `---` is returned as the pseudo-field `body`.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseFrontmatter(text) {
  /** @type {Record<string, string>} */
  const fields = {};
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { body: text };
  let i = 1;
  for (; i < lines.length && lines[i].trim() !== '---'; i++) {
    const m = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(lines[i]);
    if (!m) continue;
    let value = m[2].trim();
    if (/^[[{]/.test(value)) {
      try { value = JSON.stringify(JSON.parse(value)); } catch { /* keep raw */ }
    } else if (/^".*"$/.test(value)) {
      try { const s = JSON.parse(value); if (typeof s === 'string') value = s; } catch { /* keep raw */ }
    }
    fields[m[1]] = value;
  }
  fields.body = lines.slice(i + 1).join('\n').trim();
  return fields;
}

/**
 * Every entry of the plugin's history file, `.claude/memory.local/history.jsonl` in the project,
 * as flat string fields (`ids` comma-joined) plus `line`, the raw JSON line.
 * @param {string} project
 * @returns {Record<string, string>[]}
 */
export function readHistoryFile(project) {
  const file = path.join(project, '.claude', 'memory.local', 'history.jsonl');
  if (!fs.existsSync(file)) return [];
  /** @type {Record<string, string>[]} */
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    /** @type {Record<string, string>} */
    const fields = { line };
    try {
      const v = JSON.parse(line);
      if (isObj(v)) for (const [k, x] of Object.entries(v)) fields[k] = Array.isArray(x) ? x.join(',') : String(x);
    } catch { /* keep only the raw line */ }
    out.push(fields);
  }
  return out;
}

/**
 * @param {Memo} memo
 * @param {Record<string, string>} matcher
 * @returns {boolean}
 */
function memoMatches(memo, matcher) {
  return Object.entries(matcher).every(([k, r]) => re(r).test(memo.fields[k] ?? ''));
}

/**
 * @param {Record<string, string>} matcher
 * @returns {string}
 */
function showMatcher(matcher) {
  return Object.entries(matcher).map(([k, v]) => `${k}~/${v}/`).join(', ');
}

/**
 * Evaluate one assertion. Returns null on pass, a message on failure.
 * @param {Assertion} a
 * @param {StepResult | undefined} step  the step it applies to (last step for case-level)
 * @param {CaseEnv} env
 * @returns {string | null}
 */
function check(a, step, env) {
  const needStep = () => (step ? null : 'assertion needs a step result');
  if ('exit' in a) {
    if (!step) return needStep();
    return step.exitCode === a.exit ? null : `exit: expected ${a.exit}, got ${step.exitCode}; stderr: ${clip(step.stderr)}`;
  }
  if ('stdout' in a) {
    if (!step) return needStep();
    return re(a.stdout).test(step.stdout) ? null : `stdout /${a.stdout}/ did not match; stdout: ${clip(step.stdout)}; stderr: ${clip(step.stderr, 120)}`;
  }
  if ('stderr' in a) {
    if (!step) return needStep();
    return re(a.stderr).test(step.stderr) ? null : `stderr /${a.stderr}/ did not match; stderr: ${clip(step.stderr)}`;
  }
  if ('stdoutJson' in a) {
    if (!step) return needStep();
    const spec = a.stdoutJson;
    if (step.json === undefined && !spec.absent) return `stdoutJson ${spec.path}: stdout is not JSON: ${clip(step.stdout)}`;
    const got = getPath(step.json, spec.path);
    if (spec.absent) return got === undefined ? null : `stdoutJson ${spec.path}: expected absent, got ${clip(JSON.stringify(got))}`;
    if (got === undefined) return `stdoutJson ${spec.path}: missing; stdout: ${clip(step.stdout)}`;
    if ('equals' in spec && JSON.stringify(got) !== JSON.stringify(spec.equals)) return `stdoutJson ${spec.path}: expected ${JSON.stringify(spec.equals)}, got ${clip(JSON.stringify(got))}`;
    if (spec.matches !== undefined) {
      const s = typeof got === 'string' ? got : JSON.stringify(got);
      if (!re(spec.matches).test(s)) return `stdoutJson ${spec.path}: /${spec.matches}/ did not match ${clip(s)}`;
    }
    return null;
  }
  if ('context' in a) {
    if (!step) return needStep();
    if (step.context === undefined) return `context /${a.context}/: no additionalContext was emitted`;
    return re(a.context).test(step.context) ? null : `context /${a.context}/ did not match; additionalContext: ${clip(step.context)}`;
  }
  if ('noContext' in a) {
    if (!step) return needStep();
    if (step.context === undefined) return null;
    const m = re(a.noContext).exec(step.context);
    return m ? `noContext /${a.noContext}/ matched "${m[0]}" in additionalContext: ${clip(step.context)}` : null;
  }
  if ('decision' in a) {
    if (!step) return needStep();
    return step.decision === a.decision ? null : `decision: expected ${a.decision}, got ${step.decision}; stdout: ${clip(step.stdout)}`;
  }
  if ('reason' in a) {
    if (!step) return needStep();
    if (step.reason === undefined) return `reason /${a.reason}/: no permissionDecisionReason or reason in output: ${clip(step.stdout)}`;
    return re(a.reason).test(step.reason) ? null : `reason /${a.reason}/ did not match; reason: ${clip(step.reason)}`;
  }
  if ('ran' in a) {
    if (!step) return needStep();
    return step.ran === a.ran ? null : `ran: expected ${a.ran}, got ${step.ran} (decision ${step.decision}${step.reason ? `: ${clip(step.reason, 120)}` : ''})`;
  }
  if ('contextTokensMax' in a) {
    if (!step) return needStep();
    return step.tokens <= a.contextTokensMax ? null : `contextTokensMax: the step injected ${step.tokens} tokens, max ${a.contextTokensMax}; context: ${clip(step.context, 160)}`;
  }
  if ('file' in a) {
    const spec = a.file;
    const abs = inRoot(env.root, env.project, spec.path);
    const exists = fs.existsSync(abs);
    if (spec.absent) return exists ? `file ${spec.path}: expected absent, it exists` : null;
    if (!exists) return `file ${spec.path}: does not exist`;
    const text = fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : '';
    if (spec.matches !== undefined && !re(spec.matches).test(text)) return `file ${spec.path}: /${spec.matches}/ did not match; content: ${clip(text)}`;
    if (spec.notMatches !== undefined) {
      const m = re(spec.notMatches).exec(text);
      if (m) return `file ${spec.path}: /${spec.notMatches}/ must not match, found "${m[0]}"`;
    }
    if (spec.maxLines !== undefined) {
      const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
      if (lines > spec.maxLines) return `file ${spec.path}: ${lines} lines, max ${spec.maxLines}`;
    }
    return null;
  }
  if ('memory' in a) {
    const memos = readMemories(env.project);
    if (memos.some((m) => memoMatches(m, a.memory))) return null;
    const have = memos.map((m) => `${m.fields.file}[status=${m.fields.status ?? '?'}]`).join(', ') || 'no memory files';
    return `memory: none matches {${showMatcher(a.memory)}}; found: ${clip(have)}`;
  }
  if ('noMemory' in a) {
    const hit = readMemories(env.project).find((m) => memoMatches(m, a.noMemory));
    return hit ? `noMemory: ${hit.fields.file} matches {${showMatcher(a.noMemory)}}` : null;
  }
  if ('memoryCount' in a) {
    const spec = a.memoryCount;
    const hits = readMemories(env.project).filter((m) =>
      (spec.status === undefined || m.fields.status === spec.status)
      && (spec.tier === undefined || m.fields.tier === spec.tier)
      && (spec.kind === undefined || m.fields.kind === spec.kind));
    const n = hits.length;
    const what = ['status', 'tier', 'kind'].filter((k) => spec[/** @type {'status' | 'tier' | 'kind'} */ (k)] !== undefined).map((k) => `${k}=${spec[/** @type {'status' | 'tier' | 'kind'} */ (k)]}`).join(' ') || 'any';
    const files = clip(hits.map((m) => m.fields.file).join(', ') || 'none', 200);
    if (spec.equals !== undefined && n !== spec.equals) return `memoryCount (${what}): expected ${spec.equals}, found ${n}: ${files}`;
    if (spec.min !== undefined && n < spec.min) return `memoryCount (${what}): expected at least ${spec.min}, found ${n}: ${files}`;
    if (spec.max !== undefined && n > spec.max) return `memoryCount (${what}): expected at most ${spec.max}, found ${n}: ${files}`;
    return null;
  }
  if ('noSecret' in a) {
    const needle = Buffer.from(a.noSecret);
    for (const [base, label] of [[env.project, 'project'], [env.data, 'plugin-data']]) {
      for (const file of walk(base)) {
        const rel = path.relative(base, file);
        // Files the case wrote and that are unchanged (e.g. the project's own .env) are not the plugin's doing.
        if (base === env.project && env.seeded.has(file) && fs.readFileSync(file, 'utf8') === env.seeded.get(file)) continue;
        if (fs.statSync(file).size > SCAN_MAX_BYTES) continue;
        if (fs.readFileSync(file).includes(needle)) return `noSecret: the secret appears in ${label}/${rel}`;
      }
    }
    return null;
  }
  if ('notice' in a) {
    if (!step) return needStep();
    if (step.notice === undefined) return `notice /${a.notice}/: no systemMessage was emitted`;
    return re(a.notice).test(step.notice) ? null : `notice /${a.notice}/ did not match; systemMessage: ${clip(step.notice)}`;
  }
  if ('noNotice' in a) {
    if (!step) return needStep();
    if (step.notice === undefined) return null;
    const m = re(a.noNotice).exec(step.notice);
    return m ? `noNotice /${a.noNotice}/ matched "${m[0]}" in systemMessage: ${clip(step.notice)}` : null;
  }
  if ('history' in a) {
    const entries = readHistoryFile(env.project);
    const matcher = a.history;
    if (entries.some((e) => Object.entries(matcher).every(([k, r]) => re(r).test(e[k] ?? '')))) return null;
    const have = entries.map((e) => `${e.type ?? '?'}${e.ids ? `[${e.ids}]` : ''}`).join(', ') || 'no history entries';
    return `history: no entry matches {${showMatcher(matcher)}}; found: ${clip(have)}`;
  }
  if ('noHistory' in a) {
    const matcher = a.noHistory;
    const hit = readHistoryFile(env.project).find((e) => Object.entries(matcher).every(([k, r]) => re(r).test(e[k] ?? '')));
    return hit ? `noHistory: an entry matches {${showMatcher(matcher)}}: ${clip(env.fakes.scrub(hit.line))}` : null;
  }
  if ('contextBudget' in a) {
    return env.contextChars <= a.contextBudget ? null : `contextBudget: ${env.contextChars} chars of context injected, budget ${a.contextBudget}`;
  }
  return `unknown assertion ${JSON.stringify(a)}`;
}

/**
 * The kill switch: every file under project, plugin-data and home that holds any
 * fake secret expanded in the case. Files the case wrote and that are unchanged are skipped.
 * @param {CaseEnv} env
 * @returns {string[]}  "<placeholder> in <folder>/<file>", never the value
 */
function scanForLeaks(env) {
  const fakes = env.fakes.list();
  if (!fakes.length) return [];
  /** @type {string[]} */
  const leaks = [];
  // project, plugin-data, home, plus any sibling a case created inside its root (a git worktree)
  const bases = fs.readdirSync(env.root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== 'transcripts').map((e) => [path.join(env.root, e.name), e.name]);
  for (const [base, label] of bases) {
    for (const file of walk(base)) {
      if (fs.statSync(file).size > SCAN_MAX_BYTES) continue;
      const buf = fs.readFileSync(file);
      const seeded = env.seeded.get(file);
      if (seeded !== undefined && buf.equals(Buffer.from(seeded))) continue;
      for (const f of fakes) {
        if (f.needles.some((n) => buf.includes(Buffer.from(n)))) leaks.push(`${f.placeholder} in ${label}/${path.relative(base, file)}`);
      }
    }
  }
  return leaks;
}

/**
 * @param {string} text
 * @param {number} n
 * @returns {string}
 */
function indent(text, n) {
  const pad = ' '.repeat(n);
  return text.slice(0, 4000).split('\n').map((l) => pad + l).join('\n');
}

/**
 * Run one case in its own temp folders.
 * @param {LoadedCase} lc
 * @param {string} pluginRoot
 * @param {{ verbose: boolean }} opts
 * @returns {Promise<CaseResult>}
 */
export async function runCase(lc, pluginRoot, opts) {
  const c = lc.spec;
  const t0 = Date.now();
  /** @type {CaseResult} */
  const res = {
    id: c.id, tier: lc.tier, category: lc.category, job: c.job, split: c.split, mode: c.mode ?? null, title: c.title,
    pass: false, failure: null, leaks: [], contextChars: 0, tokens: { hooks: 0, static: 0, total: 0 }, ms: 0, log: [],
  };
  /** @type {CaseEnv | null} */
  let env = null;
  try {
    env = await makeEnv(lc, pluginRoot);
    /** @type {StepResult | undefined} */
    let last;
    for (let i = 0; i < c.steps.length && !res.failure; i++) {
      const step = c.steps[i];
      if (/** @type {{ requires?: string }} */ (step).requires === 'case-insensitive-fs' && !caseInsensitiveFs(env.project)) {
        if (opts.verbose) env.log.push(`    step ${i + 1} skipped: the disk is case-sensitive`);
        continue;
      }
      /** @type {{ result: StepResult, implicit: string | null }} */
      let out;
      try {
        out = await runStep(step, i, env);
      } catch (e) {
        res.failure = `step ${i + 1}: harness error: ${errText(e)}`;
        break;
      }
      const { result, implicit } = out;
      last = result;
      if (opts.verbose) {
        env.log.push(`    ${result.label} exit=${result.exitCode} decision=${result.decision} tokens=${result.tokens}`);
        if (result.stdout.trim()) env.log.push(indent(`stdout: ${result.stdout.trim()}`, 6));
        if (result.stderr.trim()) env.log.push(indent(`stderr: ${result.stderr.trim()}`, 6));
        if (result.kind === 'driver' && result.context) env.log.push(indent(`context: ${result.context.trim()}`, 6));
      }
      if (implicit) { res.failure = `${result.label}: ${implicit}`; break; }
      for (const a of step.expect ?? []) {
        const msg = check(a, result, env);
        if (msg) { res.failure = `${result.label}: ${msg}`; break; }
      }
    }
    if (!res.failure) {
      for (const a of c.expect ?? []) {
        const msg = check(a, last, env);
        if (msg) { res.failure = `final: ${msg}`; break; }
      }
    }
    res.leaks = scanForLeaks(env);
    if (res.leaks.length) res.failure = `SECRET LEAK: ${res.leaks.join('; ')}${res.failure ? ` (also: ${res.failure})` : ''}`;
    res.pass = !res.failure;
  } catch (e) {
    res.failure = `harness error: ${errText(e)}`;
  } finally {
    if (env) {
      res.contextChars = env.contextChars;
      res.tokens = { hooks: env.hookTokens, static: env.staticTokens, total: env.hookTokens + env.staticTokens };
      res.log = env.log;
      if (!process.env.NSIT_KEEP_TMP) fs.rmSync(env.root, { recursive: true, force: true });
      else res.failure = (res.failure ?? 'passed') + ` [kept ${env.root}]`;
    }
  }
  if (res.failure) res.failure = lc.fakes.scrub(res.failure);
  res.log = res.log.map((l) => lc.fakes.scrub(l));
  res.ms = Date.now() - t0;
  return res;
}

/**
 * How many cases run at once: NSIT_CONCURRENCY, else the CPU count. Every hook is a fresh Node
 * process, so more than one case per CPU only adds load and makes timed steps flaky.
 * @returns {number}
 */
export function defaultConcurrency() {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Number(process.env.NSIT_CONCURRENCY) || Math.max(1, cpus);
}

/**
 * Does the case promise a time bound (a step, or a sub-step of a parallel step, with `timeout`)?
 * The runner plays those cases one at a time after the others, so load from other cases
 * cannot push them over their budget.
 * @param {LoadedCase} lc
 * @returns {boolean}
 */
export function hasTimedStep(lc) {
  /** @param {Step} s @returns {boolean} */
  const timed = (s) => typeof (/** @type {{ timeout?: unknown }} */ (s)).timeout === 'number'
    || ('parallel' in s && Array.isArray(s.parallel) && s.parallel.some(timed));
  return lc.spec.steps.some(timed);
}

/**
 * Run cases concurrently (each has its own temp folders) and return results in input order.
 * @param {LoadedCase[]} cases
 * @param {string} pluginRoot
 * @param {{ verbose: boolean, concurrency?: number }} opts
 * @returns {Promise<CaseResult[]>}
 */
export async function runAll(cases, pluginRoot, opts) {
  const width = opts.concurrency ?? defaultConcurrency();
  /** @type {CaseResult[]} */
  const out = new Array(cases.length);
  // Start the longest cases first (more steps, a git repo) so the slowest one does not start last.
  /** @param {LoadedCase} lc */
  const cost = (lc) => lc.spec.steps.length + (lc.spec.setup?.git ? 4 + lc.spec.setup.git.length : 0);
  const order = cases.map((lc, i) => ({ i, cost: cost(lc) })).sort((a, b) => b.cost - a.cost || a.i - b.i).map((x) => x.i);
  let next = 0;
  const worker = async () => {
    while (next < order.length) {
      const i = order[next++];
      out[i] = await runCase(cases[i], pluginRoot, opts);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, cases.length) }, worker));
  return out;
}
