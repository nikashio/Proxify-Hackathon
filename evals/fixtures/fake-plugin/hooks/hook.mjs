#!/usr/bin/env node
// @ts-check
// Fake plugin hook for the harness selftest. Deliberately tiny and dumb: it
// exists only so the selftest can prove the harness reports PASS and FAIL
// correctly. It is NOT a model for the real plugin.

import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {object} FakeInput
 * @property {string} hook_event_name
 * @property {string} [prompt]
 * @property {{ command?: string }} [tool_input]
 * @property {string} [last_assistant_message]
 */

/** @param {unknown} out */
const emit = (out) => process.stdout.write(JSON.stringify(out));

const chunks = /** @type {Buffer[]} */ ([]);
process.stdin.on('data', (c) => chunks.push(Buffer.from(c)));
process.stdin.on('end', () => {
  /** @type {FakeInput} */
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const project = process.env.CLAUDE_PROJECT_DIR ?? '.';
  const data = process.env.CLAUDE_PLUGIN_DATA ?? '.';
  const ev = input.hook_event_name;
  if (ev === 'SessionStart') {
    const dir = path.join(project, '.claude/memory');
    const rules = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('---').pop()?.trim() ?? '') : [];
    emit({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ['FAKE memory loaded', ...rules].join('\n') } });
  } else if (ev === 'UserPromptSubmit') {
    const prompt = input.prompt ?? '';
    if (prompt.includes('LEAK')) fs.writeFileSync(path.join(data, 'scratch.txt'), prompt);
    if (prompt.includes('BIG')) process.stdout.write('x'.repeat(5000));
  } else if (ev === 'PreToolUse') {
    const cmd = input.tool_input?.command ?? '';
    if (cmd.includes('rm -rf')) {
      emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Never rm -rf. Why: it deletes work. Instead: use trash' } });
    } else if (cmd.startsWith('git commit')) {
      emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'Run lint before committing.' } });
    }
  } else if (ev === 'Stop') {
    if ((input.last_assistant_message ?? '').includes('BLOCKME')) emit({ decision: 'block', reason: 'blocked by fake' });
  } else if (ev === 'Crash') {
    process.stderr.write('fake crash\n');
    process.exit(1);
  }
});
