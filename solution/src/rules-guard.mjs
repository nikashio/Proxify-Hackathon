// @ts-check
// Guard inference:
// 1. Auto-attach a `watch` guard when `nsit remember` saves a clear edit/command prohibition
//    without an explicit `--guard`.
// 2. Enforce explicit file/command prohibitions already written in `CLAUDE.md`,
//    `CLAUDE.local.md`, and `.claude/rules/*.md` in `watch` mode (strike 1 warns, strike 2 blocks).

import fs from 'node:fs';
import path from 'node:path';
import { localStrikeCounts } from './store.mjs';
import { bashGuardMatches, safeRegExp } from './match.mjs';

/**
 * Reject a regex that nests a quantifier inside a quantified group (ReDoS guard).
 * @param {string} src
 * @returns {boolean}
 */
function nestedRepeat(src) {
  return /\([^)]*[+*?][^)]*\)[+*{]/.test(src);
}

/** @typedef {import('./types.mjs').Guard} Guard */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').Scope} Scope */

const KNOWN_CLI = new Set([
  'npm', 'yarn', 'pnpm', 'pip', 'pip3', 'pytest', 'poetry', 'uv',
  'docker', 'kubectl', 'terraform', 'rm', 'git', 'psql', 'mysql',
  'make', 'cargo', 'go', 'bundle', 'rails', 'mvn', 'gradle', 'npx',
  'sudo', 'curl', 'wget', 'bun', 'bunx', 'deno', 'gem', 'rake', 'composer', 'php', 'artisan', 'pipenv', 'conda',
  'brew', 'apt', 'apt-get', 'helm', 'gh', 'aws', 'gcloud', 'ssh', 'scp', 'rsync', 'sed', 'gofmt', 'rustfmt',
  'jest', 'vitest', 'eslint', 'prettier', 'tsc', 'node', 'python', 'python3', 'ruby', 'dotnet', 'swift', 'flutter',
]);

/**
 * @param {string} s
 * @returns {string}
 */
