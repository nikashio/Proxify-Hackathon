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
 * Extract a short "what to do instead" sentence from a prohibitive rule.
 * @param {string} rule
 * @returns {string}
 */
function extractInstead(rule) {
  const clean = rule.replace(/^\s*[-*]\s+/, '').trim();
  const afterSemi = /(?:;\s*|\.\s+|\binstead[,:\s]+|\balways\s+|\buse\s+)(.+)$/i.exec(clean);
  if (afterSemi) {
    const part = clean.slice(afterSemi.index).replace(/^[;.\s]+/, '').trim();
    if (part.length >= 8 && part.length <= 180) return part;
  }
  return clean.slice(0, 180);
}

/**
 * When a rule or decision saved via `nsit remember` is an explicit blanket edit or command
 * prohibition and no `--guard` was passed, infer a conservative `watch` guard (strike 1 warns,
 * strike 2 blocks). Returns undefined for style rules or ambiguous wording.
 * @param {string} rule
 * @param {Scope} scope
 * @returns {Guard | undefined}
 */
export function inferWatchGuard(rule, scope) {
  const text = (rule || '').trim();
  if (!text) return undefined;

  // 1. Blanket path edit ban (never/do not edit/modify/touch files in <path>, or leave <path> alone)
  const editBan = /\b(?:never|do not|don't|must not|mustn't)\s+(?:edit|modify|change|touch|write(?:\s+to)?|overwrite|alter|delete)\s+(?:(?:any\s+)?files?\s+(?:in|inside|under)\b|anything\s+(?:in|inside|under)\b|[`'"]?[A-Za-z0-9._-]+\/|[`'"]?[A-Za-z0-9._-]+\.[a-z0-9]{1,8}\b)|\bleave\b[^.!?]{0,50}\b(?:alone|untouched|as[- ]is)\b/i;
  if (scope.paths && scope.paths.length && editBan.test(text)) {
    const parts = scope.paths.map(pathTokenToRegex).filter(/** @returns {x is string} */ (x) => Boolean(x));
    if (parts.length) {
      const pattern = parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`;
      if (safeRegExp(pattern) && !nestedRepeat(pattern)) {
        return { tool: 'Edit', pattern, mode: 'watch', instead: extractInstead(text) };
      }
    }
  }

  // 2. Explicit command ban with a single command scope pattern
  const cmdBan = /\b(?:never|do not|don't|must not|mustn't)\s+(?:run|execute|invoke|call|use)\b/i;
  if (scope.commands && scope.commands.length === 1 && cmdBan.test(text)) {
    const pattern = scope.commands[0];
    const instead = extractInstead(text);
    const spans = [...instead.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const checkList = spans.length ? spans : [instead];
    if (safeRegExp(pattern) && !nestedRepeat(pattern) && instead && !checkList.some((c) => bashGuardMatches(pattern, c))) {
      return { tool: 'Bash', pattern, mode: 'watch', instead };
    }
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

      if (fileMatch) {
        const pattern = pathTokenToRegex(fileMatch[1]);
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
              scope: { paths: [fileMatch[1].replace(/^[`'"]+|[`'",.;:)]+$/g, '')] },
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
      const cmdMatch = /\b(?:never|do not|don't|must not|mustn't)\s+(?:run|execute|use)\s+`?(\.?\/?[a-z0-9][a-z0-9._-]*(?:\s+[a-z0-9][a-z0-9._-]*)?)`?(?=\s|[.,;:]|$)/i.exec(clean);
      if (cmdMatch && /\b(?:instead|always|use)\b/i.test(clean)) {
        const words = cmdMatch[1].trim().split(/\s+/);
        const prog = words[0];
        if (KNOWN_CLI.has(prog) || prog.startsWith('./')) {
          // Avoid picking up filler English as second word ("npm in", "npm here", "npm for", "npm directly")
          const STOP_SECOND = new Set(['in', 'on', 'at', 'to', 'for', 'here', 'there', 'directly', 'unless', 'without', 'instead', 'or', 'and', 'when', 'if', 'from']);
          const cmdWords = words.length === 2 && !STOP_SECOND.has(words[1].toLowerCase()) ? words : [prog];
          const pattern = cmdWords.length === 1 ? cmdWords[0] : `^${escRe(cmdWords[0])}\\s+${escRe(cmdWords[1])}\\b`;
          const instead = extractInstead(clean);
          const spans = [...instead.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
          const checkList = spans.length ? spans : [instead];
          if (safeRegExp(pattern) && !nestedRepeat(pattern) && !existing.has(`Bash:${pattern}`) && !checkList.some((c) => bashGuardMatches(pattern, c))) {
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
    }
  }

  if (out.length) {
    const counts = localStrikeCounts(projectDir);
    for (const m of out) if (counts.has(m.id)) m.localStrikes = counts.get(m.id);
  }
  return out;
}
