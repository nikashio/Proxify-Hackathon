// @ts-check
// Scope and guard matching (docs/CONTRACT.md section 1, "Matching rules").

import fs from 'node:fs';
import path from 'node:path';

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
 * The guard that fires for a tool call, if any. A file guard (Edit or Write)
 * applies to both the Edit and the Write tool.
 * @param {Memory[]} memories
 * @param {string} toolName
 * @param {string} subject command for Bash, project-relative path for Edit/Write
 * @returns {Memory | null}
 */
export function firingGuard(memories, toolName, subject) {
  const isFileTool = toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit' || toolName === 'NotebookEdit';
  for (const m of memories) {
    const g = m.guard;
    if (!g || m.status !== 'active') continue;
    const applies = g.tool === 'Bash' ? toolName === 'Bash' : isFileTool;
    if (!applies) continue;
    if (safeRegExp(g.pattern)?.test(subject)) return m;
  }
  return null;
}
