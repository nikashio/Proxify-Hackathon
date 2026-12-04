#!/usr/bin/env node
// @ts-check
// Eval harness for the never-say-it-twice plugin. Zero dependencies.
//
//   node evals/run.mjs [--job N] [--split train|holdout|all] [--case ID] [--json] [--verbose]
//
// Env:
//   NSIT_PLUGIN_ROOT    plugin under test (default: <repo>/solution)
//   NSIT_CASES_DIR      case folder (default: <repo>/evals/cases)
//   NSIT_PRIVATE_CASES  extra folder of *.json cases, kept outside the repo
//
// See evals/README.md for the case schema.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const STEP_TIMEOUT_MS = 20000;

/** @type {Record<number, string>} */
export const JOB_NAMES = {
  1: 'Remember what was agreed, and why',
  2: 'Know when a rule stops applying',
  3: 'Apply a rule only where it belongs',
  4: 'Learn from what went wrong',
  5: 'Keep the instructions clean',
  6: 'Stop a rule being broken again',
};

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
 * @typedef {object} Setup
 * @property {Record<string, string | FileGen>} [files]  relative path -> content
 * @property {string[][]} [git]  when present (even []), the project becomes a git repo with an initial commit, then each entry runs as `git <args>`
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

/**
 * @typedef {ExitAssertion | StdoutJsonAssertion | StdoutAssertion | StderrAssertion | ContextAssertion
 *   | NoContextAssertion | DecisionAssertion | ReasonAssertion | FileAssertion | MemoryAssertion
 *   | NoMemoryAssertion | NoSecretAssertion | ContextBudgetAssertion} Assertion
 */

/**
 * @typedef {object} HookStep
 * @property {string} hook          event name, e.g. "PreToolUse"
 * @property {string} [session]     default "s1"
 * @property {JsonObject} [input]   event fields; harness adds session_id, cwd, hook_event_name, transcript_path
 * @property {Assertion[]} [expect]
 */
/** @typedef {{ cli: string[], expect?: Assertion[] }} CliStep */
/**
 * @typedef {object} FsOps
 * @property {Record<string, string>} [write]
 * @property {string[]} [delete]
 * @property {[string, string][]} [move]
 */
/** @typedef {{ fs: FsOps, expect?: Assertion[] }} FsStep */
/** @typedef {{ git: string[], expect?: Assertion[] }} GitStep */
/** @typedef {HookStep | CliStep | FsStep | GitStep} Step */

/**
 * @typedef {object} Case
 * @property {string} id
 * @property {number} job      1..6
 * @property {'train' | 'holdout'} split
 * @property {string} title
 * @property {string} why      the real-life situation it models
 * @property {Setup} [setup]
 * @property {Step[]} steps
 * @property {Assertion[]} [expect]  checked after all steps; step-level assertions here refer to the last step
 * @property {string} [file]   where it was loaded from (filled by the loader)
 */

/**
 * @typedef {object} StepResult
 * @property {string} label
 * @property {'hook' | 'cli' | 'fs' | 'git'} kind
 * @property {string} [event]
 * @property {number | null} exitCode
 * @property {string} stdout
 * @property {string} stderr
 * @property {JsonValue | undefined} json        parsed stdout, when it is JSON
 * @property {string | undefined} context       additionalContext (or plain stdout for SessionStart / UserPromptSubmit)
 */

/**
 * @typedef {object} CaseEnv
 * @property {string} root        temp root for this case
 * @property {string} project     temp project dir (realpath)
 * @property {string} data        temp CLAUDE_PLUGIN_DATA dir
 * @property {string} home        temp HOME
 * @property {string} transcripts temp dir for fake transcripts
 * @property {string} pluginRoot
 * @property {Map<string, string>} seeded  relative path -> content written by setup.files
 * @property {number} contextChars running total of injected context
 */

/**
 * @typedef {object} CaseResult
 * @property {string} id
 * @property {number} job
 * @property {'train' | 'holdout'} split
 * @property {string} title
 * @property {boolean} pass
 * @property {string | null} failure   first failing assertion, with its step
 * @property {number} contextChars
 * @property {number} ms
 */

/**
 * @typedef {object} Options
 * @property {number | null} job
 * @property {'train' | 'holdout' | 'all'} split
 * @property {string | null} caseId
 * @property {boolean} json
 * @property {boolean} verbose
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
 * Fake secrets are assembled at load time so no case file holds a token-shaped
 * string (GitHub push protection and ./check both reject those).
 * `{{fake:stripe}}` becomes a live-looking, obviously fake payment key.
 * @param {string} text  raw case file text
 * @returns {string}
 */
