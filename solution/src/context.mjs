// @ts-check
// Resolve where we run: project dir, plugin root, plugin data dir.

import os from 'node:os';
import path from 'node:path';

/** @typedef {import('./types.mjs').RunContext} RunContext */

/**
 * @param {string} [cwd]
 * @returns {RunContext}
 */
export function runContext(cwd) {
  const here = path.dirname(new URL(import.meta.url).pathname);
  return {
    projectDir: process.env.CLAUDE_PROJECT_DIR || cwd || process.cwd(),
    pluginRoot: process.env.CLAUDE_PLUGIN_ROOT || path.resolve(here, '..'),
    dataDir: process.env.CLAUDE_PLUGIN_DATA || path.join(os.tmpdir(), 'never-say-it-twice'),
  };
}
