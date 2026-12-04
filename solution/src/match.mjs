// @ts-check
// Scope and guard matching (docs/CONTRACT.md section 1, "Matching rules").

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parseCommand, programIndex, programWords, isCdOnly, carriesTextOnly, innerCommands, writeTargets } from './shell.mjs';

/** @typedef {import('./shell.mjs').Part} Part */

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
 * Memories whose scope applies to a Bash command.
 * @param {Memory[]} memories
 * @param {string} command
 * @returns {Memory[]}
 */
export function memoriesForCommand(memories, command) {
  return memories.filter((m) => (m.scope.commands ?? []).some((src) => timedTest(src, command)));
}

/**
 * Memories whose scope applies to a file path (absolute, inside projectDir).
 * @param {Memory[]} memories
 * @param {string} absPath
 * @param {string} projectDir
 * @returns {Memory[]}
 */
export function memoriesForPath(memories, absPath, projectDir) {
  const rel = relativeToProject(absPath, projectDir);
  if (rel === null) return [];
  return memories.filter((m) => (m.scope.paths ?? []).some((g) => globMatch(rel, g)));
}

/**
 * Memories whose scope.prompts keywords appear in a prompt (case-insensitive, whole words).
 * @param {Memory[]} memories
 * @param {string} prompt
 * @returns {Memory[]}
 */
