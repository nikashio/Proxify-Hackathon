// @ts-check
// Memory store: read, write and update `.claude/memory/*.md` and `.claude/memory.local/*.md`.
// Skeleton: every function is a typed stub that touches nothing.

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').MemoryTier} MemoryTier */

/** Shared, committed store folder, relative to the project. */
export const SHARED_DIR = '.claude/memory';
/** Private, machine-only store folder, relative to the project. */
export const LOCAL_DIR = '.claude/memory.local';

/**
 * Load every memory in both tiers.
 * @param {string} projectDir
 * @returns {Memory[]}
 */
export function loadMemories(projectDir) {
  void projectDir;
  return [];
}

/**
 * Parse one memory file's text.
 * @param {string} text
 * @param {string} file absolute path
 * @param {MemoryTier} tier
 * @returns {Memory | null} null when the file is not a valid memory
 */
export function parseMemory(text, file, tier) {
  void text; void file; void tier;
  return null;
}

/**
 * Serialise a memory to file text (frontmatter + body + Why: line).
 * @param {Memory} memory
 * @returns {string}
 */
export function formatMemory(memory) {
  void memory;
  return '';
}

/**
 * Write (create or overwrite) a memory file.
 * @param {string} projectDir
 * @param {Memory} memory
 * @returns {void}
 */
export function saveMemory(projectDir, memory) {
  void projectDir; void memory;
}
