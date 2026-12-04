// @ts-check
// nsit command line: argument parsing and the subcommand table.

import path from 'node:path';
import { runContext } from './context.mjs';
import { loadMemories, saveMemory, updateMemory, newId, today, ensureLocalExcluded, asGuard, formatMemory, KINDS } from './store.mjs';
import { findSecrets, redact } from './secrets.mjs';
import { nearDuplicate, looksLikeProgress } from './text.mjs';
import { safeRegExp } from './match.mjs';
import { runCheck } from './check.mjs';
import { lint, find } from './lint.mjs';

/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').MemoryKind} MemoryKind */
/** @typedef {import('./types.mjs').Scope} Scope */
/** @typedef {import('./types.mjs').Until} Until */
/** @typedef {import('./types.mjs').JsonValue} JsonValue */

/**
 * @typedef {object} ParsedArgs
 * @property {string} command
 * @property {string[]} positionals
 * @property {Record<string, string[]>} flags  every value given for a flag, in order; boolean flags get "true"
 */

/**
 * @typedef {object} Subcommand
 * @property {string} usage
 * @property {string[]} booleans   flags that take no value
 * @property {(args: ParsedArgs, ctx: RunContext) => number} run  returns the exit code
 */

export const EXIT_OK = 0;
export const EXIT_FINDINGS = 1;
export const EXIT_USAGE = 2;
export const EXIT_REFUSED = 3;
export const EXIT_NOT_IMPLEMENTED = 64;