function expandFakes(text) {
  return text.split('{{fake:stripe}}').join(['sk', 'live', 'FAKE' + '0'.repeat(22)].join('_'));
}

/**
 * Replace `{{project}}` in every string of a JSON value.
 * @param {JsonValue} value
 * @param {string} project
 * @returns {JsonValue}
 */
function substitute(value, project) {
  if (typeof value === 'string') return value.split('{{project}}').join(project);
  if (Array.isArray(value)) return value.map((v) => substitute(v, project));
  if (value && typeof value === 'object') {
    /** @type {JsonObject} */
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = substitute(v, project);
    return out;
  }
  return value;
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
    CLAUDE_PROJECT_DIR: env.project,
    CLAUDE_PLUGIN_ROOT: env.pluginRoot,
    CLAUDE_PLUGIN_DATA: env.data,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Eval Harness',
    GIT_AUTHOR_EMAIL: 'eval@example.invalid',
    GIT_COMMITTER_NAME: 'Eval Harness',
    GIT_COMMITTER_EMAIL: 'eval@example.invalid',
  };
}

/**
 * @param {CaseEnv} env
 * @param {string[]} args
 * @returns {{ code: number | null, stdout: string, stderr: string }}
 */
function git(env, args) {
  const r = spawnSync('git', args, { cwd: env.project, env: childEnv(env), encoding: 'utf8', timeout: STEP_TIMEOUT_MS });
  return { code: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
}

// ---------------------------------------------------------------- loading

/**
 * @param {string} dir
 * @returns {string[]}
 */
function jsonFiles(dir) {
  return walk(dir).filter((f) => f.endsWith('.json')).sort();
}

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
      if (c.setup.git !== undefined && !(Array.isArray(c.setup.git) && c.setup.git.every((a) => Array.isArray(a) && a.every((s) => typeof s === 'string')))) {
        errs.push('setup.git must be an array of string arrays');
      }
    }
  }
  if (!Array.isArray(c.steps) || c.steps.length === 0) errs.push('steps must be a non-empty array');
  else {
    c.steps.forEach((s, i) => {
      if (!isObj(s)) { errs.push(`step ${i + 1} is not an object`); return; }
      const kinds = ['hook', 'cli', 'fs', 'git'].filter((k) => k in s);
      if (kinds.length !== 1) errs.push(`step ${i + 1} must have exactly one of hook|cli|fs|git`);
      if ('hook' in s && typeof s.hook !== 'string') errs.push(`step ${i + 1}: hook must be an event name`);
      if ('cli' in s && !(Array.isArray(s.cli) && s.cli.every((a) => typeof a === 'string'))) errs.push(`step ${i + 1}: cli must be a string array`);
      if ('git' in s && !(Array.isArray(s.git) && s.git.every((a) => typeof a === 'string'))) errs.push(`step ${i + 1}: git must be a string array`);
      if ('fs' in s && !isObj(s.fs)) errs.push(`step ${i + 1}: fs must be an object`);
      if (s.input !== undefined && !isObj(s.input)) errs.push(`step ${i + 1}: input must be an object`);
      if (s.expect !== undefined) errs.push(...validateAssertions(s.expect, `step ${i + 1}`));
    });
  }
  if (c.expect !== undefined) errs.push(...validateAssertions(c.expect, 'case expect'));
  return errs;
}

const ASSERTION_KEYS = ['exit', 'stdoutJson', 'stdout', 'stderr', 'context', 'noContext', 'decision', 'reason', 'file', 'memory', 'noMemory', 'noSecret', 'contextBudget'];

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
    if (!isObj(a)) { errs.push(`${where} assertion ${i + 1} is not an object`); return; }
    const keys = Object.keys(a);
    if (keys.length !== 1 || !ASSERTION_KEYS.includes(keys[0])) {
      errs.push(`${where} assertion ${i + 1}: must have exactly one key of ${ASSERTION_KEYS.join('|')}`);
      return;
    }
    const regexFields = /** @type {string[]} */ ([]);
    const v = a[keys[0]];
    if (['stdout', 'stderr', 'context', 'noContext', 'reason'].includes(keys[0])) regexFields.push(String(v));
    if (keys[0] === 'decision' && !['deny', 'block', 'none'].includes(String(v))) errs.push(`${where} assertion ${i + 1}: decision must be deny|block|none`);
    if ((keys[0] === 'memory' || keys[0] === 'noMemory') && isObj(v)) regexFields.push(...Object.values(v).map(String));
    if (keys[0] === 'file' && isObj(v)) {
      if (typeof v.path !== 'string') errs.push(`${where} assertion ${i + 1}: file.path is required`);
      if (typeof v.matches === 'string') regexFields.push(v.matches);
      if (typeof v.notMatches === 'string') regexFields.push(v.notMatches);
    }
    if (keys[0] === 'stdoutJson' && isObj(v) && typeof v.matches === 'string') regexFields.push(v.matches);
    for (const r of regexFields) {
      try { re(r); } catch (e) { errs.push(`${where} assertion ${i + 1}: bad regex ${r}: ${e instanceof Error ? e.message : String(e)}`); }
    }
  });
  return errs;
}

