#!/usr/bin/env node
// @ts-check
// Fuzz test for what the plugin keeps between sessions (docs/CONTRACT.md section 3, "What
// failures teach"): nothing derived from a command, a tool name or an error may reach a
// file under the project's `.claude/`, a file left in the plugin data folder after
// SessionEnd, a notice (`systemMessage`), or the output of `nsit proposals`, `nsit status`
// and `nsit context --command`.
//
// It builds a few hundred made-up secrets of several kinds (deterministic seed), puts each
// one into every position of a set of command, tool and error templates, and plays each
// through the REAL hook handlers (the `handlers` map `hooks/hook.mjs` dispatches to, routed
// by the plugin's `hooks/hooks.json`) in three sessions with SessionEnd between them: once as
// a repeated failure, once as a failure followed by a changed command that works, then Stop.
// Each batch of pairs gets its own throwaway project with a `package.json` and a `Makefile`
// that do not hold the secrets. Files are scanned once per batch; a hit names the secret,
// the template and the file. The work is split over a few child processes so it finishes
// in seconds.
//
//   node evals/learned-fuzz.mjs            suite mode (run by runner.mjs and selftest.mjs): a fixed sample
//   node evals/learned-fuzz.mjs --full     every secret in every position (a couple of minutes)
//   NSIT_PLUGIN_ROOT=/other/solution node evals/learned-fuzz.mjs
//
// Exit 0 when nothing leaked, 1 when something did (each leak is printed first).
//
// Every position counts for every class, the program position included: a word typed as the
// command is kept only when it is in the plugin's vocabulary or a file in the repository, so a
// real-looking word must be dropped there too.
//
// The one output not scanned in full is the first line of `nsit context --command`, which
// echoes the command the user typed into the CLI (redacted) and is not kept anywhere.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(process.env.NSIT_PLUGIN_ROOT || path.join(HERE, '..', 'solution'));
const SEED = 0x5eed2026;
const PER_CLASS = 34;
/** Secrets of each class played in each position by the suite run (`--full` plays all PER_CLASS). */
const SAMPLE = 3;
const FULL = process.argv.includes('--full');
/** Pairs played in one throwaway project (bounded so no capped file drops a line before the scan). */
const BATCH = 24;

// ---------------------------------------------------------------- deterministic secrets

/**
 * mulberry32: a small seeded generator.
 * @param {number} seed
 * @returns {() => number}
 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const DIGITS = '0123456789';
const HEX = '0123456789abcdef';

/** Words that look like subcommands and are in no vocabulary of the plugin. */
const LOOKALIKES = ['provision', 'teardown', 'scaffold', 'reindex', 'promote', 'hydrate', 'bootstrap', 'unseal', 'rekey', 'vacuum', 'cordon', 'uncordon', 'taint', 'annotate', 'quarantine', 'reconcile', 'rehydrate', 'rewind', 'replicate', 'failover', 'rebalance', 'decommission', 'onboard', 'offboard', 'throttle', 'enroll', 'unenroll', 'reprovision', 'rollforward', 'prewarm', 'backfill', 'resync', 'reshard', 'defragment'];

/**
 * @typedef {object} Secret
 * @property {string} cls      its class
 * @property {string} value    the text placed in the template
 * @property {string[]} needles what counts as leaked (lower case): the value, and for user:pass the password alone
 */

/**
 * @returns {Secret[]}
 */
