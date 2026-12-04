// @ts-check
// Resolve where we run: project dir and plugin data dir.

import os from 'node:os';
import path from 'node:path';
import { resolveProject } from './store.mjs';

/** @typedef {import('./types.mjs').RunContext} RunContext */

/**
 * @param {string} [cwd]
 * @returns {RunContext}
 */
export function runContext(cwd) {
  return {
    projectDir: resolveProject(process.env.CLAUDE_PROJECT_DIR || cwd || process.cwd()),
    dataDir: process.env.CLAUDE_PLUGIN_DATA || path.join(os.tmpdir(), 'never-say-it-twice'),
  };
}