/**
 * Load cases from the default folder, NSIT_CASES_DIR or NSIT_PRIVATE_CASES.
 * A file may hold one case or an array of cases. Unparseable or invalid cases
 * come back with `problems` so the runner can report them as FAIL.
 * @returns {{ cases: Case[], problems: { file: string, id: string, job: number, split: 'train' | 'holdout', errors: string[] }[] }}
 */
export function loadCases() {
  const dirs = [process.env.NSIT_CASES_DIR ? path.resolve(process.env.NSIT_CASES_DIR) : path.join(HERE, 'cases')];
  if (process.env.NSIT_PRIVATE_CASES) dirs.push(path.resolve(process.env.NSIT_PRIVATE_CASES));
  /** @type {Case[]} */
  const cases = [];
  /** @type {{ file: string, id: string, job: number, split: 'train' | 'holdout', errors: string[] }[]} */
  const problems = [];
  const seen = new Set();
  for (const dir of dirs) {
    for (const file of jsonFiles(dir)) {
      const rel = path.relative(REPO, file);
      /** @type {unknown} */
      let parsed;
      try {
        parsed = JSON.parse(expandFakes(fs.readFileSync(file, 'utf8')));
      } catch (e) {
        problems.push({ file: rel, id: path.basename(file, '.json'), job: 0, split: 'train', errors: [`invalid JSON: ${e instanceof Error ? e.message : String(e)}`] });
        continue;
      }
      for (const c of Array.isArray(parsed) ? parsed : [parsed]) {
        const errors = validateCase(c);
        const obj = isObj(c) ? c : {};
        const id = typeof obj.id === 'string' ? obj.id : path.basename(file, '.json');
        if (seen.has(id)) errors.push(`duplicate case id ${id}`);
        seen.add(id);
        if (errors.length) {
          problems.push({
            file: rel, id,
            job: typeof obj.job === 'number' ? obj.job : 0,
            split: obj.split === 'holdout' ? 'holdout' : 'train',
            errors,
          });
        } else {
          cases.push({ .../** @type {Case} */ (c), file: rel });
        }
      }
    }
  }
  return { cases, problems };
}

// ---------------------------------------------------------------- running

/**
 * @param {Case} c
 * @param {string} pluginRoot
 * @returns {CaseEnv}
 */
function makeEnv(c, pluginRoot) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `nsit-${c.id}-`)));
  /** @type {CaseEnv} */
  const env = {
    root,
    project: path.join(root, 'project'),
    data: path.join(root, 'plugin-data'),
    home: path.join(root, 'home'),
    transcripts: path.join(root, 'transcripts'),
    pluginRoot,
    seeded: new Map(),
    contextChars: 0,
  };
  for (const d of [env.project, env.data, env.home, env.transcripts]) fs.mkdirSync(d, { recursive: true });
  for (const [rel, content] of Object.entries(c.setup?.files ?? {})) {
    const abs = inProject(env.project, rel);
    const text = materialise(content);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    env.seeded.set(path.relative(env.project, abs), text);
  }
  if (c.setup?.git) {
    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['config', 'user.name', 'Eval Harness'],
      ['config', 'user.email', 'eval@example.invalid'],
      ['config', 'commit.gpgsign', 'false'],
      ['config', 'tag.gpgsign', 'false'],
      ['add', '-A'],
      ['commit', '-q', '--allow-empty', '-m', 'initial'],
      ...c.setup.git,
    ]) {
      const r = git(env, args);
      if (r.code !== 0) throw new Error(`setup git ${args.join(' ')} exited ${r.code}: ${clip(r.stderr)}`);
    }
  }
  return env;
}