function escRe(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turn a project-relative path or glob into a safe regex source for an Edit guard.
 * @param {string} raw
 * @returns {string | null}
 */
function pathTokenToRegex(raw) {
  const clean = raw.replace(/^[`'"]+|[`'",.;:)]+$/g, '').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.includes('..') || clean.startsWith('http')) return null;
  if (!clean.includes('/') && !/\.[a-z0-9]{1,8}$/i.test(clean)) return null;
  if (clean.endsWith('/**')) return `^${escRe(clean.slice(0, -3))}/`;
  if (clean.endsWith('/*')) return `^${escRe(clean.slice(0, -2))}/`;
  if (clean.endsWith('/')) return `^${escRe(clean.slice(0, -1))}/`;
  if (clean.includes('*')) {
    const src = '^' + clean.split('*').map(escRe).join('[^/]*') + '$';
    return safeRegExp(src) && !nestedRepeat(src) ? src : null;
  }
  return `^${escRe(clean)}$`;
}

/**
 * Regex source for a path named in a rule. A folder that exists in the project, or a slash path
 * with no file extension, covers everything under it ("src/genproto" is a folder, not a file).
 * @param {string} raw
 * @param {string} [projectDir]
 * @returns {string | null}
 */
function pathPattern(raw, projectDir) {
  const clean = raw.replace(/^[`'"]+|[`'",.;:)]+$/g, '').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.includes('..') || clean.startsWith('http')) return null;
  if (/^(?:e\.g|i\.e|etc|vs|v?\d+(?:\.\d+)+)$/i.test(clean)) return null;
  if (!clean.includes('*') && !clean.endsWith('/')) {
    if (projectDir) {
      try { if (fs.statSync(path.join(projectDir, clean)).isDirectory()) return `^${escRe(clean)}/`; } catch { /* not there */ }
    }
    if (clean.includes('/') && !/\.[a-z0-9]{1,8}$/i.test(clean)) return `^${escRe(clean)}(?:/|$)`;
  }
  return pathTokenToRegex(raw);
}

const NEG = "(?:never|do not|don't|don’t|must not|mustn't)";
const PATH_TOKEN = "([`'\"]?[A-Za-z0-9._*/-]+\\/[A-Za-z0-9._*/-]*[`'\"]?|[`'\"]?[A-Za-z0-9._-]+\\.[a-z0-9]{1,8}[`'\"]?)";
// A ban said the way people say it: up to seven plain words between the verb and the path
// ("never edit a migration in migrations/", "do not touch the generated files in src/genproto").
const LOOSE_FILE_BAN = new RegExp(`\\b${NEG}\\s+(?:hand[- ]?edit|manually\\s+edit|edit|modify|change|touch|write(?:\\s+to)?|overwrite|alter|delete)\\s+(?:[A-Za-z'’-]+\\s+){0,7}?${PATH_TOKEN}`, 'i');
// What may follow the path for the ban to be a blanket one. Anything else ("without a changelog
// entry", "unless asked", "just to make CI pass") makes it a conditional rule: no guard is inferred.
const BLANKET_TAIL = /^(?:\s*(?:files?|folders?|directory|dir|directly|by hand|manually|ever|at all|yourself|anymore|again|here|once (?:it|they) exists?|once (?:it is |it's |they are )?(?:applied|merged|shipped|released|committed|deployed)))*\s*(?:(?:because|since|as|so)\b.*)?$/i;
const LEAVE_ALONE = new RegExp(`\\bleave\\s+${PATH_TOKEN}\\s+(?:alone|untouched|as[- ]is)\\b`, 'i');

/**
 * The path a blanket edit ban names in its own words, or null.
 * @param {string} clean
 * @returns {string | null}
 */
function looseFileBan(clean) {
  const leave = LEAVE_ALONE.exec(clean);
  if (leave) return leave[1];
  const m = LOOSE_FILE_BAN.exec(clean);
  if (!m) return null;
  const tail = clean.slice(m.index + m[0].length).split(/[.,;:!?]/)[0];
  return BLANKET_TAIL.test(tail) ? m[1] : null;
}

const KIND_OF_FILE_BAN = new RegExp(`\\b${NEG}\\s+(?:hand[- ]?edit|manually\\s+edit|edit|modify|change|touch|overwrite|alter)\\s+(?:(?:a|an|any|the|our|existing|old|applied|committed|merged|shipped|released)\\s+){0,3}([a-z][a-z0-9_-]{2,30})\\s+(?:files?|folder|directory|dir)\\b`, 'i');
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'out', 'coverage']);

/**
 * The one folder a blanket edit ban means when it names a kind of file instead of a path
 * ("never edit an existing migration file" in a project with one `migrations` folder), or null.
 * Looked for by name, singular or plural, at the top of the project and one level down.
 * @param {string} clean
 * @param {string} projectDir
 * @returns {string | null}
 */
function kindOfFileFolder(clean, projectDir) {
  const m = KIND_OF_FILE_BAN.exec(clean);
  if (!m || !BLANKET_TAIL.test(clean.slice(m.index + m[0].length).split(/[.,;:!?]/)[0])) return null;
  const noun = m[1].toLowerCase();
  const names = new Set([noun, `${noun}s`, noun.replace(/s$/, '')]);
  /** @param {string} rel @returns {string[]} */
  const dirs = (rel) => {
    try {
      return fs.readdirSync(path.join(projectDir, rel), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name)).map((d) => (rel ? `${rel}/${d.name}` : d.name));
    } catch { return []; }
  };
  const top = dirs('');
  const found = [...top, ...top.slice(0, 40).flatMap(dirs)].filter((d) => names.has(path.basename(d).toLowerCase()));
  return found.length === 1 ? found[0] : null;
}

const FILE_EXT = /\.(?:md|mdx|json|ya?ml|toml|lock|txt|sh|css|scss|html|sql|xml|ini|cfg|conf|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|php|java|kt|swift|c|h|cpp)$/i;
/** A name that reads as code, not as a word: dotted (`console.log`, `os::system`) or with an underscore inside (`var_dump`). */
const CODE_NAME = '[A-Za-z_$][\\w$]*(?:(?:\\.|::)[A-Za-z_$][\\w$]*)+|[A-Za-z$][A-Za-z0-9$]*_[A-Za-z0-9$][\\w$]*';
const CODE_BAN = new RegExp(`\\b${NEG}\\s+(?:ever\\s+)?(?:(?:use|call|add|write|import|leave|commit|put)\\s+|log\\s+(?:with|through|via)\\s+)?(?:(?:a|an|any|the|raw|bare|plain|direct)\\s+){0,2}\`?(${CODE_NAME})(?:\\(\\))?\`?`, 'i');
const CODE_BAN_MORE = new RegExp(`^\\s*(?:,\\s*(?:or|and)?|or|and|nor)\\s*\`?(${CODE_NAME})(?:\\(\\))?\`?`, 'i');

/**
 * The call or member a rule bans from being written ("never console.log", "do not call
 * os.system", "never use var_dump or print_r"), as a regex for the text of an edit, or null.
 * A dotted name or one with an underscore inside; a file name is not one.
 * @param {string} clean
 * @returns {string | null}
 */
function codeBan(clean) {
  const m = CODE_BAN.exec(clean);
  if (!m || FILE_EXT.test(m[1])) return null;
  const names = [m[1]];
  let rest = clean.slice(m.index + m[0].length);
  for (let k = 0; k < 3; k++) {
    const n = CODE_BAN_MORE.exec(rest);
    if (!n || FILE_EXT.test(n[1])) break;
    names.push(n[1]);
    rest = rest.slice(n[0].length);
  }
  const alt = names.map(escRe).join('|');
  return `(?<![\\w$.])${names.length > 1 ? `(?:${alt})` : alt}(?![\\w$])`;
}

/**
 * The path pattern for a file guard on a rule: its scope paths, else the existing folder the
 * rule names ("in src/payment we ..."), else null.
 * @param {string} rule
 * @param {{ paths?: string[] }} scope
 * @param {string} [projectDir]
 * @returns {string | null}
 */
export function fileGuardPath(rule, scope, projectDir) {
  const where = (scope.paths ?? []).map((p) => pathPattern(p, projectDir)).filter(/** @returns {x is string} */ (x) => Boolean(x));
  const named = where.length || !projectDir ? null : namedFolder(rule, projectDir);
  const pattern = where.length === 1 ? where[0] : where.length > 1 ? `(?:${where.join('|')})` : named ? `^${escRe(named)}/` : null;
  return pattern && safeRegExp(pattern) && !nestedRepeat(pattern) ? pattern : null;
}

/**
 * Is a file guard's pattern code rather than a path? A call (`eval\(`), words with a space
 * between them (`import\s+moment`), or a dotted name that does not end in a file extension
 * (`console\.log`, not `Gemfile\.lock`).
 * @param {string} pattern
 * @returns {boolean}
 */
export function codeNotPath(pattern) {
  if (/[A-Za-z_$\])]\\\(/.test(pattern)) return true;
  if (/\\s|\s/.test(pattern) && /[A-Za-z]{2}/.test(pattern)) return true;
  const m = /^\^?(?:\\b)?((?:[A-Za-z_$][\w$]*\\\.)+)([A-Za-z_$][\w$]*)(?:\\b)?\$?$/.exec(pattern);
  return Boolean(m) && !FILE_EXT.test(`.${m?.[2]}`);
}

/**
 * The existing folder a rule says it is about ("in src/payment we only ..."), or null.
 * @param {string} clean
 * @param {string} projectDir
 * @returns {string | null}
 */
function namedFolder(clean, projectDir) {
  for (const m of clean.matchAll(/\b(?:in|inside|under|within)\s+`?((?:[\w.@-]+\/)*[\w.@-]+)\/?`?/gi)) {
    if (m[1].includes('..')) continue;
    try { if (fs.statSync(path.join(projectDir, m[1])).isDirectory()) return m[1]; } catch { /* not a folder here */ }
  }
  return null;
}

/** A forced push in any spelling: --force, -f, +refspec is left alone; --force-with-lease is the safe form. */
const FORCE_PUSH = String.raw`^git\s+push\b[^|;&\n]*\s(?:--force(?!-with-lease|-if-includes)|-[a-zA-Z]*f[a-zA-Z]*)(?![\w-])`;
/** Words that may follow a banned command without narrowing the ban. */
const BLANKET_WORD = /^(?:here|anymore|ever|again|directly|manually|locally|yourself)$/i;
const BLANKET_CMD_TAIL = /^(?:(?:here|anymore|any more|ever|again|directly|manually|by hand|at all|locally|yourself|in (?:this|the|our) (?:repo|repository|project|codebase|monorepo|workspace)|for (?:this|the|our) (?:repo|repository|project|codebase))(?:\s+|$))*$/i;
const STOP_SECOND = new Set(['in', 'on', 'at', 'to', 'for', 'here', 'there', 'directly', 'unless', 'without', 'instead', 'or', 'and', 'nor', 'when', 'if', 'from', 'by', 'until', 'till', 'before', 'after', 'while', 'with', 'as', 'the', 'a', 'an', 'this', 'that', 'these', 'those', 'it', 'any', 'more', 'because', 'since', 'so', 'but', 'is', 'are', 'was']);
const LIST_WORD = /^(?:or|and|nor)$/i;
/** A span in quotes or backticks that stands as one word ('rake release'), or one bare word. */
const BAN_TOKEN = /(?<=^|\s)([`'"])([^`'"]+)\1(?=$|[\s,.;:!?)])|\S+/g;

/**
 * One command of a ban, read from its words: a well-known program or ./script, its subcommand
 * words (two when bare, three when the rule quoted the command) and one flag.
 * @param {string[]} w
 * @param {boolean} quoted the words are one quoted span, so all of them must be used
 * @returns {{ prog: string, subs: string[], flag: string, used: number } | null}
 */
function banCommand(w, quoted) {
  const first = (w[0] ?? '').toLowerCase();
  if (!KNOWN_CLI.has(first) && !/^\.\/[\w./-]+$/.test(w[0] ?? '')) return null;
  /** @type {string[]} */
  const subs = [];
  let i = 1;
  while (subs.length < (quoted ? 3 : 2) && w[i] && /^[a-z][a-z0-9:._-]*$/.test(w[i]) && (quoted || (!STOP_SECOND.has(w[i].toLowerCase()) && !BLANKET_WORD.test(w[i])))) subs.push(w[i++]);
  let flag = '';
  if (w[i] && /^--?[A-Za-z][\w-]*$/.test(w[i])) flag = w[i++];
  if (quoted && i < w.length) return null;
  return { prog: first.startsWith('./') ? w[0] : first, subs, flag, used: i };
}

/**
 * The command a rule bans in its own words ("never run npm install, use pnpm install",
 * "do not run 'rake release' or 'gem push'", "always use pnpm, never npm"), as a Bash guard
 * pattern with its alternative, or null.
 * Only well-known programs and ./scripts, and never a pattern that would block the alternative.
 * @param {string} clean
 * @param {boolean} [timeBoxed] the save carries an end condition, so "until ..." does not narrow the ban
 * @returns {{ pattern: string, instead: string } | null}
 */
function commandBan(clean, timeBoxed = false) {
  // "never force push", "no force-push to main": said in words, whatever the branch
  if (new RegExp(`\\b(?:${NEG}|no)\\s+(?:ever\\s+)?force[- ]?push`, 'i').test(clean) && !/\b(?:without|unless|except)\b/i.test(clean)) {
    return { pattern: FORCE_PUSH, instead: /--force-with-lease/.test(clean) ? extractInstead(clean) : clean };
  }
  /** @type {{ prog: string, subs: string[], flag: string }[]} */
  let cmds = [];
  const verb = new RegExp(`\\b${NEG}\\s+(?:ever\\s+)?(?:run|execute|use|call|invoke)\\s+(?:(?:plain|bare|just|a|the)\\s+)?`, 'i').exec(clean);
  if (verb) {
    // the ban's own clause: a command, then "or"/"and" and another command, then only blanket words
    const clause = clean.slice(verb.index + verb[0].length).replace(/,\s*(?=(?:or|and|nor)\s)/gi, ' ').split(/[.;!?](?:\s|$)|,\s|\s+[-–—]\s+|\s+\(/)[0].trim();
    const units = [...clause.matchAll(BAN_TOKEN)].map((m) => (m[2] ? { words: m[2].trim().split(/\s+/), quoted: true } : { words: [m[0]], quoted: false }));
    let i = 0;
    for (;;) {
      const u = units[i];
      if (!u) return null;
      /** @type {ReturnType<typeof banCommand>} */
      let c = null;
      if (u.quoted) {
        c = banCommand(u.words, true);
        i++;
      } else {
        // bare words run on until a quoted span
        /** @type {string[]} */
        const run = [];
        for (let k = i; k < units.length && !units[k].quoted; k++) run.push(units[k].words[0]);
        c = banCommand(run, false);
        if (c) i += c.used;
      }
      if (!c) return null;
      cmds.push(c);
      if (units[i] && !units[i].quoted && LIST_WORD.test(units[i].words[0]) && units[i + 1]) { i++; continue; }
      break;
    }
    // anything else after it ("in scripts", "from a laptop", "on the data folder", more arguments)
    // makes the ban narrower than a pattern can say: no guard
    let rest = units.slice(i).map((u) => u.words.join(' ')).join(' ');
    if (timeBoxed) rest = rest.replace(/(?:^|\s)(?:until|till)\b.*$/i, '');
    if (!BLANKET_CMD_TAIL.test(rest)) return null;
  } else {
    // "always use pnpm, never npm": the banned program follows "never" directly
    const bare = /\bnever\s+`?([a-z0-9][a-z0-9_-]*)`?(?=\s*(?:[.,;:)]|$))/i.exec(clean);
    if (!bare || !KNOWN_CLI.has(bare[1].toLowerCase()) || !/\b(?:always|use|using|only)\b/i.test(clean)) return null;
    cmds = [{ prog: bare[1].toLowerCase(), subs: [], flag: '' }];
  }
  // "never run npm or yarn install": which words belong to which program is not certain, so no guard
  if (cmds.length > 1 && cmds.some((c) => !c.subs.length && !c.flag) && cmds.some((c) => c.subs.length || c.flag)) return null;
  const progs = cmds.map((c) => c.prog);
  /** @param {string} name pip also bans pip3 */
  const prog = (name) => (name === 'pip' ? 'pip3?' : escRe(name));
  /** @param {{ prog: string, subs: string[], flag: string }} c */
  const one = (c) => `${prog(c.prog)}${c.subs.map((x) => `\\s+${escRe(x)}`).join('')}\\b${c.flag ? `[^|;&\\n]*\\s${escRe(c.flag)}(?![\\w-])` : ''}`;
  const bareProgram = cmds.length === 1 && !cmds[0].subs.length && !cmds[0].flag && cmds[0].prog !== 'pip';
  const pattern = bareProgram ? cmds[0].prog : cmds.length === 1 ? `^${one(cmds[0])}` : `^(?:${cmds.map(one).join('|')})`;
  if (!safeRegExp(pattern) || nestedRepeat(pattern)) return null;
  // the alternative the rule names ("use pnpm install", "always yarn"), when it is another well-known program
  for (const m of clean.matchAll(/\b(?:always(?:\s+use)?|use|using)\s+`?([a-z0-9][a-z0-9_-]*)/gi)) {
    const alt = m[1].toLowerCase();
    if (progs.includes(alt) || !KNOWN_CLI.has(alt)) continue;
    const said = clean.slice(m.index).split(/[.;!?]|,?\s+(?:never|not|instead of|rather than)\b/i)[0].replace(/[`,\s]+$/, '').trim();
    const command = said.replace(/^(?:always\s+)?(?:use\s+|using\s+)?/i, '').replace(/`/g, '').replace(/\s+instead$/i, '');
    if (bashGuardMatches(pattern, command)) return null;
    return { pattern, instead: said };
  }
  // no other program named: what the rule says after the ban, or the rule itself
  const instead = extractInstead(clean);
  // when the rule names no alternative, "instead" is the rule itself and its backticks hold the banned command
  if (instead === clean.slice(0, 180)) return { pattern, instead };
  const spans = [...instead.matchAll(/([`'"])([^`'"]+)\1/g)].map((m) => m[2]);
  // with no quoted command, the alternative is the sentence itself, also read without its "use"
  const checkList = spans.length ? spans : [instead, instead.replace(/^(?:always\s+)?(?:use|run|using|try|prefer)\s+/i, '').replace(/[.!]+$/, '')];
  /** @param {string} p */
  const blocksOwn = (p) => checkList.some((c) => bashGuardMatches(p, c));
  if (!blocksOwn(pattern)) return { pattern, instead };
  // "never run make test, use make test-no-cov": the alternative only continues the banned word
  const narrow = pattern.replace(/\\b/g, '\\b(?!-)');
  if (narrow === pattern || !safeRegExp(narrow) || blocksOwn(narrow)) return null;
  return { pattern: narrow, instead };
}

/**
 * Extract a short "what to do instead" sentence from a prohibitive rule.
 * @param {string} rule
 * @returns {string}
 */
function extractInstead(rule) {
  const clean = rule.replace(/^\s*[-*]\s+/, '').trim();
  const afterSemi = /(?:;\s*|\.\s+|,\s+(?=(?:regenerate|generate|add|create|run|make|ask)\b)|\binstead[,:\s]+|\balways\s+|(?<!\b(?:never|not|don't|don’t|dont|can't|cannot|mustn't)\s+(?:ever\s+)?)\buse\s+)(.+)$/i.exec(clean);
  if (afterSemi) {
    const part = clean.slice(afterSemi.index).replace(/^[;.,\s]+/, '').trim();
    if (part.length >= 8 && part.length <= 180) return part;
  }
  return clean.slice(0, 180);
}

/**
 * When a rule or decision saved via `nsit remember` is an explicit blanket edit or command
 * prohibition and no `--guard` was passed, infer a conservative `watch` guard (strike 1 warns,
 * strike 2 blocks). Returns undefined for style rules, conditional rules or ambiguous wording.
 * The path or program is taken from the scope when the save gave one, otherwise from the rule's
 * own words, the same way a line in CLAUDE.md is read.
 * @param {string} rule
 * @param {Scope} scope
 * @param {string} [projectDir]
 * @param {boolean} [timeBoxed] the save carries an end condition (--until), so "until ..." in the rule is its end, not a condition
 * @returns {Guard | undefined}
 */
export function inferWatchGuard(rule, scope, projectDir, timeBoxed = false) {
  const text = (rule || '').trim();
  if (!text) return undefined;

  // 1. Blanket path edit ban (never/do not edit/modify/touch files in <path>, or leave <path> alone)
  const editBan = /\b(?:never|do not|don't|must not|mustn't)\s+(?:edit|modify|change|touch|write(?:\s+to)?|overwrite|alter|delete)\s+(?:(?:any\s+)?files?\s+(?:in|inside|under)\b|anything\s+(?:in|inside|under)\b|[`'"]?[A-Za-z0-9._-]+\/|[`'"]?[A-Za-z0-9._-]+\.[a-z0-9]{1,8}\b)|\bleave\b[^.!?]{0,50}\b(?:alone|untouched|as[- ]is)\b/i;
  if (scope.paths && scope.paths.length && editBan.test(text)) {
    const parts = scope.paths.map((p) => pathPattern(p, projectDir)).filter(/** @returns {x is string} */ (x) => Boolean(x));
    if (parts.length) {
      const pattern = parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`;
      if (safeRegExp(pattern) && !nestedRepeat(pattern)) {
        return { tool: 'Edit', pattern, mode: 'watch', instead: extractInstead(text) };
      }
    }
  }

  // 1b. The same ban in looser words, with the path named in the rule itself
  const named = looseFileBan(text.replace(/^\s*[-*]\s+/, ''));
  if (named) {
    const pattern = pathPattern(named, projectDir);
    if (pattern && safeRegExp(pattern) && !nestedRepeat(pattern)) {
      return { tool: 'Edit', pattern, mode: 'watch', instead: extractInstead(text) };
    }
  }

  // 1c. The same ban naming a kind of file the project keeps in one folder ("never edit an existing migration file")
  const folder = projectDir ? kindOfFileFolder(text, projectDir) : null;
  if (folder) return { tool: 'Edit', pattern: `^${escRe(folder)}/`, mode: 'watch', instead: extractInstead(text) };

  // 1d. A ban on writing a call or a member into the files of a folder ("in src/payment ... never
  // console.log"): the guard tests the text of the edit as well as its path
  const code = codeBan(text);
  if (code) {
    const pattern = fileGuardPath(text, scope, projectDir);
    if (pattern) return { tool: 'Edit', pattern, content: code, mode: 'watch', instead: extractInstead(text) };
  }

  // 2. Explicit command ban with a single command scope pattern
  const cmdBan = /\b(?:never|do not|don't|must not|mustn't)\s+(?:run|execute|invoke|call|use)\b/i;
  if (scope.commands && scope.commands.length >= 1 && scope.commands.length <= 4 && cmdBan.test(text)) {
    const instead = extractInstead(text);
    const spans = [...instead.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const checkList = spans.length ? spans : [instead];
    // several scope entries ("pip install,pip3 install") are one ban; an entry that matches the
    // alternative the rule names ("npm install,pnpm install") is there for recall, not to be banned
    const banned = scope.commands.filter((c) => safeRegExp(c) && !nestedRepeat(c) && !checkList.some((x) => bashGuardMatches(c, x)));
    if (instead && banned.length) {
      const pattern = banned.length === 1 ? banned[0] : `(?:${banned.join('|')})`;
      if (safeRegExp(pattern) && !nestedRepeat(pattern) && !checkList.some((c) => bashGuardMatches(pattern, c))) return { tool: 'Bash', pattern, mode: 'watch', instead };
    }
  }

  // 2b. A command ban that names a well-known program in its own words
  if (!(timeBoxed ? /\b(?:without|unless|except|before|if|when|while)\b/i : /\b(?:without|unless|until|except|before|if|when|while)\b/i).test(text)) {
    const ban = commandBan(text.replace(/^\s*[-*]\s+/, ''), timeBoxed);
    if (ban) return { tool: 'Bash', pattern: ban.pattern, mode: 'watch', instead: ban.instead };
  }

  return undefined;
}

/**
 * Read CLAUDE.md, CLAUDE.local.md and `.claude/rules/*.md` in the project root.
 * @param {string} projectDir
 * @returns {{ rel: string, abs: string, lines: string[] }[]}
 */
function readProjectRuleFiles(projectDir) {
  /** @type {{ rel: string, abs: string, lines: string[] }[]} */
  const files = [];
  for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
    const abs = path.join(projectDir, name);
    try {
      files.push({ rel: name, abs, lines: fs.readFileSync(abs, 'utf8').split(/\r?\n/) });
    } catch { /* absent */ }
  }
  const rulesDir = path.join(projectDir, '.claude', 'rules');
  /** @param {string} dir */
  const walk = (dir) => {
    /** @type {fs.Dirent[]} */
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.md')) {
        try {
          const rel = path.relative(projectDir, full).split(path.sep).join('/');
          files.push({ rel, abs: full, lines: fs.readFileSync(full, 'utf8').split(/\r?\n/) });
        } catch { /* unreadable */ }
      }
    }
  };
  walk(rulesDir);
  return files;
}

/**
 * Deterministic slug for a synthetic CLAUDE.md / rules guard so strikes persist across sessions.
 * @param {string} tool
 * @param {string} pattern
 * @returns {string}
 */
function syntheticId(tool, pattern) {
  const slug = pattern.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'rule';
  return `claude-md-${tool.toLowerCase()}-${slug}`;
}

/**
 * Extract conservative `watch` guards from explicit prohibition lines in `CLAUDE.md`,
 * `CLAUDE.local.md`, and `.claude/rules/*.md`.
 * @param {string} projectDir
 * @param {Memory[]} activeMemories already-loaded active memories (avoid duplicating guards)
 * @returns {Memory[]}
 */
export function claudeMdGuards(projectDir, activeMemories) {
  const files = readProjectRuleFiles(projectDir);
  if (!files.length) return [];

  const existing = new Set(activeMemories.filter((m) => m.guard).map((m) => `${m.guard?.tool}:${m.guard?.pattern}`));
  const seenIds = new Set();
  /** @type {Memory[]} */
  const out = [];

  for (const f of files) {
    let inFence = false;
    for (let i = 0; i < f.lines.length; i++) {
      const raw = f.lines[i];
      if (/^\s*```/.test(raw)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('|')) continue;
      const clean = line.replace(/^[-*]\s+/, '').trim();
      if (clean.length > 260) continue;

      // File edit prohibition: "Never edit files inside migrations/ directly..." or "Leave src/legacy/ alone..."
      const fileMatch =
        /\b(?:never|do not|don't|must not|mustn't)\s+(?:edit|modify|change|touch|write(?:\s+to)?|overwrite|alter|delete)\s+(?:(?:any\s+)?files?\s+(?:in|inside|under)\s+|anything\s+(?:in|inside|under)\s+)?([`'"]?[A-Za-z0-9._*/-]+\/[A-Za-z0-9._*/-]*[`'"]?|[`'"]?[A-Za-z0-9._-]+\.[a-z0-9]{1,8}[`'"]?)/i.exec(clean)
        ?? /\bleave\s+([`'"]?[A-Za-z0-9._*/-]+\/[A-Za-z0-9._*/-]*[`'"]?|[`'"]?[A-Za-z0-9._-]+\.[a-z0-9]{1,8}[`'"]?)\s+(?:alone|untouched|as[- ]is)\b/i.exec(clean);

      const fileToken = fileMatch ? fileMatch[1] : looseFileBan(clean);
      if (fileToken) {
        const pattern = pathPattern(fileToken, projectDir);
        if (pattern && !existing.has(`Edit:${pattern}`)) {
          const id = syntheticId('Edit', pattern);
          if (!seenIds.has(id)) {
            seenIds.add(id);
            out.push({
              id,
              kind: 'rule',
              status: 'active',
              who: `${f.rel}:${i + 1}`,
              when: '',
              why: `Written rule in ${f.rel}:${i + 1}`,
              scope: { paths: [fileToken.replace(/^[`'"]+|[`'",.;:)]+$/g, '')] },
              guard: { tool: 'Edit', pattern, mode: 'watch', instead: extractInstead(clean) },
              strikes: 0,
              rule: clean,
              tier: 'shared',
              file: f.abs,
            });
          }
          continue;
        }
      }

      // Command prohibition: "Never run npm install; always use pnpm install instead"
      const ban = commandBan(clean);
      if (ban && !existing.has(`Bash:${ban.pattern}`)) {
        const { pattern, instead } = ban;
        const id = syntheticId('Bash', pattern);
        if (!seenIds.has(id)) {
          seenIds.add(id);
          out.push({
            id,
            kind: 'rule',
            status: 'active',
            who: `${f.rel}:${i + 1}`,
            when: '',
            why: `Written rule in ${f.rel}:${i + 1}`,
            scope: { commands: [pattern] },
            guard: { tool: 'Bash', pattern, mode: 'watch', instead },
            strikes: 0,
            rule: clean,
            tier: 'shared',
            file: f.abs,
          });
        }
      }
    }
  }

  if (out.length) {
    const counts = localStrikeCounts(projectDir);
    for (const m of out) if (counts.has(m.id)) m.localStrikes = counts.get(m.id);
  }
  return out;
}
