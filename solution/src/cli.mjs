// @ts-check
// nsit command line: argument parsing and the subcommand table.
// Skeleton: every subcommand reports "not implemented" and exits 64.

import { runContext } from './context.mjs';

/** @typedef {import('./types.mjs').RunContext} RunContext */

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

/**
 * @param {string} name
 * @returns {(args: ParsedArgs, ctx: RunContext) => number}
 */
function notImplemented(name) {
  return () => {
    process.stderr.write(`nsit ${name}: not implemented\n`);
    return EXIT_NOT_IMPLEMENTED;
  };
}

/** @type {Record<string, Subcommand>} */
export const subcommands = {
  remember: {
    usage: 'remember --kind K --rule TEXT --why TEXT --who TEXT [--source TEXT] [--paths a,b] [--commands re1,re2] [--prompts k1,k2] [--until JSON] [--anchors a,b] [--guard JSON] [--private] [--supersedes ID] [--json]',
    booleans: ['private', 'json'],
    run: notImplemented('remember'),
  },
  retire: { usage: 'retire ID --reason TEXT [--json]', booleans: ['json'], run: notImplemented('retire') },
  list: { usage: 'list [--all] [--json]', booleans: ['all', 'json'], run: notImplemented('list') },
  show: { usage: 'show ID [--json]', booleans: ['json'], run: notImplemented('show') },
  strike: { usage: 'strike ID [--json]', booleans: ['json'], run: notImplemented('strike') },
  check: { usage: 'check [--json]', booleans: ['json'], run: notImplemented('check') },
  lint: { usage: 'lint [--json]', booleans: ['json'], run: notImplemented('lint') },
  find: { usage: 'find TEXT [--json]', booleans: ['json'], run: notImplemented('find') },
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
