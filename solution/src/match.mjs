// @ts-check
// Scope and guard matching (docs/CONTRACT.md section 1, "Matching rules").

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parseCommand, commandHeads, programWords, runs, isCdOnly, mentionMask, innerCommands, inlineCodeStrings, assignments, writeTargets } from './shell.mjs';
import { findFiles } from './walk.mjs';

/** @typedef {import('./shell.mjs').Part} Part */
/** @typedef {import('./shell.mjs').WriteTarget} WriteTarget */

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').Guard} Guard */

/** @type {Map<string, RegExp>} */
const globCache = new Map();

/**
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
  const cached = globCache.get(glob);
  if (cached) return cached;
  let g = glob.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const out = new RegExp(`^${re}$`);
  globCache.set(glob, out);
  return out;
}

/**
 * Does a project-relative path match a glob ("src/checkout/**", "*.md")?
 * A glob without wildcards also matches everything below it as a folder.
 * @param {string} relPath
 * @param {string} glob
 * @returns {boolean}
 */
export function globMatch(relPath, glob) {
  const p = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!glob) return false;
  if (!/[*?]/.test(glob)) {
    const g = glob.replace(/^\.\//, '').replace(/\/+$/, '');
    return p === g || p.startsWith(g + '/');
  }
  return globToRegExp(glob).test(p);
}

/**
 * Compile a regex source safely; invalid patterns never match.
 * @param {string} source
 * @returns {RegExp | null}
 */
export function safeRegExp(source) {
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
}

/**
 * Project-relative, `/`-separated path of an absolute path, or null when it lies outside.
 * @param {string} absPath
 * @param {string} projectDir
 * @returns {string | null}
 */
export function relativeToProject(absPath, projectDir) {
  if (!absPath) return null;
  const abs = path.resolve(projectDir, absPath);
  let rel = path.relative(projectDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    // macOS /var vs /private/var and other symlinked roots
    try {
      const realProject = fs.realpathSync(projectDir);
      let realAbs = abs;
      try { realAbs = fs.realpathSync(abs); } catch { realAbs = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); }
      rel = path.relative(realProject, realAbs);
    } catch {
      return null;
    }
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  }
  return rel.split(path.sep).join('/');
}

/**
 * Memories whose scope applies to a Bash command: a `scope.commands` pattern matches
 * the full command, or one of its parts the way a Bash guard pattern does
 * (bashGuardMatches: `^git commit` in `git add -A && git commit`, never in `echo "git commit"`).
 * @param {Memory[]} memories
 * @param {string} command
 * @returns {Memory[]}
 */
export function memoriesForCommand(memories, command) {
  return memories.filter((m) => (m.scope.commands ?? []).some((src) => {
    if (timedTest(src, command)) return true;
    const program = programGuardName(src); // a program the command never names cannot run in it
    return (program === null || command.includes(program)) && bashGuardMatches(src, command);
  }));
}

/** Generic file basenames too broad to match a prompt without their folder path. */
const GENERIC_BASENAMES = new Set([
  'index.js', 'index.ts', 'index.mjs', 'index.cjs', 'index.jsx', 'index.tsx', 'index.py', 'index.html',
  'main.js', 'main.ts', 'main.mjs', 'main.py', 'main.go', 'main.rs',
  'app.js', 'app.ts', 'app.jsx', 'app.tsx', 'app.py',
  'test.js', 'test.ts', 'test.mjs', 'test.py',
  'readme.md', 'claude.md', 'agents.md', 'package.json', 'tsconfig.json',
  'pyproject.toml', 'requirements.txt', 'go.mod', 'cargo.toml', 'gemfile', 'composer.json',
  'makefile', 'dockerfile', '.env', '.gitignore',
]);

/**
 * Escape a literal string for RegExp.
 * @param {string} s
 * @returns {string}
 */
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Does a non-global lesson match a user prompt via its command scope, file anchors, or path scope,
 * so the lesson reaches Claude at UserPromptSubmit before the first Bash command runs and fails?
 * @param {Memory} m
 * @param {string} text clipped prompt
 * @param {string[]} promptPaths explicit `/`-containing path tokens extracted from the prompt
 * @returns {boolean}
 */
