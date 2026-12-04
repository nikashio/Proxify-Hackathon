// @ts-check
// Scope and guard matching (docs/CONTRACT.md section 1, "Matching rules").

import fs from 'node:fs';
import path from 'node:path';
import { parseCommand, programIndex, isCdOnly, carriesTextOnly, innerCommands, writeTargets, pathWords } from './shell.mjs';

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
  return memories.filter((m) => (m.scope.commands ?? []).some((src) => safeRegExp(src)?.test(command) ?? false));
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

/**
 * Does a Bash guard pattern match a command as an action? Tested against the full
 * command and each part (leading assignments, wrappers and `cd` parts dropped).
 * A match lying wholly inside quotes or a heredoc body of a program that only
 * carries text (echo, grep, git commit ...) is a mention and does not count; the
 * quoted argument of a program that runs it (bash -c, ssh, eval ...) is tested too.
 * @param {string} pattern
 * @param {string} command
 * @param {number} [depth]
 * @returns {boolean}
 */
export function bashGuardMatches(pattern, command, depth = 0) {
  const re = safeRegExp(pattern);
  if (!re || !command) return false;
  const parsed = parseCommand(command);
  const g = new RegExp(re.source, re.flags + 'g');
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
  const anyAction = (slice, offset) => {
    for (const m of slice.matchAll(g)) {
      const s = offset + (m.index ?? 0);
      if (!isMention(s, s + m[0].length)) return true;
    }
    return false;
  };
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
  for (const p of parseCommand(command).parts) {
    for (const t of writeTargets(p)) {
      const rel = relativeToProject(path.resolve(cwd || projectDir, t), projectDir);
      if (rel !== null && rel !== '') out.push(rel);
    }
  }
  return out;
}

/**
 * Every path a Bash command writes to, absolute (`~` expanded), inside the project or not.
 * Used to find kept files (CLAUDE.md, .claude/rules ...) wherever they are.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function bashWritesAnywhere(command, projectDir, cwd) {
  const home = process.env.HOME || '';
  /** @type {string[]} */
  const out = [];
  const parsed = parseCommand(command);
  const all = [...parsed.parts.flatMap(writeTargets), ...parsed.subs.flatMap((s) => parseCommand(s).parts.flatMap(writeTargets))];
  for (const t of all) {
    const expanded = t === '~' || t.startsWith('~/') ? path.join(home, t.slice(1)) : t.replace(/^\$HOME(?=\/|$)/, home).replace(/^\$\{HOME\}(?=\/|$)/, home);
    out.push(path.resolve(cwd || projectDir, expanded));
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
  for (const w of pathWords(parseCommand(command))) {
    if (w.startsWith('~') || /^[a-z][a-z0-9+.-]*:\/\//i.test(w)) continue;
    const abs = path.resolve(cwd || projectDir, w);
    if (!w.includes('/')) {
      if (++stats > 200) continue; // bounded time: look up at most 200 bare words
      try { if (!fs.statSync(abs).isFile()) continue; } catch { continue; }
    }
    const rel = relativeToProject(abs, projectDir);
    if (rel !== null && rel !== '' && !out.includes(rel)) out.push(rel);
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
    const re = safeRegExp(g.pattern);
    if (!re) return false;
    if (isFileTool) return subject.rel != null && re.test(subject.rel);
    if (toolName === 'Bash') return (subject.writes ?? []).some((r) => re.test(r));
    return false;
  });
}
