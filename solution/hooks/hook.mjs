#!/usr/bin/env node
// @ts-check
// Single hook entry for every event. Reads the hook JSON from stdin, dispatches
// on hook_event_name, prints the handler's JSON (if any) and always exits 0.
// A broken hook must never break the user's session, so errors go to stderr only.

import { handlers } from '../src/events.mjs';
import { runContext } from '../src/context.mjs';
import { appendHistory } from '../src/history.mjs';

/** @typedef {import('../src/types.mjs').HookInput} HookInput */
/** @typedef {import('../src/types.mjs').RunContext} RunContext */

/** Set once the input parsed, so a crash can be logged to the project's history. */
/** @type {{ input: HookInput, ctx: RunContext } | null} */
let current = null;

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
  // the second look's own model call must never run this plugin's hooks (no loop)
  if (process.env.NSIT_INNER) return;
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
  const ctx = runContext(input.cwd);
  current = { input, ctx };
  const out = await handler(input, ctx);
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`never-say-it-twice hook error: ${message}\n`);
  try {
    if (current) {
      const { input, ctx } = current;
      const session = typeof input.session_id === 'string' && input.session_id ? input.session_id.slice(0, 8) : 'unknown';
      // the message may quote input (a command, a path): only the error's class is kept
      const kind = err instanceof Error && /^[A-Z][A-Za-z]{2,30}$/.test(err.name) ? err.name : 'Error';
      appendHistory(ctx.projectDir, [{ t: new Date().toISOString(), session, via: 'hook', event: input.hook_event_name, type: 'error', detail: `hook crashed (${kind})` }]);
    }
  } catch { /* best effort */ }
}).finally(() => {
  process.exitCode = 0;
});
