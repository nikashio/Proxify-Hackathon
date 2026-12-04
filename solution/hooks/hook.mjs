#!/usr/bin/env node
// @ts-check
// Single hook entry for every event. Reads the hook JSON from stdin, dispatches
// on hook_event_name, prints the handler's JSON (if any) and always exits 0.
// A broken hook must never break the user's session, so errors go to stderr only.

import { handlers } from '../src/events.mjs';
import { runContext } from '../src/context.mjs';

/** @typedef {import('../src/types.mjs').HookInput} HookInput */

/** @returns {Promise<string>} */
function readStdin() {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(Buffer.from(c)));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  const raw = await readStdin();
  /** @type {HookInput} */
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  if (!input || typeof input !== 'object' || typeof input.hook_event_name !== 'string') return;
  const handler = handlers[input.hook_event_name];
  if (!handler) return;
  const out = await handler(input, runContext(input.cwd));
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}

main().catch((err) => {
  process.stderr.write(`never-say-it-twice hook error: ${err instanceof Error ? err.message : String(err)}\n`);
}).finally(() => {
  process.exitCode = 0;
});