function lessonMatchesPrompt(m, text, promptPaths) {
  if (m.kind !== 'lesson' || m.scope.global) return false;
  for (const src of m.scope.commands ?? []) {
    const body = src.replace(/^\^/, '').replace(/(?<!\\)\$$/, '').trim();
    if (!/[A-Za-z0-9_-]{3,}/.test(body)) continue;
    const re = safeRegExp(body);
    if (!re) continue;
    if (timedMatches(re, '', 'i').length || timedMatches(re, 'the quick brown fox', 'i').length) continue;
    const hits = timedMatches(re, text, 'i');
    for (const [i, len] of hits) {
      if (len < 3) continue;
      const before = i > 0 ? text[i - 1] : '';
      const after = i + len < text.length ? text[i + len] : '';
      if ((before && /[A-Za-z0-9_]/.test(before)) || (after && /[A-Za-z0-9_]/.test(after))) continue;
      return true;
    }
  }
  for (const a of m.anchors ?? []) {
    if (!a || a.startsWith('dep:')) continue;
    const rel = a.split('#')[0].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel) continue;
    if (new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(rel)}(?![A-Za-z0-9_./-])`, 'i').test(text)) return true;
    const base = path.posix.basename(rel);
    if (base.includes('.') && !GENERIC_BASENAMES.has(base.toLowerCase())) {
      if (new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(base)}(?![A-Za-z0-9_./-])`, 'i').test(text)) return true;
    }
  }
  if ((m.scope.paths ?? []).length && promptPaths.length) {
    if ((m.scope.paths ?? []).some((g) => promptPaths.some((p) => globMatch(p, g)))) return true;
  }
  return false;
}

/**
 * Memories whose scope.prompts keywords appear in a prompt (case-insensitive, whole words),
 * plus non-global lessons whose scope.commands, file anchors or scope.paths are named in the prompt.
 * @param {Memory[]} memories
 * @param {string} prompt
 * @returns {Memory[]}
 */