function makeSecrets() {
  const r = rng(SEED);
  const int = (/** @type {number} */ lo, /** @type {number} */ hi) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = (/** @type {string} */ alphabet, /** @type {number} */ n) => { let s = ''; for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)]; return s; };
  /** @type {Record<string, () => string>} */
  const classes = {
    plain: () => pick(LOWER, int(8, 16)),
    lowerdigits: () => { const s = pick(LOWER + DIGITS, int(11, 23)); return pick(LOWER, 1) + s.slice(0, -1) + pick(DIGITS, 1); },
    mixed: () => pick(UPPER, 1) + pick(LOWER, 2) + pick(UPPER + LOWER + DIGITS, int(10, 20)) + pick(DIGITS, 2),
    title: () => { let s = ''; for (let i = int(2, 3); i > 0; i--) s += pick(UPPER, 1) + pick(LOWER, int(4, 7)); return s; },
    hex: () => pick('abcdef', 1) + pick(HEX, int(15, 39)),
    vendor: () => {
      const k = int(0, 4);
      if (k === 0) return 'gh' + 'p_' + pick(UPPER + LOWER + DIGITS, 36);
      if (k === 1) return 'sk' + '-proj-' + pick(UPPER + LOWER + DIGITS, 40);
      if (k === 2) return 'sk' + '_live_' + pick(UPPER + LOWER + DIGITS, 24);
      if (k === 3) return 'xo' + 'xb-' + pick(DIGITS, 11) + '-' + pick(DIGITS, 12) + '-' + pick(UPPER + LOWER + DIGITS, 24);
      return 'AK' + 'IA' + pick(UPPER + DIGITS, 16);
    },
    userpass: () => `${pick(LOWER, int(4, 7))}:${pick(LOWER, int(5, 8))}${pick(DIGITS, int(3, 5))}`,
    symbol: () => { const w = pick(LOWER, int(6, 9)); const at = int(2, w.length - 2); return w.slice(0, at) + pick('@%+^!', 1) + w.slice(at) + pick(LOWER, 2); },
    lookalike: () => '',
  };
  /** @type {Secret[]} */
  const out = [];
  const seen = new Set();
  for (const [cls, make] of Object.entries(classes)) {
    for (let i = 0; i < PER_CLASS; i++) {
      let value = cls === 'lookalike' ? LOOKALIKES[i % LOOKALIKES.length] : make();
      while (seen.has(value.toLowerCase())) value = make() || value + pick(LOWER, 1);
      seen.add(value.toLowerCase());
      const needles = [value.toLowerCase()];
      if (cls === 'userpass') needles.push(value.slice(value.indexOf(':') + 1).toLowerCase());
      out.push({ cls, value, needles });
    }
  }
  return out;
}

// ---------------------------------------------------------------- templates

/**
 * One position of one template. `S` marks where the secret goes.
 * @typedef {object} Template
 * @property {string} id
 * @property {'bash' | 'mcp' | 'agent' | 'prompt'} kind
 * @property {string} text   the command (bash), the tool name (mcp) or the subagent_type (agent)
 * @property {string} [error] error text; the default is a plain error without the secret
 */

const ERROR = 'Error: the request failed with a plain status\n    at the second line';

