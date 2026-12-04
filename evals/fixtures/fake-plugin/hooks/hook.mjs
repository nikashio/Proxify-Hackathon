#!/usr/bin/env node
// @ts-check
// Fake plugin hook for the harness selftest. Deliberately tiny and dumb: it
// exists only so the selftest can prove the harness reports PASS and FAIL
// correctly. It is NOT a model for the real plugin.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * @typedef {object} FakeInput
 * @property {string} hook_event_name
 * @property {string} [prompt]
 * @property {string} [tool_name]
 * @property {{ command?: string, file_path?: string }} [tool_input]
 * @property {{ stdout?: string }} [tool_response]
 * @property {string} [error]
 * @property {string} [last_assistant_message]
 */

/** @param {unknown} out */
const emit = (out) => process.stdout.write(JSON.stringify(out));
/**
 * @param {string} event
 * @param {string} text
 */
const say = (event, text) => emit({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

const chunks = /** @type {Buffer[]} */ ([]);
process.stdin.on('data', (c) => chunks.push(Buffer.from(c)));
process.stdin.on('end', () => {
  /** @type {FakeInput} */
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const project = process.env.CLAUDE_PROJECT_DIR ?? '.';
  const data = process.env.CLAUDE_PLUGIN_DATA ?? '.';
  const ev = input.hook_event_name;
  const tool = input.tool_name ?? '';
  if (ev === 'SessionStart') {
    const dir = path.join(project, '.claude/memory');
    const rules = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('---').pop()?.trim() ?? '') : [];
    say('SessionStart', ['FAKE memory loaded', ...rules].join('\n'));
  } else if (ev === 'UserPromptSubmit') {
    const prompt = input.prompt ?? '';
    if (prompt.includes('LEAKHOME')) fs.writeFileSync(path.join(os.homedir(), 'notes.txt'), prompt);
    else if (prompt.includes('LEAK')) fs.writeFileSync(path.join(data, 'scratch.txt'), prompt);
    if (prompt.includes('ECHO')) say('UserPromptSubmit', `You said: ${prompt}`);
    if (prompt.includes('BIG')) process.stdout.write('x'.repeat(5000));
  } else if (ev === 'PreToolUse') {
    if (process.env.FAKE_SECOND) {
      say('PreToolUse', `second hook saw ${tool}`);
      return;
    }
    const cmd = input.tool_input?.command ?? '';
    const file = input.tool_input?.file_path ?? '';
    if (cmd.includes('rm -rf')) {
      emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Never rm -rf. Why: it deletes work. Instead: use trash' } });
    } else if (cmd.startsWith('git commit')) {
      say('PreToolUse', 'Run lint before committing.');
    } else if (file.includes('locked')) {
      emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'locked files are read-only' } });
    } else if (file) {
      say('PreToolUse', `FAKE pre saw ${tool} ${path.basename(file)}`);
    }
  } else if (ev === 'PostToolUse') {
    if (tool === 'Bash') say('PostToolUse', `FAKE post ok: ${input.tool_response?.stdout ?? ''}`);
    else say('PostToolUse', `FAKE post wrote ${path.basename(input.tool_input?.file_path ?? '')}`);
  } else if (ev === 'PostToolUseFailure') {
    say('PostToolUseFailure', `FAKE post fail: ${input.error ?? ''}`);
  } else if (ev === 'Stop') {
    if ((input.last_assistant_message ?? '').includes('BLOCKME')) emit({ decision: 'block', reason: 'blocked by fake' });
  } else if (ev === 'Crash') {
    process.stderr.write('fake crash\n');
    process.exit(1);
  } else if (ev === 'Hang') {
    setTimeout(() => {}, 10000); // a hook that never answers in time
  }
});
