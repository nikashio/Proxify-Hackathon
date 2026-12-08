// @ts-check
// Bounded folder walks: `.env*` files (docs/CONTRACT.md section 5), dependency
// manifests (section 1, Dependency anchors) and instruction files (section 2, lint).

import fs from 'node:fs';
import path from 'node:path';

/** Dependency and build folders that are never searched. */
export const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next']);

/**
 * Files under root whose name passes `want`, breadth first (shallow files first),
 * at most `maxDepth` folders below root and at most `max` files.
 * @param {string} root
 * @param {number} maxDepth
 * @param {(name: string, dir: string) => boolean} want  gets the file name and its folder
 * @param {number} max
 * @param {(name: string) => boolean} [enter] extra test for folders to enter
 * @returns {string[]} absolute paths
 */
export function findFiles(root, maxDepth, want, max, enter = () => true) {
  /** @type {string[]} */
  const out = [];
  /** @type {[string, number][]} */
  let queue = [[root, 0]];
  while (queue.length && out.length < max) {
    /** @type {[string, number][]} */
    const next = [];
    for (const [dir, depth] of queue) {
      /** @type {fs.Dirent[]} */
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        if (e.isFile() && want(e.name, dir)) {
          out.push(path.join(dir, e.name));
          if (out.length >= max) return out;
        } else if (e.isDirectory() && depth < maxDepth && !SKIP_DIRS.has(e.name) && enter(e.name)) {
          next.push([path.join(dir, e.name), depth + 1]);
        }
      }
    }
    queue = next;
  }
  return out;
}

/**
 * All Markdown files under `<projectDir>/.claude/rules/`, recursively.
 * @param {string} projectDir
 * @returns {string[]} absolute paths
 */
export function ruleMarkdownFiles(projectDir) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} dir */
  const walk = (dir) => {
    /** @type {fs.Dirent[]} */
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(full);
    }
  };
  walk(path.join(projectDir, '.claude', 'rules'));
  return out;
}