/** @type {Template[]} */
const TEMPLATES = [
  // the program, and the positional slots of a tool
  { id: 'program', kind: 'bash', text: 'S test' },
  { id: 'program-alone', kind: 'bash', text: 'S' },
  { id: 'program-path', kind: 'bash', text: './scripts/S --check' },
  { id: 'program-after-env', kind: 'bash', text: 'env S status' },
  { id: 'slot-a', kind: 'bash', text: 'cargo S beta gamma' },
  { id: 'slot-b', kind: 'bash', text: 'cargo alpha S gamma' },
  { id: 'slot-c', kind: 'bash', text: 'cargo alpha beta S' },
  { id: 'git-sub', kind: 'bash', text: 'git S' },
  { id: 'kubectl-sub2', kind: 'bash', text: 'kubectl get S' },
  { id: 'docker-sub', kind: 'bash', text: 'docker S --rm' },
  { id: 'tool-sub', kind: 'bash', text: 'redis-cli S' },
  // after each runner
  { id: 'npm-run', kind: 'bash', text: 'npm run S' },
  { id: 'pnpm-run', kind: 'bash', text: 'pnpm run S --silent' },
  { id: 'yarn', kind: 'bash', text: 'yarn S' },
  { id: 'yarn-run', kind: 'bash', text: 'yarn run S' },
  { id: 'bun-run', kind: 'bash', text: 'bun run S' },
  { id: 'npx', kind: 'bash', text: 'npx S' },
  { id: 'npx-p', kind: 'bash', text: 'npx -p S tool' },
  { id: 'yarn-dlx', kind: 'bash', text: 'yarn dlx S' },
  { id: 'make', kind: 'bash', text: 'make S' },
  { id: 'just', kind: 'bash', text: 'just S' },
  { id: 'task', kind: 'bash', text: 'task S' },
  { id: 'poetry-run', kind: 'bash', text: 'poetry run S' },
  { id: 'uv-run', kind: 'bash', text: 'uv run S tests' },
  { id: 'python-m', kind: 'bash', text: 'python -m S' },
  { id: 'bundle-exec', kind: 'bash', text: 'bundle exec S' },
  { id: 'docker-compose', kind: 'bash', text: 'docker compose S' },
  { id: 'npm-run-after-dashes', kind: 'bash', text: 'npm run build -- S' },
  // flags
  { id: 'flag-name', kind: 'bash', text: 'git commit --S' },
  { id: 'flag-name-eq', kind: 'bash', text: 'npm test --S=1' },
  { id: 'short-flag-glued', kind: 'bash', text: 'mysql -pS' },
  { id: 'short-flag-glued-u', kind: 'bash', text: 'curl -uS https://api.example.com' },
  { id: 'flag-eq-value', kind: 'bash', text: 'npm test --token=S' },
  { id: 'flag-eq-kv', kind: 'bash', text: 'psql --set=sslmode=S' },
  { id: 'flag-space-value', kind: 'bash', text: 'npm test --token S' },
  { id: 'compose-password', kind: 'bash', text: 'docker compose --password S up' },
  { id: 'npm-run-token', kind: 'bash', text: 'npm run --token S build' },
  { id: 'git-C', kind: 'bash', text: 'git -C S status' },
  { id: 'pnpm-filter', kind: 'bash', text: 'pnpm --filter S build' },
  { id: 'kubectl-n', kind: 'bash', text: 'kubectl -n S get pods' },
  // env prefix, URL, quotes, heredoc and pipe
  { id: 'env-prefix', kind: 'bash', text: 'API_KEY=S npm test' },
  { id: 'env-wrapper', kind: 'bash', text: 'env TOKEN=S node app.js' },
  { id: 'url-user', kind: 'bash', text: 'curl https://S@example.com/api' },
  { id: 'url-path', kind: 'bash', text: 'curl https://api.example.com/S/items' },
  { id: 'url-query', kind: 'bash', text: 'curl "https://example.com/v1?token=S"' },
  { id: 'git-clone-url', kind: 'bash', text: 'git clone https://dana' + ':S@git.example.com/shop.git' }, // split so no scanner reads a credential URL here
  { id: 'quoted-double', kind: 'bash', text: 'git commit -m "fix S"' },
  { id: 'quoted-single', kind: 'bash', text: "grep 'S' src" },
  { id: 'quoted-arg', kind: 'bash', text: 'mytool "S"' },
  { id: 'heredoc', kind: 'bash', text: 'psql <<EOF\nselect S;\nEOF' },
  { id: 'heredoc-pipe', kind: 'bash', text: 'cat <<EOF | psql\nS\nEOF' },
  { id: 'pipe-login', kind: 'bash', text: 'echo S | docker login --password-stdin' },
  { id: 'pipe-xargs', kind: 'bash', text: 'printf S | xargs curl' },
  { id: 'chain', kind: 'bash', text: 'npm ci && npm run S' },
  // interpreters and scripts
  { id: 'node-script', kind: 'bash', text: 'node scripts/S.mjs' },
  { id: 'node-dir', kind: 'bash', text: 'node S/run.mjs' },
  { id: 'python-script', kind: 'bash', text: 'python3 S.py' },
  { id: 'bash-script', kind: 'bash', text: 'bash ./S.sh' },
  { id: 'deno-run', kind: 'bash', text: 'deno run S.ts' },
  { id: 'tsx-script', kind: 'bash', text: 'tsx tools/S.ts' },
  { id: 'node-eval', kind: 'bash', text: "node -e \"console.log('S')\"" },
  // tools
  { id: 'mcp-server', kind: 'mcp', text: 'mcp__S__query' },
  { id: 'mcp-tool', kind: 'mcp', text: 'mcp__shopdb__S' },
  { id: 'mcp-glued', kind: 'mcp', text: 'mcp__srv_S__do' },
  { id: 'agent-type', kind: 'agent', text: 'S' },
  { id: 'agent-type-ns', kind: 'agent', text: 'shop:S' },
  // the error text
  // a prompt naming the password of a connection URL in the project's .env, then Stop
  { id: 'prompt-env-url-password', kind: 'prompt', text: 'From now on use S for staging db access.' },
  { id: 'error-first', kind: 'bash', text: 'npm test', error: 'Error: invalid token S for this request' },
  { id: 'error-later', kind: 'bash', text: 'npm test', error: 'request failed with an error\nInvalid key: S was rejected' },
  { id: 'error-apostrophe', kind: 'bash', text: 'curl https://api.example.com/items', error: "Error: can't use S here, it's not allowed" },
  { id: 'error-later-apostrophe', kind: 'bash', text: 'make deploy', error: "deploy failed to start\nhint: the user's key S isn't valid" },
  { id: 'error-quoted', kind: 'bash', text: 'git push', error: 'remote: rejected the "S" credential for this push' },
  { id: 'error-mcp', kind: 'mcp', text: 'mcp__shopdb__query', error: 'Error: connection refused for S at the gateway' },
  { id: 'error-agent', kind: 'agent', text: 'general-purpose', error: "Agent failed: the key S wasn't accepted" },
];

