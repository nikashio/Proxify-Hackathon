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

/** A forced push in any spelling: --force, -f, +refspec is left alone; --force-with-lease is the safe form. */
const FORCE_PUSH = String.raw`^git\s+push\b[^|;&\n]*\s(?:--force(?!-with-lease|-if-includes)|-[a-zA-Z]*f[a-zA-Z]*)(?![\w-])`;
/** Words that may follow a banned command without narrowing the ban. */
const BLANKET_WORD = /^(?:here|anymore|ever|again|directly|manually|locally|yourself)$/i;
const BLANKET_CMD_TAIL = /^(?:(?:here|anymore|any more|ever|again|directly|manually|by hand|at all|locally|yourself|in (?:this|the|our) (?:repo|repository|project|codebase|monorepo|workspace)|for (?:this|the|our) (?:repo|repository|project|codebase))(?:\s+|$))*$/i;
const STOP_SECOND = new Set(['in', 'on', 'at', 'to', 'for', 'here', 'there', 'directly', 'unless', 'without', 'instead', 'or', 'and', 'when', 'if', 'from']);

/**
 * The command a rule bans in its own words ("never run npm install, use pnpm install",
 * "always use pnpm, never npm"), as a Bash guard pattern with its alternative, or null.
 * Only well-known programs and ./scripts, and never a pattern that would block the alternative.
 * @param {string} clean
 * @returns {{ pattern: string, instead: string } | null}
 */
function commandBan(clean) {
  // "never force push", "no force-push to main": said in words, whatever the branch
  if (new RegExp(`\\b(?:${NEG}|no)\\s+(?:ever\\s+)?force[- ]?push`, 'i').test(clean) && !/\b(?:without|unless|except)\b/i.test(clean)) {
    return { pattern: FORCE_PUSH, instead: /--force-with-lease/.test(clean) ? extractInstead(clean) : clean };
  }
  /** @type {string[]} */
  let progs = [];
  /** @type {string[]} */
  let subs = [];
  let flag = '';
  const verb = new RegExp(`\\b${NEG}\\s+(?:ever\\s+)?(?:run|execute|use|call|invoke)\\s+`, 'i').exec(clean);
  if (verb) {
    // the ban's own clause, word by word: program, "or program", up to two subcommand words, one flag
    const clause = clean.slice(verb.index + verb[0].length).split(/[.;!?](?:\s|$)|,\s|\s+[-–—]\s+|\s+\(/)[0].replace(/`/g, '').trim();
    const t = clause.split(/\s+/).filter(Boolean);
    const first = (t[0] ?? '').toLowerCase();
    if (!KNOWN_CLI.has(first) && !/^\.\/[\w./-]+$/.test(t[0] ?? '')) return null;
    progs = [first.startsWith('./') ? t[0] : first];
    let i = 1;
    while (t[i]?.toLowerCase() === 'or' && KNOWN_CLI.has((t[i + 1] ?? '').toLowerCase())) { progs.push(t[i + 1].toLowerCase()); i += 2; }
    if (progs.length === 1) {
      while (subs.length < 2 && t[i] && /^[a-z][a-z0-9:._-]*$/.test(t[i]) && !STOP_SECOND.has(t[i].toLowerCase()) && !BLANKET_WORD.test(t[i])) subs.push(t[i++]);
      if (t[i] && /^--?[A-Za-z][\w-]*$/.test(t[i])) flag = t[i++];
    }
    // anything else after it ("in scripts", "from a laptop", "on the data folder", more arguments)
    // makes the ban narrower than a pattern can say: no guard
    if (!BLANKET_CMD_TAIL.test(t.slice(i).join(' '))) return null;
  } else {
    // "always use pnpm, never npm": the banned program follows "never" directly
    const bare = /\bnever\s+`?([a-z0-9][a-z0-9_-]*)`?(?=\s*(?:[.,;:)]|$))/i.exec(clean);
    if (!bare || !KNOWN_CLI.has(bare[1].toLowerCase()) || !/\b(?:always|use|using|only)\b/i.test(clean)) return null;
    progs = [bare[1].toLowerCase()];
  }
  /** @param {string} name pip also bans pip3 */
  const prog = (name) => (name === 'pip' ? 'pip3?' : escRe(name));
  const tail = flag ? `[^|;&\\n]*\\s${escRe(flag)}(?![\\w-])` : '';
  const pattern = progs.length > 1 ? `^(?:${progs.map(prog).join('|')})\\b`
    : subs.length || flag || progs[0] === 'pip' ? `^${prog(progs[0])}${subs.map((x) => `\\s+${escRe(x)}`).join('')}\\b${tail}`
      : progs[0];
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
  const spans = [...instead.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const checkList = spans.length ? spans : [instead];
  if (checkList.some((c) => bashGuardMatches(pattern, c))) return null;
  return { pattern, instead };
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
 * @returns {Guard | undefined}
 */
export function inferWatchGuard(rule, scope, projectDir) {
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
  if (!/\b(?:without|unless|until|except|before|if|when|while)\b/i.test(text)) {
    const ban = commandBan(text.replace(/^\s*[-*]\s+/, ''));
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