export function memoriesForPrompt(memories, prompt) {
  return memories.filter((m) =>
    (m.scope.prompts ?? []).some((k) => {
      const kw = k.trim();
      if (!kw) return false;
      const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      return new RegExp(`(?<![A-Za-z0-9_])${esc}(?![A-Za-z0-9_])`, 'i').test(prompt);
    }),
  );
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
 * @returns {[number, number][]}
 */
export function timedMatches(re, text) {
  if (tooSlow.has(re.source)) return [];
  if (!vmScript) {
    vmContext = vm.createContext({ re: null, s: '' });
    vmScript = new vm.Script('Array.from(s.matchAll(re), (m) => [m.index, m[0].length])');
  }
  const ctx = /** @type {{ re: RegExp | null, s: string }} */ (/** @type {unknown} */ (vmContext));
  ctx.re = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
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
 * optional ^ and \b, the name, optional \b and $), or null.
 * @param {string} pattern
 * @returns {string | null}
 */
export function programGuardName(pattern) {
  const m = /^\^?(?:\\b)?([A-Za-z0-9_.-]+)(?:\\b)?\$?$/.exec(pattern);
  return m ? m[1].replace(/\\\./g, '.') : null;
}

/**
 * Every part of a command, with the parts of the commands it runs (bash -c, ssh,
 * eval ..., and $(...) or backticks), to a small depth.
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

/**
 * Does a Bash guard pattern match a command as an action? A program guard matches
 * a part only when that part runs the program (after assignments, wrappers and
 * runner prefixes). Any other pattern is tested against the full command and each
 * part (leading assignments, wrappers, runners and `cd` parts dropped); a match lying
 * wholly inside quotes or a heredoc body of a program that only carries text (echo,
 * grep, git commit ...) is a mention and does not count; the commands a part runs
 * (bash -c, ssh, eval, $(...) ...) are tested too.
 * @param {string} pattern
 * @param {string} command
 * @param {number} [depth]
 * @returns {boolean}
 */
export function bashGuardMatches(pattern, command, depth = 0) {
  const re = safeRegExp(pattern);
  if (!re || !command) return false;
  const program = programGuardName(pattern);
  if (program !== null) {
    return allParts(command).some((p) => {
      const w = programWords(p);
      return w.length > 0 && w[0].text.replace(/^.*\//, '') === program;
    });
  }
  const parsed = parseCommand(command);
  /** @param {number} pos */
  const partAt = (pos) => parsed.parts.find((p) => pos >= p.start && pos < p.end);
  /**
   * @param {number} s
   * @param {number} e
   */
  const isMention = (s, e) => {
    const end = Math.max(e, s + 1);
    for (let k = s; k < end; k++) if (!parsed.masked[k]) return false;
    const p = partAt(s);
    return !!p && carriesTextOnly(p);
  };
  /**
   * @param {string} slice
   * @param {number} offset
   */
  const anyAction = (slice, offset) => timedMatches(re, slice).some(([i, len]) => !isMention(offset + i, offset + i + len));
  if (anyAction(command, 0)) return true;
  for (const p of parsed.parts) {
    if (isCdOnly(p)) continue;
    const i = programIndex(p.words);
    if (i === -1) continue;
    const start = p.words[i].start;
    if (anyAction(command.slice(start, p.end).replace(/[\s;&|]+$/, ''), start)) return true;
    if (depth < 2) for (const inner of innerCommands(p)) if (bashGuardMatches(pattern, inner, depth + 1)) return true;
  }
  if (depth < 3) for (const sub of parsed.subs) if (bashGuardMatches(pattern, sub, depth + 1)) return true;
  return false;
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
 * Resolve a word against a folder; null when it cannot be known (a variable, or an unknown folder).
 * @param {string | null} dir
 * @param {string} word
 * @returns {string | null}
 */
function resolveWord(dir, word) {
  const w = expandHome(word);
  if (/[$`]/.test(w)) return null;
  if (path.isAbsolute(w)) return path.resolve(w);
  return dir === null ? null : path.resolve(dir, w);
}

/**
 * Each part of a command with the folder its paths resolve against: a `cd DIR` or
 * `pushd DIR` part moves it for the parts after it (until its `( ... )` group closes),
 * and `git -C DIR` moves it for that git command. null when the folder cannot be known.
 * @param {string} command
 * @param {string} base
 * @returns {{ part: Part, dir: string | null }[]}
 */
export function partsWithDirs(command, base) {
  const parsed = parseCommand(command);
  /** @type {{ part: Part, dir: string | null }[]} */
  const out = [];
  /** @type {string | null} */
  let dir = base;
  /** @type {(string | null)[]} */
  const saved = [];
  for (const p of parsed.parts) {
    while (saved.length < p.depth) saved.push(dir);
    while (saved.length > p.depth) dir = /** @type {string | null} */ (saved.pop());
    const w = programWords(p);
    const prog = w[0]?.text;
    if (prog === 'cd' || prog === 'pushd') {
      const target = w.slice(1).find((x) => !/^-[LPe@]+$/.test(x.text));
      dir = !target ? expandHome('~') : target.text === '-' ? null : resolveWord(dir, target.text);
      out.push({ part: p, dir });
      continue;
    }
    if (prog === 'popd') { dir = null; out.push({ part: p, dir }); continue; }
    let partDir = dir;
    if (prog === 'git') {
      for (let k = 1; k < w.length; k++) {
        if (w[k].text === '-C' && w[k + 1]) { partDir = resolveWord(partDir, w[k + 1].text); k++; continue; }
        if (w[k].text === '-c') { k++; continue; }
        if (!w[k].text.startsWith('-')) break;
      }
    }
    out.push({ part: p, dir: partDir });
  }
  for (const sub of parsed.subs) for (const x of partsWithDirs(sub, base)) out.push(x);
  return out;
}

/**
 * Project-relative paths a Bash command writes to (redirects, tee, sed -i, mv/cp
 * destination, rm, truncate, git checkout --, git restore). Paths outside the project are dropped.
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
  /** @type {string[]} */
  const out = [];
  for (const { part, dir } of partsWithDirs(command, cwd || projectDir)) {
    for (const t of writeTargets(part)) {
      const abs = resolveWord(dir, t);
      if (abs) out.push(abs);
    }
  }
  return out;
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
  for (const { part, dir } of partsWithDirs(command, cwd || projectDir)) {
    for (const w of part.words) {
      if (w.op) continue;
      const t = w.text.replace(/^-*[A-Za-z_][\w.-]*=/, '');
      if (!t || /\s/.test(t) || t.startsWith('~') || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) continue;
      const abs = resolveWord(dir, t);
      if (!abs) continue;
      if (!t.includes('/')) {
        if (++stats > 200) continue; // bounded time: look up at most 200 bare words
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