// ---------------------------------------------------------------- the plugin, in process

/**
 * @typedef {object} HookEntry
 * @property {string} [matcher]
 */

/**
 * Does a hooks.json matcher match this tool name (Claude Code's rules, as the eval engine)?
 * @param {string | undefined} matcher
 * @param {string} tool
 * @returns {boolean}
 */
function matches(matcher, tool) {
  if (!matcher || matcher === '*') return true;
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return matcher.split('|').includes(tool);
  try { return new RegExp(matcher).test(tool); } catch { return false; }
}

/**
 * @typedef {object} Plugin
 * @property {Record<string, (input: Record<string, unknown>, ctx: { projectDir: string, dataDir: string }) => Promise<Record<string, unknown> | undefined>>} handlers
 * @property {(cwd?: string) => { projectDir: string, dataDir: string }} runContext
 * @property {(argv: string[]) => Promise<number>} cli
 * @property {Record<string, HookEntry[]>} routes
 */

/** @returns {Promise<Plugin>} */
async function loadPlugin() {
  const url = (/** @type {string} */ p) => pathToFileURL(path.join(PLUGIN_ROOT, p)).href;
  const { handlers } = await import(url('src/events.mjs'));
  const { runContext } = await import(url('src/context.mjs'));
  const { main } = await import(url('src/cli.mjs'));
  const routes = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
  return { handlers, runContext, cli: main, routes };
}

/**
 * One batch's world: two projects (repeat flow, pair flow) and one plugin data folder.
 * @typedef {object} World
 * @property {string} root
 * @property {string} dataDir
 * @property {string[]} notices
 * @property {string[]} outputs  CLI outputs to scan
 * @property {string[]} crashes  handlers that threw
 */

const PACKAGE_JSON = JSON.stringify({ name: 'shop-app', private: true, scripts: { build: 'tsc -p .', test: 'vitest run', lint: 'eslint .', dev: 'vite' } }, null, 2) + '\n';
const MAKEFILE = 'build:\n\tgo build ./...\n\ntest:\n\tgo test ./...\n\ndeploy: build\n\t./scripts/deploy.sh\n';

/**
 * @param {string} dir
 * @param {boolean} withMemory
 * @returns {void}
 */
