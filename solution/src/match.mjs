// @ts-check
// Scope and guard matching. Skeleton: nothing matches.

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').Guard} Guard */

/**
 * Does a project-relative path match a glob ("src/checkout/**", "*.md")?
 * @param {string} relPath
 * @param {string} glob
 * @returns {boolean}
 */
export function globMatch(relPath, glob) {
  void relPath; void glob;
  return false;
}

/**
 * Memories whose scope applies to a Bash command.
 * @param {Memory[]} memories
 * @param {string} command
 * @returns {Memory[]}
 */
export function memoriesForCommand(memories, command) {
  void memories; void command;
  return [];
}

/**
 * Memories whose scope applies to a file path (absolute, inside projectDir).
 * @param {Memory[]} memories
 * @param {string} absPath
 * @param {string} projectDir
 * @returns {Memory[]}
 */
export function memoriesForPath(memories, absPath, projectDir) {
  void memories; void absPath; void projectDir;
  return [];
}

/**
 * Memories whose scope.prompts keywords appear in a prompt.
 * @param {Memory[]} memories
 * @param {string} prompt
 * @returns {Memory[]}
 */
export function memoriesForPrompt(memories, prompt) {
  void memories; void prompt;
  return [];
}

/**
 * The guard that fires for a tool call, if any.
 * @param {Memory[]} memories
 * @param {string} toolName
 * @param {string} subject command for Bash, project-relative path for Edit/Write
 * @returns {Memory | null}
 */
export function firingGuard(memories, toolName, subject) {
  void memories; void toolName; void subject;
  return null;
}