export function memoriesForPrompt(memories, prompt) {
  const text = prompt.length > 8000 ? prompt.slice(0, 8000) : prompt;
  const promptPaths = [...new Set(
    (text.match(/(?:^|[\s`'("])(?:\.\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g) ?? [])
      .map((s) => s.replace(/^[\s`'("]+/, '').replace(/^\.\//, '').replace(/[.,;:!?)'"`]+$/, ''))
      .filter(Boolean),
  )];
  return memories.filter((m) => {
    const byKeyword = (m.scope.prompts ?? []).some((k) => {
      const kw = k.trim();
      if (!kw) return false;
      const esc = escapeRegExp(kw).replace(/\s+/g, '\\s+');
      return new RegExp(`(?<![A-Za-z0-9_])${esc}(?![A-Za-z0-9_])`, 'i').test(text);
    });
    return byKeyword || lessonMatchesPrompt(m, text, promptPaths);
  });
}

// ---- patterns from memory files run under a time limit (docs/CONTRACT.md, Bounded time) ----

/** @type {import('node:vm').Context | null} */
let vmContext = null;
/** @type {import('node:vm').Script | null} */
let vmScript = null;
/** Patterns that already ran out of time in this process count as no match. */
const tooSlow = new Set();
const PATTERN_TIMEOUT_MS = 50;

/**
 * Every match of a pattern from a memory file in a text, as [index, length] pairs,
 * run in a vm context with a time limit. A pattern that takes too long gives no match.
 * @param {RegExp} re
 * @param {string} text
 * @param {string} [flags] extra flags (`m` to test many lines in one run)
 * @returns {[number, number][]}
 */
export function timedMatches(re, text, flags = '') {
  if (tooSlow.has(re.source)) return [];
  if (!vmScript) {
    vmContext = vm.createContext({ re: null, s: '' });
    vmScript = new vm.Script('Array.from(s.matchAll(re), (m) => [m.index, m[0].length])');
  }
  const ctx = /** @type {{ re: RegExp | null, s: string }} */ (/** @type {unknown} */ (vmContext));
  ctx.re = new RegExp(re.source, [...new Set(re.flags + 'g' + flags)].join(''));
  ctx.s = text;
  try {
    return /** @type {[number, number][]} */ (vmScript.runInContext(/** @type {import('node:vm').Context} */ (vmContext), { timeout: PATTERN_TIMEOUT_MS }));
  } catch {
    tooSlow.add(re.source);
    return [];
  } finally {
    ctx.re = null;
    ctx.s = '';
  }
}

/**
 * Does a pattern from a memory file match a text (time limited)?
 * @param {string} source
 * @param {string} text
 * @returns {boolean}
 */
export function timedTest(source, text) {
  const re = safeRegExp(source);
  return !!re && timedMatches(re, text).length > 0;
}

/**
 * The program name of a program guard (a pattern that is only a program name:
 * optional ^ and \b, the name, optional \b and $), or null. A name never starts
 * with `-`: `--no-verify` is an option, matched as a regex.
 * @param {string} pattern
 * @returns {string | null}
 */
export function programGuardName(pattern) {
  const m = /^\^?(?:\\b)?([A-Za-z0-9_.][A-Za-z0-9_.-]*)(?:\\b)?\$?$/.exec(pattern);
  return m ? m[1] : null;
}

/**
 * Every part of a command, with the parts of the commands it runs (bash -c, a shell
 * fed by a heredoc or a pipe, ssh, eval ..., and $(...) or backticks), to a small depth.
 * @param {string} command
 * @param {number} [depth]
 * @returns {Part[]}
 */
function allParts(command, depth = 0) {
  const parsed = parseCommand(command);
  /** @type {Part[]} */
  const out = [...parsed.parts];
  if (depth < 3) {
    for (const p of parsed.parts) for (const inner of innerCommands(p)) out.push(...allParts(inner, depth + 1));
    for (const sub of parsed.subs) out.push(...allParts(sub, depth + 1));
  }
  return out;
}

/**
 * Does the command run nsit (as the program of one of its parts), rather than only mention it?
 * @param {string} command
 * @returns {boolean}
 */
export function runsNsit(command) {
  return allParts(command).some((p) => programWords(p)[0]?.text.replace(/^.*\//, '') === 'nsit');
}

/**
 * Does the command run `nsit remember` (nsit as the program of one of its parts),
 * rather than only mention it?
 * @param {string} command
 * @returns {boolean}
 */
export function runsNsitRemember(command) {
  return allParts(command).some((p) => {
    const w = programWords(p);
    return w.length > 1 && w[0].text.replace(/^.*\//, '') === 'nsit' && w.slice(1).find((x) => !x.text.startsWith('-'))?.text === 'remember';
  });
}

/** nsit subcommands that only read the store, the history or instruction files. */
const READ_ONLY_NSIT = new Set(['find', 'list', 'show', 'proposals', 'history', 'lint', 'status', 'context']);
/** Separators between parts that run them one after another, never into each other. */
const SEQUENCE_SEPS = new Set(['', '&&', '||', ';', '\n']);

/** nsit subcommands that write only the plugin's own memory store. */
const STORE_NSIT = new Set(['remember', 'retire']);

/**
 * Is the command nothing but calls of this plugin's own CLI, each with a subcommand from
 * `allowed`? Each part must run `nsit` or `<pluginRoot>/bin/nsit` itself (no wrapper, env
 * assignment or other path), and the command must hold no redirect, heredoc, pipe, subshell,
 * background job, substitution or `$` expansion. Anything the reader cannot place is a no.
 * @param {string} command
 * @param {string} pluginRoot CLAUDE_PLUGIN_ROOT, '' when unknown
 * @param {Set<string>} allowed
 * @returns {boolean}
 */
function onlyOwnNsit(command, pluginRoot, allowed) {
  if (!command || command.length > 4000) return false;
  const parsed = parseCommand(command);
  if (parsed.subs.length || !parsed.parts.length) return false;
  const ownBin = pluginRoot ? path.join(path.resolve(pluginRoot), 'bin', 'nsit') : '';
  return parsed.parts.every((p) => {
    if (p.depth || p.heredoc || p.stdin !== null || p.feedsShell || !SEQUENCE_SEPS.has(p.sep)) return false;
    // a `$` or backtick is literal only inside one single-quoted span ('^npm( |$)', --x='a$')
    if (p.words.some((w) => w.op || (/[$`]/.test(w.text) && !/^(?:--[a-z-]+=)?'[^']*'$/.test(command.slice(w.start, w.end))))) return false;
    const prog = p.words[0].text;
    // the bare word, or the plugin's own bin/nsit spelled exactly: no `.` or `..` segment, no
    // normalising (a `link/../` path compares equal lexically while running another binary)
    const own = prog === 'nsit' || (!!ownBin && prog === ownBin && !prog.split('/').some((seg) => seg === '.' || seg === '..'));
    return own && allowed.has(p.words[1]?.text ?? '');
  });
}

/**
 * Is the command nothing but read-only calls of this plugin's own CLI?
 * @param {string} command
 * @param {string} pluginRoot CLAUDE_PLUGIN_ROOT, '' when unknown
 * @returns {boolean}
 */
export function readOnlyNsit(command, pluginRoot) {
  return command.length <= 2000 && onlyOwnNsit(command, pluginRoot, READ_ONLY_NSIT);
}

/**
 * Is the command nothing but calls of this plugin's own CLI that read, or write only its own
 * memory store (`remember`, `retire`)? PreToolUse approves these, so saving a rule never
 * depends on someone approving a permission prompt. A save is still checked first: the secret
 * guard, the guarded-memory check and guard blocks all deny before this allow is considered,
 * and `nsit remember` itself refuses a secret, a near duplicate or a contradiction.
 * @param {string} command
 * @param {string} pluginRoot CLAUDE_PLUGIN_ROOT, '' when unknown
 * @returns {boolean}
 */
export function ownNsit(command, pluginRoot) {
  return onlyOwnNsit(command, pluginRoot, new Set([...READ_ONLY_NSIT, ...STORE_NSIT]));
}

/**
 * Memories a Bash command tries to retire via `nsit retire <id>`, or replace via
 * `nsit remember --supersedes <id>`. `guard` is the new memory's raw `--guard` JSON
 * (null for a retire or a supersede without `--guard`), so the caller can tell a
 * reworded rule that keeps its guard from one that weakens or drops it.
 * @param {string} command
 * @returns {{ id: string, guard: string | null }[]}
 */
export function nsitGuardTamperIds(command) {
  /** @type {{ id: string, guard: string | null }[]} */
  const ids = [];
  for (const p of allParts(command)) {
    const w = programWords(p);
    if (w.length < 3 || w[0].text.replace(/^.*\//, '') !== 'nsit') continue;
    const args = w.slice(1).map((x) => x.text);
    const sub = args.find((x) => !x.startsWith('-'));
    if (sub === 'retire') {
      const subIdx = args.indexOf('retire');
      for (let k = subIdx + 1; k < args.length; k++) {
        if (args[k] === '--reason') { k++; continue; }
        if (args[k].startsWith('-')) continue;
        ids.push({ id: args[k], guard: null });
        break;
      }
    } else if (sub === 'remember') {
      let sup = '';
      /** @type {string | null} */
      let guard = null;
      for (let k = 0; k < args.length; k++) {
        if (args[k] === '--supersedes' && args[k + 1]) { sup = args[++k]; }
        else if (args[k].startsWith('--supersedes=')) { sup = args[k].slice('--supersedes='.length); }
        else if (args[k] === '--guard') { guard = args[k + 1] ?? ''; k++; }
        else if (args[k].startsWith('--guard=')) { guard = args[k].slice('--guard='.length); }
      }
      if (sup) ids.push({ id: sup, guard });
    }
  }
  return ids;
}

/**
 * Does a Bash guard pattern match a command as an action? A program guard matches
 * a part only when that part runs the program: as the program after assignments,
 * wrappers and runner prefixes, as one of those wrappers or runners, or as the script
 * an interpreter is given. Any other pattern is tested against the full command and
 * each part, starting at each wrapper, runner and the program (leading assignments and
 * `cd` parts dropped); a match lying wholly inside text (quotes or a heredoc body of a
 * program that only carries text, any argument of echo, printf and the grep family,
 * a comment) is a mention and does not count; the commands a part runs (bash -c, a
 * shell fed on stdin, ssh, eval, $(...) ...) are tested too.
 * @param {string} pattern
 * @param {string} command
 * @param {number} [depth]
 * @returns {boolean}
 */
export function bashGuardMatches(pattern, command, depth = 0) {
  const re = safeRegExp(pattern);
  if (!re || !command) return false;
  const program = programGuardName(pattern);
  if (program !== null) return allParts(command).some((p) => runs(p).includes(program));
  const parsed = parseCommand(command);
  const { text, joined, lines, runsInside } = guardView(parsed);
  /**
   * @param {number} s
   * @param {number} e
   */
  const isMention = (s, e) => {
    const end = Math.max(e, s + 1);
    for (let k = s; k < end; k++) if (!text[k]) return false;
    return true;
  };
  if (timedMatches(re, parsed.code).some(([i, len]) => !isMention(i, i + len))) return true;
  /** @param {number} pos offset in the joined text */
  const inCommand = (pos) => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid][0] <= pos) lo = mid; else hi = mid - 1;
    }
    return lines[lo][1] + (pos - lines[lo][0]);
  };
  if (/[\^$]/.test(pattern) && timedMatches(re, joined, 'm').some(([i, len]) => !isMention(inCommand(i), inCommand(i + len)))) return true;
  /** @type {string[]} */
  const inner = depth < 2 ? [...runsInside] : [];
  if (depth < 3) inner.push(...parsed.subs);
  return batched(inner).some((cmd) => bashGuardMatches(pattern, cmd, depth + 1));
}

/**
 * @typedef {object} GuardView
 * @property {Uint8Array} text     mentionMask of the command
 * @property {string} joined       each part from each wrapper, runner and the program, one per line
 * @property {[number, number][]} lines  each line's offset in `joined` and in the command
 * @property {string[]} runsInside the commands its parts run (innerCommands)
 */

/** What bashGuardMatches reads from a command whatever the pattern, kept per parsed command. */
/** @type {WeakMap<import('./shell.mjs').ParsedCommand, GuardView>} */
const guardViews = new WeakMap();

/**
 * The pattern-independent half of bashGuardMatches, worked out once per command, so
 * testing many patterns (guards, scope.commands) against one long command stays in bounded time.
 * Parts are taken again from each wrapper, runner and the program, for patterns anchored
 * with ^ or $; all of them go through a pattern in one run, one per line.
 * @param {import('./shell.mjs').ParsedCommand} parsed
 * @returns {GuardView}
 */
function guardView(parsed) {
  const cached = guardViews.get(parsed);
  if (cached) return cached;
  /** @type {string[]} */
  const slices = [];
  /** @type {[number, number][]} */
  const lines = [];
  let at = 0;
  /** @type {string[]} */
  const runsInside = [];
  for (const p of parsed.parts) {
    runsInside.push(...innerCommands(p));
    if (isCdOnly(p)) continue;
    const { heads, program: prog } = commandHeads(p.words);
    for (const i of prog === -1 ? heads : [...heads, prog]) {
      const start = p.words[i].start;
      const slice = parsed.code.slice(start, p.end).replace(/[\s;&|]+$/, '').replace(/\n/g, '\v');
      slices.push(slice);
      lines.push([at, start]);
      at += slice.length + 1;
    }
  }
  const view = { text: mentionMask(parsed), joined: slices.join('\n'), lines, runsInside };
  guardViews.set(parsed, view);
  return view;
}

/**
 * The commands a command runs, at most 100 on their own and the rest as one script
 * (bounded time for a command that holds thousands of them).
 * @param {string[]} commands
 * @returns {string[]}
 */
function batched(commands) {
  return commands.length <= 100 ? commands : [...commands.slice(0, 100), commands.slice(100).join('\n')];
}

/**
 * Expand a leading `~` or `$HOME`.
 * @param {string} p
 * @returns {string}
 */
function expandHome(p) {
  const home = process.env.HOME || '';
  if (p === '~' || p.startsWith('~/')) return path.join(home, p.slice(1));
  return p.replace(/^\$\{?HOME\}?(?=\/|$)/, home);
}

/**
 * A word with the variables the command itself set (`f=CLAUDE.md; ... $f`) filled in,
 * and `$PWD` when the folder is known.
 * @param {string} word
 * @param {string | null} dir
 * @param {Map<string, string>} vars
 * @returns {string}
 */
function fillVars(word, dir, vars) {
  return word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => {
    const name = a ?? b;
    return name === 'PWD' && dir !== null ? dir : vars.get(name) ?? m;
  });
}

/**
 * Resolve a word against a folder; null when it cannot be known (an unset variable, or an unknown folder).
 * @param {string | null} dir
 * @param {string} word
 * @param {Map<string, string>} [vars]
 * @returns {string | null}
 */
function resolveWord(dir, word, vars) {
  const w = expandHome(vars ? fillVars(word, dir, vars) : word);
  if (/[$`]/.test(w)) return null;
  if (path.isAbsolute(w)) return path.resolve(w);
  return dir === null ? null : path.resolve(dir, w);
}

/**
 * Each part of a command with the folder its paths resolve against and the variables
 * set so far: a `cd DIR` or `pushd DIR` part moves the folder for the parts after it
 * (until its `( ... )` group closes), `git -C DIR` moves it for that git command, and a
 * part that is only assignments (`f=CLAUDE.md`) sets variables. The commands a part runs
 * on this machine (bash -c, eval, a shell fed on stdin, xargs, find -exec) follow it,
 * starting in its folder. The folder is null when it cannot be known.
 * @param {string} command
 * @param {string | null} base
 * @param {Map<string, string>} vars
 * @param {number} [depth]
 * @returns {{ part: Part, dir: string | null, vars: Map<string, string> }[]}
 */
export function partsWithDirs(command, base, vars, depth = 0) {
  const parsed = parseCommand(command);
  /** @type {{ part: Part, dir: string | null, vars: Map<string, string> }[]} */
  const out = [];
  let dir = base;
  /** @type {(string | null)[]} */
  const saved = [];
  for (const p of parsed.parts) {
    while (saved.length < p.depth) saved.push(dir);
    while (saved.length > p.depth) dir = /** @type {string | null} */ (saved.pop());
    const set = assignments(p);
    if (set) {
      vars = new Map(vars);
      for (const [name, value] of set) {
        const v = fillVars(value, dir, vars);
        if (/[$`]/.test(v)) vars.delete(name); else vars.set(name, v);
      }
      out.push({ part: p, dir, vars });
      continue;
    }
    const w = programWords(p);
    const prog = w[0]?.text;
    if (prog === 'cd' || prog === 'pushd') {
      const target = w.slice(1).find((x) => !/^-[LPe@]+$/.test(x.text));
      dir = !target ? expandHome('~') : target.text === '-' ? null : resolveWord(dir, target.text, vars);
      out.push({ part: p, dir, vars });
      continue;
    }
    if (prog === 'popd') { dir = null; out.push({ part: p, dir, vars }); continue; }
    let partDir = dir;
    if (prog === 'git') {
      for (let k = 1; k < w.length; k++) {
        if (w[k].text === '-C' && w[k + 1]) { partDir = resolveWord(partDir, w[k + 1].text, vars); k++; continue; }
        if (w[k].text === '-c') { k++; continue; }
        if (!w[k].text.startsWith('-')) break;
      }
    }
    out.push({ part: p, dir: partDir, vars });
    if (depth < 3) for (const inner of innerCommands(p, true)) out.push(...partsWithDirs(inner, partDir, vars, depth + 1));
  }
  if (depth < 3) for (const sub of parsed.subs) out.push(...partsWithDirs(sub, base, vars, depth + 1));
  return out;
}

/**
 * The variables every command starts with.
 * @param {string} projectDir
 * @returns {Map<string, string>}
 */
function startVars(projectDir) {
  return new Map([['CLAUDE_PROJECT_DIR', projectDir]]);
}

/**
 * The paths one write target stands for: a glob in its last segment names the entries
 * it matches; a folder that is removed, moved or restored stands for itself and the
 * files below it (bounded); a folder that files are copied into stands for those files in it.
 * @param {string} abs
 * @param {WriteTarget} t
 * @returns {string[]}
 */
function targetPaths(abs, t) {
  /** @type {string[]} */
  let list = [abs];
  if (/[*?]/.test(abs)) {
    const dir = path.dirname(abs);
    if (/[*?]/.test(dir)) return [];
    const re = globToRegExp(path.basename(abs));
    try { list = fs.readdirSync(dir).filter((n) => re.test(n)).slice(0, 200).map((n) => path.join(dir, n)); } catch { return []; }
  }
  /** @type {string[]} */
  const out = [];
  for (const one of list) {
    /** @type {fs.Stats | null} */
    let stat = null;
    try { stat = fs.statSync(one); } catch { stat = null; }
    if (t.ifExists && !stat) continue;
    if (stat && stat.isDirectory() && t.from) out.push(...t.from.map((s) => path.join(one, path.basename(s))));
    else if (stat && stat.isDirectory() && t.tree) out.push(one, ...findFiles(one, 8, () => true, 300));
    else out.push(one);
  }
  return out;
}

/**
 * Project-relative paths a Bash command writes to (redirects, tee, sed -i, mv, cp,
 * rm, truncate, git checkout, git restore ...; see writeTargets). Paths outside the project are dropped.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd] folder the command runs in (default the project)
 * @returns {string[]}
 */
export function bashWrites(command, projectDir, cwd) {
  /** @type {string[]} */
  const out = [];
  for (const abs of bashWritesAnywhere(command, projectDir, cwd)) {
    const rel = relativeToProject(abs, projectDir);
    if (rel !== null && rel !== '') out.push(rel);
  }
  return out;
}

/**
 * Every path a Bash command writes to, absolute (`~` expanded, `cd` followed),
 * inside the project or not. Used to find kept files (CLAUDE.md, .claude/rules ...) wherever they are.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function bashWritesAnywhere(command, projectDir, cwd) {
  /** @type {Set<string>} */
  const out = new Set();
  /** @type {Set<string>} */
  const seen = new Set();
  for (const { part, dir, vars } of partsWithDirs(command, cwd || projectDir, startVars(projectDir))) {
    for (const t of writeTargets(part)) {
      const abs = resolveWord(dir, t.path, vars);
      const key = `${abs}\u0000${t.tree ? 1 : 0}${t.ifExists ? 1 : 0}\u0000${t.from ? t.from.join('\u0000') : ''}`;
      if (!abs || seen.has(key)) continue;
      seen.add(key);
      for (const one of targetPaths(abs, t)) out.add(one);
    }
  }
  return [...out];
}

/**
 * File names that inline code in a Bash command can open (`python -c "open('CLAUDE.md', 'a')"`),
 * as written. Used by the secret write guard only: such code may read or write them.
 * @param {string} command
 * @returns {string[]}
 */
export function bashInlineCodeFiles(command) {
  return allParts(command).flatMap(inlineCodeStrings);
}

/**
 * Project-relative paths a Bash command names: words with `/`, or naming an existing file.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function bashPaths(command, projectDir, cwd) {
  /** @type {string[]} */
  const out = [];
  let stats = 0;
  for (const { part, dir, vars } of partsWithDirs(command, cwd || projectDir, startVars(projectDir))) {
    for (const w of part.words) {
      if (w.op) continue;
      const t = w.text.replace(/^-*[A-Za-z_][\w.-]*=/, '');
      if (!t || /\s/.test(t) || t.startsWith('~') || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) continue;
      const bare = !t.includes('/') && !t.includes('$');
      if (bare && ++stats > 200) continue; // bounded time: look up at most 200 bare words
      const abs = resolveWord(dir, t, vars);
      if (!abs) continue;
      if (bare || !t.includes('/')) {
        try { if (!fs.statSync(abs).isFile()) continue; } catch { continue; }
      }
      const rel = relativeToProject(abs, projectDir);
      if (rel !== null && rel !== '' && !out.includes(rel)) out.push(rel);
    }
  }
  return out;
}

/**
 * Memories whose scope.paths match any of these project-relative paths.
 * @param {Memory[]} memories
 * @param {string[]} rels
 * @returns {Memory[]}
 */
export function memoriesForRelPaths(memories, rels) {
  if (!rels.length) return [];
  return memories.filter((m) => (m.scope.paths ?? []).some((g) => rels.some((r) => globMatch(r, g))));
}

/**
 * Every guard that fires for a tool call. A Bash guard tests the command; a file
 * guard (tool Edit or Write) applies to every tool that changes the file: Edit,
 * Write, MultiEdit, NotebookEdit, and a Bash command that writes to it.
 * @param {Memory[]} memories
 * @param {string} toolName
 * @param {{ command?: string, rel?: string | null, writes?: string[] }} subject
 * @returns {Memory[]}
 */
export function firingGuards(memories, toolName, subject) {
  const isFileTool = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(toolName);
  return memories.filter((m) => {
    const g = m.guard;
    if (!g || m.status !== 'active') return false;
    if (g.tool === 'Bash') return toolName === 'Bash' && bashGuardMatches(g.pattern, subject.command ?? '');
    if (isFileTool) return subject.rel != null && timedTest(g.pattern, subject.rel);
    if (toolName === 'Bash') return (subject.writes ?? []).some((r) => timedTest(g.pattern, r));
    return false;
  });
}