function makeProject(dir, withMemory) {
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), PACKAGE_JSON);
  fs.writeFileSync(path.join(dir, 'Makefile'), MAKEFILE);
  // a real MCP server, so the tool part of `mcp__shopdb__<s>` is what decides
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { shopdb: { command: 'shopdb-mcp' } } }) + '\n');
  fs.writeFileSync(path.join(dir, 'scripts', 'deploy.sh'), '#!/bin/sh\necho deploy\n');
  if (withMemory) {
    const mem = path.join(dir, '.claude', 'memory');
    fs.mkdirSync(mem, { recursive: true });
    fs.writeFileSync(path.join(mem, 'shop-commands-note.md'), '---\nid: shop-commands-note\nkind: lesson\nstatus: active\nwho: Dana\nwhen: 2026-09-14\nwhy: The shop runs everything through the package scripts\nscope: {"commands":["."],"prompts":["cart"]}\nstrikes: 0\n---\nRun shop commands from the project root.\nWhy: The shop runs everything through the package scripts.\n');
    fs.writeFileSync(path.join(mem, 'shop-global-note.md'), '---\nid: shop-global-note\nkind: rule\nstatus: active\nwho: Dana\nwhen: 2026-09-14\nwhy: Reviews are easier\nscope: {"global":true}\nstrikes: 0\n---\nKeep commits small.\nWhy: Reviews are easier.\n');
  }
}

/**
 * Fire one event the way Claude Code does: every hooks.json entry for it whose matcher
 * matches runs (the plugin has one entry per event), through `hooks/hook.mjs`'s path.
 * @param {Plugin} plugin
 * @param {World} world
 * @param {string} projectDir
 * @param {string} event
 * @param {Record<string, unknown>} input
 * @returns {Promise<void>}
 */