/** @param {string} s */
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
/** @param {string} s */
const err = (s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n');

/**
 * Last value of a flag, or undefined.
 * @param {ParsedArgs} args
 * @param {string} name
 * @returns {string | undefined}
 */
function flag(args, name) {
  const v = args.flags[name];
  return v && v.length ? v[v.length - 1] : undefined;
}

/**
 * Every value of a repeatable list flag, each split on commas.
 * @param {ParsedArgs} args
 * @param {string} name
 * @returns {string[]}
 */
function listFlag(args, name) {
  return (args.flags[name] ?? []).flatMap((v) => v.split(',')).map((s) => s.trim()).filter((s) => s && s !== 'true');
}

/**
 * @param {ParsedArgs} args
 * @returns {boolean}
 */
const wantsJson = (args) => flag(args, 'json') === 'true';

/**
 * @param {string} msg
 * @returns {number}
 */
function usageError(msg) {
  err(`nsit: ${msg}`);
  return EXIT_USAGE;
}

/**
 * @param {string} msg
 * @returns {number}
 */
function refuse(msg) {
  err(`nsit: refused: ${msg}`);
  return EXIT_REFUSED;
}

/**
 * @param {string} raw
 * @returns {JsonValue | undefined}
 */
function parseJson(raw) {
  try {
    return /** @type {JsonValue} */ (JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * @param {RunContext} ctx
 * @param {string} id
 * @returns {Memory | undefined}
 */
function byId(ctx, id) {
  return loadMemories(ctx.projectDir).find((m) => m.id === id);
}

/**
 * @param {Scope} scope
 * @returns {string}
 */
function scopeSummary(scope) {
  if (scope.global) return 'global';
  const parts = [];
  if (scope.paths) parts.push(`paths ${scope.paths.join(',')}`);
  if (scope.commands) parts.push(`commands ${scope.commands.join(',')}`);
  if (scope.prompts) parts.push(`prompts ${scope.prompts.join(',')}`);
  return parts.join('; ');
}

/**
 * Memory as plain JSON (no derived absolute path).
 * @param {RunContext} ctx
 * @param {Memory} m
 * @returns {Record<string, unknown>}
 */
function memoryJson(ctx, m) {
  const { file, extra, ...rest } = m;
  void extra;
  return { ...rest, file: path.relative(ctx.projectDir, file).split(path.sep).join('/') };
}

/** @type {Subcommand['run']} */
function cmdRemember(args, ctx) {
  const kind = flag(args, 'kind');
  const rule = flag(args, 'rule');
  const why = flag(args, 'why');
  const who = flag(args, 'who');
  const source = flag(args, 'source');
  if (!kind || !KINDS.includes(/** @type {MemoryKind} */ (kind))) return usageError(`--kind must be one of ${KINDS.join(', ')}`);
  if (!rule || rule === 'true') return usageError('--rule TEXT is required');
  if (!why || why === 'true') return refuse('--why is required: say the reason behind the rule');
  if (!who || who === 'true') return refuse('--who is required: say who said or decided it');

  const paths = listFlag(args, 'paths');
  const commands = listFlag(args, 'commands');
  const prompts = listFlag(args, 'prompts');
  const anchors = listFlag(args, 'anchors');

  // secrets: never echo the value
  for (const [name, value] of /** @type {[string, string][]} */ ([['rule', rule], ['why', why], ['who', who], ['source', source ?? ''], ['anchors', anchors.join(' ')], ['until', flag(args, 'until') ?? ''], ['guard', flag(args, 'guard') ?? '']])) {
    const hits = findSecrets(value, ctx.projectDir);
    if (hits.length) return refuse(`--${name} holds a secret (${hits[0].kind}). Record where it lives (for example the env variable name), never the value.`);
  }

  for (const c of commands) if (!safeRegExp(c)) return usageError(`--commands: invalid regex "${c}"`);

  /** @type {Until | undefined} */
  let until;
  const untilRaw = flag(args, 'until');
  if (untilRaw) {
    const v = parseJson(untilRaw);
    const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
    const allowed = ['date', 'fileAbsent', 'fileExists', 'gitTag', 'gitBranchMerged', 'note'];
    if (!v || typeof v !== 'object' || Array.isArray(v) || keys.length !== 1 || !allowed.includes(keys[0]) || typeof v[keys[0]] !== 'string') {
      return usageError(`--until must be JSON with exactly one of ${allowed.join(', ')}, e.g. {"gitTag":"v2.0"}`);
    }
    if (keys[0] === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v.date))) return usageError('--until date must be YYYY-MM-DD');
    until = /** @type {Until} */ ({ [keys[0]]: String(v[keys[0]]) });
  }

  const guardRaw = flag(args, 'guard');
  const guard = guardRaw ? asGuard(parseJson(guardRaw)) : undefined;
  if (guardRaw && !guard) return usageError('--guard must be JSON like {"tool":"Bash","pattern":"regex","mode":"watch","instead":"..."} with tool Bash, Edit or Write');
  if (guard && !safeRegExp(guard.pattern)) return usageError(`--guard pattern is not a valid regex`);
  if (guardRaw) {
    const g = parseJson(guardRaw);
    if (g && typeof g === 'object' && !Array.isArray(g) && g.mode !== undefined && g.mode !== 'watch' && g.mode !== 'block') return usageError('--guard mode must be watch or block');
  }

  if (!until && looksLikeProgress(rule)) {
    return refuse('this reads like a progress or status note, not a durable rule. Add --until (e.g. {"gitBranchMerged":"name"} or {"date":"YYYY-MM-DD"}) so it retires itself, or leave it out of memory.');
  }

  const supersedes = flag(args, 'supersedes');
  const all = loadMemories(ctx.projectDir);
  const old = supersedes ? all.find((m) => m.id === supersedes) : undefined;
  if (supersedes && !old) return refuse(`--supersedes ${supersedes}: no memory with that id (see nsit list --all)`);

  for (const m of all) {
    if (m.status !== 'active' || m.id === supersedes) continue;
    if (nearDuplicate(m.rule, rule)) {
      return refuse(`an active memory already says nearly the same thing: ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). Update it with --supersedes ${m.id}, or retire it first.`);
    }
  }

  const tier = flag(args, 'private') === 'true' ? 'local' : 'shared';
  /** @type {Scope} */
  const scope = {};
  if (paths.length) scope.paths = paths;
  if (commands.length) scope.commands = commands;
  if (prompts.length) scope.prompts = prompts;
  if (!paths.length && !commands.length && !prompts.length) scope.global = true;

  /** @type {Memory} */
  const memory = {
    id: newId(ctx.projectDir, rule),
    kind: /** @type {MemoryKind} */ (kind),
    status: 'active',
    who,
    when: today(),
    why,
    scope,
    strikes: 0,
    rule: rule.trim(),
    tier,
    file: '',
  };
  if (source && source !== 'true') memory.source = source;
  if (until) memory.until = until;
  if (anchors.length) memory.anchors = anchors;
  if (guard) memory.guard = guard;
  if (old) memory.supersedes = old.id;

  saveMemory(ctx.projectDir, memory);
  if (tier === 'local') ensureLocalExcluded(ctx.projectDir);
  if (old) updateMemory(old, (m) => { m.status = 'retired'; m.retiredReason = `superseded by ${memory.id}`; });

  if (wantsJson(args)) out(JSON.stringify({ id: memory.id, file: path.relative(ctx.projectDir, memory.file), tier, supersedes: old?.id ?? null }));
  else out(memory.id);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdRetire(args, ctx) {
  const id = args.positionals[0];
  const reason = flag(args, 'reason');
  if (!id) return usageError('retire needs an ID');
  if (!reason || reason === 'true') return usageError('retire needs --reason TEXT');
  if (findSecrets(reason, ctx.projectDir).length) return refuse('--reason holds a secret');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  updateMemory(m, (x) => { x.status = 'retired'; x.retiredReason = reason; });
  if (wantsJson(args)) out(JSON.stringify({ id, status: 'retired', retiredReason: reason }));
  else out(`${id}: ${m.status} -> retired (${reason})`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdList(args, ctx) {
  const showAll = flag(args, 'all') === 'true';
  const list = loadMemories(ctx.projectDir).filter((m) => showAll || m.status === 'active');
  if (wantsJson(args)) {
    out(JSON.stringify(list.map((m) => memoryJson(ctx, m))));
    return EXIT_OK;
  }
  for (const m of list) {
    const status = showAll ? `${m.status}, ` : '';
    const guard = m.guard ? `, guard ${m.guard.mode}` : '';
    out(redact(`${m.id} [${status}${m.kind}, ${m.tier}, ${scopeSummary(m.scope)}${guard}] ${m.rule.replace(/\s+/g, ' ')}`, ctx.projectDir));
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdShow(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('show needs an ID');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  if (wantsJson(args)) out(JSON.stringify(memoryJson(ctx, m)));
  else out(redact(`file: ${path.relative(ctx.projectDir, m.file)}\ntier: ${m.tier}\n${formatMemory(m)}`, ctx.projectDir));
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdStrike(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('strike needs an ID');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  const updated = updateMemory(m, (x) => {
    x.strikes = (x.strikes || 0) + 1;
    if (x.guard && x.guard.mode === 'watch' && x.strikes >= 2) x.guard.mode = 'block';
  });
  if (wantsJson(args)) out(JSON.stringify({ id, strikes: updated.strikes, mode: updated.guard?.mode ?? null }));
  else out(`${id}: strikes ${updated.strikes}${updated.guard ? `, guard ${updated.guard.mode}` : ''}`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdCheck(args, ctx) {
  const { changes } = runCheck(ctx.projectDir);
  if (wantsJson(args)) out(JSON.stringify(changes));
  else for (const c of changes) out(redact(`${c.id}: ${c.from} -> ${c.to} (${c.reason})`, ctx.projectDir));
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdLint(args, ctx) {
  const findings = lint(ctx.projectDir).map((f) => redact(f, ctx.projectDir));
  if (wantsJson(args)) out(JSON.stringify(findings));
  else for (const f of findings) out(f);
  return findings.length ? EXIT_FINDINGS : EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdFind(args, ctx) {
  const text = args.positionals.join(' ').trim();
  if (!text) return usageError('find needs TEXT');
  const hits = find(ctx.projectDir, text);
  if (wantsJson(args)) out(JSON.stringify(hits.map((h) => ({ ...h, text: redact(h.text, ctx.projectDir) }))));
  else for (const h of hits) out(redact(`${h.file}:${h.line}: ${h.text}`, ctx.projectDir));
  return EXIT_OK;
}

/** @type {Record<string, Subcommand>} */
export const subcommands = {
  remember: {
    usage: 'remember --kind K --rule TEXT --why TEXT --who TEXT [--source TEXT] [--paths a,b] [--commands re1,re2] [--prompts k1,k2] [--until JSON] [--anchors a,b] [--guard JSON] [--private] [--supersedes ID] [--json]',
    booleans: ['private', 'json'],
    run: cmdRemember,
  },
  retire: { usage: 'retire ID --reason TEXT [--json]', booleans: ['json'], run: cmdRetire },
  list: { usage: 'list [--all] [--json]', booleans: ['all', 'json'], run: cmdList },
  show: { usage: 'show ID [--json]', booleans: ['json'], run: cmdShow },
  strike: { usage: 'strike ID [--json]', booleans: ['json'], run: cmdStrike },
  check: { usage: 'check [--json]', booleans: ['json'], run: cmdCheck },
  lint: { usage: 'lint [--json]', booleans: ['json'], run: cmdLint },
  find: { usage: 'find TEXT [--json]', booleans: ['json'], run: cmdFind },
};

/**
 * Parse argv (without node and script). `--flag value`, `--flag=value`, repeated
 * flags accumulate; flags listed in `booleans` take no value.
 * @param {string[]} argv
 * @returns {ParsedArgs}
 */
export function parseArgs(argv) {
  const [command = '', ...rest] = argv;
  const booleans = subcommands[command]?.booleans ?? [];
  /** @type {ParsedArgs} */
  const parsed = { command, positionals: [], flags: {} };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=');
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      /** @type {string} */
      let value;
      if (eq !== -1) value = arg.slice(eq + 1);
      else if (booleans.includes(name) || i + 1 >= rest.length) value = 'true';
      else value = rest[++i];
      (parsed.flags[name] ??= []).push(value);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}

/** @returns {string} */
function usage() {
  return ['usage: nsit <command> [options]', '', ...Object.values(subcommands).map((s) => `  nsit ${s.usage}`)].join('\n') + '\n';
}

/**
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv) {
  const args = parseArgs(argv);
  if (!args.command || args.command === 'help' || args.command === '--help' || args.command === '-h') {
    process.stdout.write(usage());
    return args.command ? EXIT_OK : EXIT_USAGE;
  }
  const sub = subcommands[args.command];
  if (!sub) {
    process.stderr.write(`nsit: unknown command "${args.command}"\n` + usage());
    return EXIT_USAGE;
  }
  return sub.run(args, runContext());
}
