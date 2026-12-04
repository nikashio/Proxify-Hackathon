#!/usr/bin/env node
// @ts-check
// Alias kept for old commands: `node evals/run.mjs ...` is `node evals/runner.mjs ...`.
// The engine lives in evals/lib/engine.mjs, the front-end in evals/runner.mjs.

import { main } from './runner.mjs';

export { loadCases, validateCase, readMemories, parseFrontmatter } from './lib/engine.mjs';
export { main };

process.exitCode = await main(process.argv.slice(2));