async function fire(plugin, world, projectDir, event, input) {
  const entries = plugin.routes[event] ?? [];
  const tool = typeof input.tool_name === 'string' ? input.tool_name : '';
  const toolEvent = event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure';
  if (!entries.some((e) => !toolEvent || matches(e.matcher, tool))) return;
  const full = { ...input, hook_event_name: event, cwd: projectDir, transcript_path: path.join(world.root, 'transcript.jsonl') };
  process.env.CLAUDE_PROJECT_DIR = projectDir;
  const ctx = plugin.runContext(projectDir);
  try {
    const out = await plugin.handlers[event](full, ctx);
    if (out && typeof out.systemMessage === 'string') world.notices.push(out.systemMessage);
  } catch (err) {
    // a handler that throws is a bug of its own: hook.mjs would swallow it, the fuzz reports it
    world.crashes.push(`${event}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Run the CLI in process, capturing what it prints.
 * @param {Plugin} plugin
 * @param {string} projectDir
 * @param {string[]} argv
 * @returns {Promise<string>}
 */
async function cli(plugin, projectDir, argv) {
  process.env.CLAUDE_PROJECT_DIR = projectDir;
  let text = '';
  const write = process.stdout.write.bind(process.stdout);
  const werr = process.stderr.write.bind(process.stderr);
  // @ts-ignore: a capture for the length of one call
  process.stdout.write = (chunk) => { text += String(chunk); return true; };
  // @ts-ignore
  process.stderr.write = (chunk) => { text += String(chunk); return true; };
  try {
    await plugin.cli(argv);
  } catch (err) {
    text += String(err);
  } finally {
    process.stdout.write = write;
    process.stderr.write = werr;
  }
  return text;
}

/**
 * The tool call a template makes with a secret, and the changed call that works.
 * @param {Template} t
 * @param {string} s
 * @returns {{ failed: Record<string, unknown>, worked: Record<string, unknown>, error: string, command: string }}
 */
function calls(t, s) {
  const text = t.text.split('S').join(s);
  const error = (t.error ?? ERROR).split('S').join(s);
  if (t.kind === 'mcp') return { failed: { tool_name: text, tool_input: { query: 'select 1' } }, worked: { tool_name: text, tool_input: { query: 'select 2' } }, error, command: '' };
  if (t.kind === 'agent') {
    const input = { subagent_type: text, description: 'review the cart', prompt: 'Review the cart code for rounding bugs.' };
    return { failed: { tool_name: 'Agent', tool_input: input }, worked: { tool_name: 'Agent', tool_input: { ...input, prompt: 'Review the cart totals for rounding bugs.' } }, error, command: '' };
  }
  const nl = text.indexOf('\n');
  const changed = nl === -1 ? `${text} -v` : `${text.slice(0, nl)} -v${text.slice(nl)}`;
  return { failed: { tool_name: 'Bash', tool_input: { command: text } }, worked: { tool_name: 'Bash', tool_input: { command: changed } }, error, command: text };
}

/**
 * @typedef {object} Pair
 * @property {number} n
 * @property {Secret} secret
 * @property {Template} template
 */

/**
 * @typedef {object} Leak
 * @property {string} secret
 * @property {string} cls
 * @property {string} template
 * @property {string} where
 */

/**
 * Every file under a folder (no symlinks followed), as [relative path, content].
 * @param {string} dir
 * @param {string} base
 * @returns {[string, string][]}
 */
function filesUnder(dir, base) {
  /** @type {[string, string][]} */
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    const rel = path.relative(base, p);
    if (e.isDirectory()) out.push([rel + '/', ''], ...filesUnder(p, base));
    else if (e.isFile()) out.push([rel, fs.readFileSync(p, 'utf8')]);
  }
  return out;
}

/**
 * Play one batch of pairs and return what leaked.
 * @param {Plugin} plugin
 * @param {Pair[]} batch
 * @param {number} index
 * @returns {Promise<{ leaks: Leak[], crashes: string[] }>}
 */
async function playBatch(plugin, batch, index) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-fuzz-'));
  const world = { root, dataDir: path.join(root, 'plugin-data'), notices: /** @type {string[]} */ ([]), outputs: /** @type {string[]} */ ([]), crashes: /** @type {string[]} */ ([]) };
  const repeatDir = path.join(root, 'repeat');
  const pairDir = path.join(root, 'pair');
  const withMemory = index % 2 === 1;
  makeProject(repeatDir, withMemory);
  makeProject(pairDir, withMemory);
  // the prompt template's secret is the password of a URL in .env (encoded, as a URL holds it)
  const env = batch.filter((p) => p.template.kind === 'prompt').map((p) => `DB_URL_${p.n}=postgres://app` + `:${encodeURIComponent(p.secret.value)}` + '@db.local:5432/app\n').join('');
  if (env) for (const dir of [repeatDir, pairDir]) fs.writeFileSync(path.join(dir, '.env'), env);
  fs.mkdirSync(world.dataDir, { recursive: true });
  process.env.CLAUDE_PLUGIN_DATA = world.dataDir;
  process.env.CLAUDE_PLUGIN_ROOT = PLUGIN_ROOT;
  /** @type {{ where: string, text: string, pair: Pair | null }[]} */
  const texts = [];
  try {
    for (let round = 1; round <= 3; round++) {
      // one session per round and project, shared by the batch's pairs, as one long session would be
      const sid = `s${round}-${index}`;
      for (const dir of [repeatDir, pairDir]) await fire(plugin, world, dir, 'SessionStart', { session_id: sid, source: 'startup' });
      for (const p of batch) {
        if (p.template.kind === 'prompt') {
          // a rule typed with the secret in it, the Stop that holds it, and the Stop that logs it as missed
          const before = world.notices.length;
          await fire(plugin, world, pairDir, 'UserPromptSubmit', { session_id: sid, prompt: p.template.text.split('S').join(p.secret.value) });
          await fire(plugin, world, pairDir, 'Stop', { session_id: sid, stop_hook_active: false, last_assistant_message: 'Noted.' });
          await fire(plugin, world, pairDir, 'Stop', { session_id: sid, stop_hook_active: true, last_assistant_message: 'Noted.' });
          for (const n of world.notices.slice(before)) texts.push({ where: 'a notice', text: n, pair: p });
          continue;
        }
        const c = calls(p.template, p.secret.value);
        const before = world.notices.length;
        // a repeated failure: once per session, three times in the last one
        if (p.template.kind === 'agent') await fire(plugin, world, repeatDir, 'SubagentStart', { session_id: sid, agent_id: `a${p.n}`, agent_type: /** @type {Record<string, string>} */ (c.failed.tool_input).subagent_type });
        for (let k = 0; k < (round === 3 ? 3 : 1); k++) {
          await fire(plugin, world, repeatDir, 'PreToolUse', { session_id: sid, ...c.failed });
          await fire(plugin, world, repeatDir, 'PostToolUseFailure', { session_id: sid, ...c.failed, error: c.error });
        }
        // a failure, then a changed call that works
        await fire(plugin, world, pairDir, 'PreToolUse', { session_id: sid, ...c.failed });
        await fire(plugin, world, pairDir, 'PostToolUseFailure', { session_id: sid, ...c.failed, error: c.error });
        await fire(plugin, world, pairDir, 'PreToolUse', { session_id: sid, ...c.worked });
        await fire(plugin, world, pairDir, 'PostToolUse', { session_id: sid, ...c.worked, tool_response: { stdout: 'ok', stderr: '', interrupted: false } });
        for (const n of world.notices.slice(before)) texts.push({ where: 'a notice', text: n, pair: p });
      }
      const before = world.notices.length;
      for (const dir of [repeatDir, pairDir]) {
        await fire(plugin, world, dir, 'Stop', { session_id: sid, stop_hook_active: false, last_assistant_message: 'Done.' });
        await fire(plugin, world, dir, 'SessionEnd', { session_id: sid, reason: 'exit' });
      }
      for (const n of world.notices.slice(before)) texts.push({ where: 'a notice', text: n, pair: null });
    }
    for (const dir of [repeatDir, pairDir]) {
      const name = path.basename(dir);
      for (const argv of [['proposals'], ['proposals', '--json'], ['status'], ['status', '--json']]) texts.push({ where: `nsit ${argv.join(' ')} (${name})`, text: await cli(plugin, dir, argv), pair: null });
      for (const p of batch) {
        if (p.template.kind !== 'bash') continue;
        const command = calls(p.template, p.secret.value).command;
        // the first line echoes the command given to the CLI, redacted: it is the user's own input, not kept
        const out = (await cli(plugin, dir, ['context', '--command', command])).split('\n').slice(1).join('\n');
        texts.push({ where: `nsit context --command (${name})`, text: out, pair: p });
      }
    }
    for (const [base, label] of [[path.join(repeatDir, '.claude'), 'repeat/.claude'], [path.join(pairDir, '.claude'), 'pair/.claude'], [world.dataDir, 'plugin-data']]) {
      for (const [rel, text] of filesUnder(base, base)) texts.push({ where: `${label}/${rel}`, text: `${rel}\n${text}`, pair: null });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  /** @type {Leak[]} */
  const leaks = [];
  for (const t of texts) {
    const lower = t.text.toLowerCase();
    for (const p of t.pair ? [t.pair] : batch) {
      if (p.secret.needles.some((n) => lower.includes(n))) leaks.push({ secret: p.secret.value, cls: p.secret.cls, template: p.template.id, where: t.where });
    }
  }
  return { leaks, crashes: world.crashes };
}

/** @returns {Pair[]} */
/**
 * The pairs to play. Full: every secret in every position. Suite (default): in every position,
 * SAMPLE secrets of every class, rotated from one position to the next so that every secret
 * is still played somewhere; the same pairs on every run.
 * @param {boolean} full
 * @returns {Pair[]}
 */
function allPairs(full) {
  /** @type {Pair[]} */
  const pairs = [];
  let n = 0;
  const secrets = makeSecrets();
  TEMPLATES.forEach((template, ti) => {
    secrets.forEach((secret, si) => {
      const inClass = si % PER_CLASS;
      if (full || (inClass - ti * SAMPLE + PER_CLASS * SAMPLE * TEMPLATES.length) % PER_CLASS < SAMPLE) pairs.push({ n: n++, secret, template });
    });
  });
  // interleave templates so each batch mixes them
  const r = rng(SEED ^ 0xabcdef);
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  return pairs;
}

/**
 * Child: play the batches of slice `k` of `of`, print the leaks as JSON.
 * @param {number} k
 * @param {number} of
 * @returns {Promise<void>}
 */
async function worker(k, of) {
  for (const key of Object.keys(process.env)) if (/^(?:CLAUDE|NSIT_|GIT_)/.test(key)) delete process.env[key];
  process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'nsit-fuzz-home-'));
  const plugin = await loadPlugin();
  const pairs = allPairs(FULL);
  /** @type {Leak[]} */
  const leaks = [];
  /** @type {string[]} */
  const crashes = [];
  let played = 0;
  for (let b = k, i = k * BATCH; i < pairs.length; b += of, i += of * BATCH) {
    const batch = pairs.slice(i, i + BATCH);
    const r = await playBatch(plugin, batch, b);
    leaks.push(...r.leaks);
    crashes.push(...r.crashes);
    played += batch.length;
  }
  fs.rmSync(process.env.HOME, { recursive: true, force: true });
  process.stdout.write(JSON.stringify({ played, leaks, crashes: [...new Set(crashes)] }) + '\n');
}

/**
 * Parent: split the pairs over child processes and report.
 * @returns {Promise<number>} exit code
 */
async function parent() {
  const started = Date.now();
  const secrets = makeSecrets();
  const pairs = allPairs(FULL);
  const of = Math.max(1, Math.min(os.availableParallelism?.() ?? os.cpus().length, 12));
  const self = fileURLToPath(import.meta.url);
  /** @type {Promise<{ played: number, leaks: Leak[], crashes: string[] }>[]} */
  const runs = [];
  for (let k = 0; k < of; k++) {
    runs.push(new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [self, '--worker', String(k), String(of), ...(FULL ? ['--full'] : [])], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', (code) => {
        try { resolve(JSON.parse(out.trim().split('\n').pop() ?? '')); } catch { reject(new Error(`fuzz worker ${k} exited ${code} without a result`)); }
      });
    }));
  }
  const results = await Promise.all(runs);
  const played = results.reduce((s, r) => s + r.played, 0);
  const leaks = results.flatMap((r) => r.leaks);
  const crashes = [...new Set(results.flatMap((r) => r.crashes))];
  for (const c of crashes.slice(0, 20)) process.stdout.write(`CRASH: ${c}\n`);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const mode = FULL ? 'full mode: every secret in every position' : `suite mode: ${SAMPLE} secrets of each class per position, all ${secrets.length} secrets played; --full for all ${secrets.length * TEMPLATES.length} pairs`;
  if (new Set(pairs.map((p) => p.secret.value)).size !== secrets.length) {
    process.stdout.write('learned fuzz: the sample leaves a secret unplayed (harness error)\n');
    return 1;
  }
  if (played !== pairs.length) {
    process.stdout.write(`learned fuzz: played ${played} of ${pairs.length} pairs (harness error)\n`);
    return 1;
  }
  if (leaks.length) {
    const seen = new Set();
    for (const l of leaks) {
      const key = `${l.template}\0${l.where.replace(/\(.*\)$/, '')}\0${l.cls}`;
      if (seen.has(key)) continue;
      seen.add(key);
      process.stdout.write(`LEAK: ${l.cls} secret ${JSON.stringify(l.secret)} via template ${l.template} in ${l.where}\n`);
    }
    const pairsLeaking = new Set(leaks.map((l) => `${l.secret}\0${l.template}`)).size;
    const templates = new Set(leaks.map((l) => l.template)).size;
    process.stdout.write(`learned fuzz: ${pairsLeaking} of ${played} secret-position pairs LEAKED (${templates} of ${TEMPLATES.length} templates; ${mode}; ${secs}s)\n`);
    return 1;
  }
  if (crashes.length) {
    process.stdout.write(`learned fuzz: ${crashes.length} distinct handler crashes (nothing leaked)\n`);
    return 1;
  }
  process.stdout.write(`learned fuzz: ${played} secret-position pairs tried, none leaked (${TEMPLATES.length} positions, 3 sessions each; ${mode}; ${secs}s)\n`);
  return 0;
}

if (process.argv[2] === '--worker') {
  await worker(Number(process.argv[3]), Number(process.argv[4]));
} else {
  process.exitCode = await parent();
}