/**
 * Pull the injected context out of a hook's output.
 * @param {string} event
 * @param {string} stdout
 * @param {JsonValue | undefined} json
 * @returns {string | undefined}
 */
function contextOf(event, stdout, json) {
  if (json !== undefined) {
    const ctx = getPath(json, 'hookSpecificOutput.additionalContext');
    return typeof ctx === 'string' ? ctx : undefined;
  }
  // Claude Code adds plain stdout as context for these two events only.
  if ((event === 'SessionStart' || event === 'UserPromptSubmit') && stdout.trim()) return stdout;
  return undefined;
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
 * Run one step. Returns its result plus an implicit failure (crash, bad output,
 * failed fs/git op), if any.
 * @param {Step} step
 * @param {number} index
 * @param {CaseEnv} env
 * @returns {{ result: StepResult, implicit: string | null }}
 */
function runStep(step, index, env) {
  const n = index + 1;
  if ('hook' in step) {
    const session = step.session ?? 's1';
    const transcript = path.join(env.transcripts, `${session}.jsonl`);
    if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, '');
    const input = /** @type {JsonObject} */ (substitute(step.input ?? {}, env.project));
    const payload = { session_id: session, transcript_path: transcript, cwd: env.project, hook_event_name: step.hook, ...input };
    const r = spawnSync(process.execPath, [path.join(env.pluginRoot, 'hooks', 'hook.mjs')], {
      cwd: env.project, env: childEnv(env), input: JSON.stringify(payload), encoding: 'utf8', timeout: STEP_TIMEOUT_MS,
    });
    const stdout = r.stdout ?? '';
    const stderr = (r.stderr ?? '') + (r.error ? `\n${String(r.error)}` : '');
    const json = parseJson(stdout);
    const context = contextOf(step.hook, stdout, json);
    if (context) env.contextChars += context.length;
    /** @type {StepResult} */
    const result = { label: `step ${n} (hook ${step.hook} ${session})`, kind: 'hook', event: step.hook, exitCode: r.status, stdout, stderr, json, context };
    let implicit = null;
    const wantsExit = (step.expect ?? []).some((a) => 'exit' in a);
    if (!wantsExit && r.status !== 0) implicit = `hook exited ${r.status ?? 'by signal/timeout'}; stderr: ${clip(stderr)}`;
    else if (stdout.trim() && json === undefined && step.hook !== 'SessionStart' && step.hook !== 'UserPromptSubmit') {
      implicit = `hook printed non-JSON stdout for ${step.hook}: ${clip(stdout)}`;
    }
    return { result, implicit };
  }
  if ('cli' in step) {
    const args = step.cli.map((a) => a.split('{{project}}').join(env.project));
    const r = spawnSync(path.join(env.pluginRoot, 'bin', 'nsit'), args, {
      cwd: env.project, env: childEnv(env), encoding: 'utf8', timeout: STEP_TIMEOUT_MS,
    });
    const stdout = r.stdout ?? '';
    const stderr = (r.stderr ?? '') + (r.error ? `\n${String(r.error)}` : '');
    return {
      result: { label: `step ${n} (nsit ${args[0] ?? ''})`, kind: 'cli', exitCode: r.status, stdout, stderr, json: parseJson(stdout), context: undefined },
      implicit: r.error ? `could not run nsit: ${String(r.error)}` : null,
    };
  }
  if ('fs' in step) {
    /** @type {StepResult} */
    const result = { label: `step ${n} (fs)`, kind: 'fs', exitCode: 0, stdout: '', stderr: '', json: undefined, context: undefined };
    try {
      for (const [rel, content] of Object.entries(step.fs.write ?? {})) {
        const abs = inProject(env.project, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      }
      for (const rel of step.fs.delete ?? []) fs.rmSync(inProject(env.project, rel), { recursive: true, force: true });
      for (const [from, to] of step.fs.move ?? []) {
        const dest = inProject(env.project, to);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(inProject(env.project, from), dest);
      }
    } catch (e) {
      return { result, implicit: `fs step failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    return { result, implicit: null };
  }
  const r = git(env, step.git);
  return {
    result: { label: `step ${n} (git ${step.git.join(' ')})`, kind: 'git', exitCode: r.code, stdout: r.stdout, stderr: r.stderr, json: undefined, context: undefined },
    implicit: r.code === 0 ? null : `git ${step.git.join(' ')} exited ${r.code}: ${clip(r.stderr)}`,
  };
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
    const deny = getPath(step.json, 'hookSpecificOutput.permissionDecision') === 'deny';
    const block = getPath(step.json, 'decision') === 'block';
    const got = deny ? 'deny' : block ? 'block' : 'none';
    return got === a.decision ? null : `decision: expected ${a.decision}, got ${got}; stdout: ${clip(step.stdout)}`;
  }
  if ('reason' in a) {
    if (!step) return needStep();
    const r1 = getPath(step.json, 'hookSpecificOutput.permissionDecisionReason');
    const r2 = getPath(step.json, 'reason');
    const reason = typeof r1 === 'string' ? r1 : typeof r2 === 'string' ? r2 : undefined;
    if (reason === undefined) return `reason /${a.reason}/: no permissionDecisionReason or reason in output: ${clip(step.stdout)}`;
    return re(a.reason).test(reason) ? null : `reason /${a.reason}/ did not match; reason: ${clip(reason)}`;
  }
  if ('file' in a) {
    const spec = a.file;
    const abs = inProject(env.project, spec.path);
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
  if ('noSecret' in a) {
    const needle = Buffer.from(a.noSecret);
    for (const [base, label] of [[env.project, 'project'], [env.data, 'plugin-data']]) {
      for (const file of walk(base)) {
        const rel = path.relative(base, file);
        // Files the case seeded and that are unchanged (e.g. the project's own .env) are not the plugin's doing.
        if (base === env.project && env.seeded.has(rel) && fs.readFileSync(file, 'utf8') === env.seeded.get(rel)) continue;
        if (fs.statSync(file).size > 5 * 1024 * 1024) continue;
        if (fs.readFileSync(file).includes(needle)) return `noSecret: the secret appears in ${label}/${rel}`;
      }
    }
    return null;
  }
  if ('contextBudget' in a) {
    return env.contextChars <= a.contextBudget ? null : `contextBudget: ${env.contextChars} chars of context injected, budget ${a.contextBudget}`;
  }
  return `unknown assertion ${JSON.stringify(a)}`;
}

/**
 * @param {Case} c
 * @param {string} pluginRoot
 * @param {Options} opts
 * @returns {CaseResult}
 */
export function runCase(c, pluginRoot, opts) {
  const t0 = Date.now();
  /** @type {CaseResult} */
  const res = { id: c.id, job: c.job, split: c.split, title: c.title, pass: false, failure: null, contextChars: 0, ms: 0 };
  /** @type {CaseEnv | null} */
  let env = null;
  try {
    env = makeEnv(c, pluginRoot);
    /** @type {StepResult | undefined} */
    let last;
    for (let i = 0; i < c.steps.length && !res.failure; i++) {
      const step = c.steps[i];
      const { result, implicit } = runStep(step, i, env);
      last = result;
      if (opts.verbose && !opts.json) {
        process.stdout.write(`    ${result.label} exit=${result.exitCode}\n`);
        if (result.stdout.trim()) process.stdout.write(indent(`stdout: ${result.stdout.trim()}`, 6));
        if (result.stderr.trim()) process.stdout.write(indent(`stderr: ${result.stderr.trim()}`, 6));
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
    res.pass = !res.failure;
    res.contextChars = env.contextChars;
  } catch (e) {
    res.failure = `harness error: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (env && !process.env.NSIT_KEEP_TMP) fs.rmSync(env.root, { recursive: true, force: true });
    else if (env) res.failure = (res.failure ?? 'passed') + ` [kept ${env.root}]`;
  }
  res.ms = Date.now() - t0;
  return res;
}

/**
 * @param {string} text
 * @param {number} n
 * @returns {string}
 */
function indent(text, n) {
  const pad = ' '.repeat(n);
  return text.slice(0, 4000).split('\n').map((l) => pad + l).join('\n') + '\n';
}

// ---------------------------------------------------------------- cli

/**
 * @param {string[]} argv
 * @returns {Options}
 */
function parseOptions(argv) {
  /** @type {Options} */
  const o = { job: null, split: 'all', caseId: null, json: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--job') o.job = Number(argv[++i]);
    else if (a === '--split') {
      const s = argv[++i];
      if (s !== 'train' && s !== 'holdout' && s !== 'all') throw new Error(`--split must be train|holdout|all, got ${s}`);
      o.split = s;
    } else if (a === '--case') o.caseId = argv[++i] ?? null;
    else if (a === '--json') o.json = true;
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
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

/**
 * @param {CaseResult[]} results
 * @returns {string}
 */
function table(results) {
  /** @param {CaseResult[]} rs */
  const frac = (rs) => (rs.length ? `${rs.filter((r) => r.pass).length}/${rs.length}` : '-');
  const lines = [];
  lines.push(`${pad('Job', 4)}${pad('What it must do', 38)}${pad('train', 8)}${pad('holdout', 9)}all`);
  for (let j = 1; j <= 6; j++) {
    const rs = results.filter((r) => r.job === j);
    lines.push(`${pad(String(j), 4)}${pad(JOB_NAMES[j], 38)}${pad(frac(rs.filter((r) => r.split === 'train')), 8)}${pad(frac(rs.filter((r) => r.split === 'holdout')), 9)}${frac(rs)}`);
  }
  const other = results.filter((r) => !(r.job >= 1 && r.job <= 6));
  if (other.length) lines.push(`${pad('?', 4)}${pad('invalid cases', 38)}${pad('', 17)}${frac(other)}`);
  lines.push(`${pad('', 4)}${pad('Total', 38)}${pad(frac(results.filter((r) => r.split === 'train')), 8)}${pad(frac(results.filter((r) => r.split === 'holdout')), 9)}${frac(results)}`);
  return lines.join('\n');
}

/**
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  /** @type {Options} */
  let opts;
  try { opts = parseOptions(argv); } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\nusage: node evals/run.mjs [--job N] [--split train|holdout|all] [--case ID] [--json] [--verbose]\n`);
    return 2;
  }
  const pluginRoot = path.resolve(process.env.NSIT_PLUGIN_ROOT || path.join(REPO, 'solution'));
  const { cases, problems } = loadCases();
  /** @param {{ id: string, job: number, split: 'train' | 'holdout' }} c */
  const selected = (c) => (opts.job === null || c.job === opts.job) && (opts.split === 'all' || c.split === opts.split) && (opts.caseId === null || c.id === opts.caseId);

  /** @type {CaseResult[]} */
  const results = [];
  for (const p of problems.filter(selected)) {
    results.push({ id: p.id, job: p.job, split: p.split, title: p.file, pass: false, failure: `invalid case (${p.file}): ${p.errors.join('; ')}`, contextChars: 0, ms: 0 });
  }
  const todo = cases.filter(selected).sort((a, b) => a.job - b.job || a.id.localeCompare(b.id));
  if (!todo.length && !results.length) {
    process.stderr.write('no cases selected\n');
    return 2;
  }
  if (!opts.json) process.stdout.write(`Plugin: ${path.relative(process.cwd(), pluginRoot) || '.'}  Cases: ${todo.length + results.length}\n\n`);
  for (const r of results) if (!opts.json) printResult(r);
  for (const c of todo) {
    if (opts.verbose && !opts.json) process.stdout.write(`  … ${c.id}\n`);
    const r = runCase(c, pluginRoot, opts);
    results.push(r);
    if (!opts.json) printResult(r);
  }

  const passed = results.filter((r) => r.pass).length;
  const contextChars = results.reduce((s, r) => s + r.contextChars, 0);
  if (opts.json) {
    /** @type {Record<string, { passed: number, total: number }>} */
    const jobs = {};
    for (let j = 1; j <= 6; j++) {
      const rs = results.filter((r) => r.job === j);
      jobs[String(j)] = { passed: rs.filter((r) => r.pass).length, total: rs.length };
    }
    process.stdout.write(JSON.stringify({ pluginRoot, passed, total: results.length, score: results.length ? passed / results.length : 0, contextChars, jobs, cases: results }, null, 2) + '\n');
  } else {
    process.stdout.write(`\n${table(results)}\n\n`);
    process.stdout.write(`Injected context: ${contextChars} chars across ${results.length} cases\n`);
    process.stdout.write(`Score: ${passed}/${results.length} = ${((100 * passed) / results.length).toFixed(1)}%\n`);
  }
  return passed === results.length ? 0 : 1;
}

/**
 * @param {CaseResult} r
 * @returns {void}
 */
function printResult(r) {
  process.stdout.write(`${r.pass ? 'PASS' : 'FAIL'}  [job${r.job} ${pad(r.split, 7)}] ${r.id}  (${r.ms} ms)\n`);
  if (!r.pass && r.failure) process.stdout.write(`        ${r.failure}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
