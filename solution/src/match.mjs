// @ts-check
// Scope and guard matching (docs/CONTRACT.md section 1, "Matching rules").

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parseCommand, commandHeads, programWords, runs, isCdOnly, mentionMask, innerCommands, inlineCodeStrings, assignments, writeTargets } from './shell.mjs';
import { findFiles } from './walk.mjs';
import { escapeRegExp } from './text.mjs';

/** @typedef {import('./shell.mjs').Part} Part */
/** @typedef {import('./shell.mjs').WriteTarget} WriteTarget */

/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').Guard} Guard */

/** @type {Map<string, RegExp>} */
const globCache = new Map();

/**
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
  const cached = globCache.get(glob);
  if (cached) return cached;
  let g = glob.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const out = new RegExp(`^${re}$`);
  globCache.set(glob, out);
  return out;
}

/**
 * Does a project-relative path match a glob ("src/checkout/**", "*.md")?
 * A glob without wildcards also matches everything below it as a folder.
 * @param {string} relPath
 * @param {string} glob
 * @returns {boolean}
 */
export function globMatch(relPath, glob) {
  const p = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!glob) return false;
  if (!/[*?]/.test(glob)) {
    const g = glob.replace(/^\.\//, '').replace(/\/+$/, '');
    return p === g || p.startsWith(g + '/');
  }
  return globToRegExp(glob).test(p);
}

/**
 * Compile a regex source safely; invalid patterns never match.
 * @param {string} source
 * @returns {RegExp | null}
 */
export function safeRegExp(source) {
  try {
    return new RegExp(source);
  } catch {
    return null;
  }
}

/**
 * Does a regex apply a repeat to a group that itself holds a repeat (`(a+)+`, `(\w*)*`, `(a+|b)*`)?
 * Such patterns can take exponential time to match.
 * @param {string} source
 * @returns {boolean}
 */
export function nestedRepeat(source) {
  /** @type {{ inner: boolean }[]} */
  const stack = [];
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { stack.push({ inner: false }); continue; }
    const quant = c === '+' || c === '*' || (c === '{' && /^\{\d*,?\d*\}/.test(source.slice(i)));
    if (c === ')') {
      const g = stack.pop();
      const next = source[i + 1];
      const repeated = next === '+' || next === '*' || (next === '{' && /^\{\d*,\d*\}/.test(source.slice(i + 1)));
      if (g && g.inner && repeated) return true;
      if (g && g.inner && stack.length) stack[stack.length - 1].inner = true;
      if (repeated && stack.length) stack[stack.length - 1].inner = true;
      continue;
    }
    if (quant && stack.length) stack[stack.length - 1].inner = true;
  }
  return false;
}

/**
 * Project-relative, `/`-separated path of an absolute path, or null when it lies outside.
 * @param {string} absPath
 * @param {string} projectDir
 * @returns {string | null}
 */
export function relativeToProject(absPath, projectDir) {
  if (!absPath) return null;
  const abs = path.resolve(projectDir, absPath);
  let rel = path.relative(projectDir, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    // macOS /var vs /private/var and other symlinked roots
    try {
      const realProject = fs.realpathSync(projectDir);
      let realAbs = abs;
      try { realAbs = fs.realpathSync(abs); } catch { realAbs = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); }
      rel = path.relative(realProject, realAbs);
    } catch {
      return null;
    }
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  }
  return rel.split(path.sep).join('/');
}

/**
 * Memories whose scope applies to a Bash command: a `scope.commands` pattern matches
 * the full command, or one of its parts the way a Bash guard pattern does
 * (bashGuardMatches: `^git commit` in `git add -A && git commit`, never in `echo "git commit"`).
 * @param {Memory[]} memories
 * @param {string} command
 * @returns {Memory[]}
 */
export function memoriesForCommand(memories, command) {
  return memories.filter((m) => (m.scope.commands ?? []).some((src) => {
    if (timedTest(src, command)) return true;
    const program = programGuardName(src); // a program the command never names cannot run in it
    return (program === null || command.includes(program)) && bashGuardMatches(src, command);
  }));
}

/** Generic file basenames too broad to match a prompt without their folder path. */
const GENERIC_BASENAMES = new Set([
  'index.js', 'index.ts', 'index.mjs', 'index.cjs', 'index.jsx', 'index.tsx', 'index.py', 'index.html',
  'main.js', 'main.ts', 'main.mjs', 'main.py', 'main.go', 'main.rs',
  'app.js', 'app.ts', 'app.jsx', 'app.tsx', 'app.py',
  'test.js', 'test.ts', 'test.mjs', 'test.py',
  'readme.md', 'claude.md', 'agents.md', 'package.json', 'tsconfig.json',
  'pyproject.toml', 'requirements.txt', 'go.mod', 'cargo.toml', 'gemfile', 'composer.json',
  'makefile', 'dockerfile', '.env', '.gitignore',
]);

/**
 * Does a non-global lesson match a user prompt via its command scope, file anchors, or path scope,
 * so the lesson reaches Claude at UserPromptSubmit before the first Bash command runs and fails?
 * @param {Memory} m
 * @param {string} text clipped prompt
 * @param {string[]} promptPaths explicit `/`-containing path tokens extracted from the prompt
 * @returns {boolean}
 */
function lessonMatchesPrompt(m, text, promptPaths) {
  if (m.kind !== 'lesson' || m.scope.global) return false;
  for (const src of m.scope.commands ?? []) {
    const body = src.replace(/^\^/, '').replace(/(?<!\\)\$$/, '').trim();
    if (!/[A-Za-z0-9_-]{3,}/.test(body)) continue;
    const re = safeRegExp(body);
    if (!re) continue;
    if (timedMatches(re, '', 'i').length || timedMatches(re, 'the quick brown fox', 'i').length) continue;
    const hits = timedMatches(re, text, 'i');
    for (const [i, len] of hits) {
      if (len < 3) continue;
      const before = i > 0 ? text[i - 1] : '';
      const after = i + len < text.length ? text[i + len] : '';
      if ((before && /[A-Za-z0-9_]/.test(before)) || (after && /[A-Za-z0-9_]/.test(after))) continue;
      return true;
    }
  }
  for (const a of m.anchors ?? []) {
    if (!a || a.startsWith('dep:')) continue;
    const rel = a.split('#')[0].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel) continue;
    if (new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(rel)}(?![A-Za-z0-9_./-])`, 'i').test(text)) return true;
    const base = path.posix.basename(rel);
    if (base.includes('.') && !GENERIC_BASENAMES.has(base.toLowerCase())) {
      if (new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(base)}(?![A-Za-z0-9_./-])`, 'i').test(text)) return true;
    }
  }
  if ((m.scope.paths ?? []).length && promptPaths.length) {
    if ((m.scope.paths ?? []).some((g) => promptPaths.some((p) => globMatch(p, g)))) return true;
  }
  return false;
}

/**
 * Memories whose scope.prompts keywords appear in a prompt (case-insensitive, whole words),
 * plus non-global lessons whose scope.commands, file anchors or scope.paths are named in the prompt.
 * @param {Memory[]} memories
 * @param {string} prompt
 * @returns {Memory[]}
 */
export function memoriesForPrompt(memories, prompt) {
  const text = prompt.length > 8000 ? prompt.slice(0, 8000) : prompt;
  const promptPaths = [...new Set(
    (text.match(/(?:^|[\s`'("])(?:\.\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+/g) ?? [])
      .map((s) => s.replace(/^[\s`'("]+/, '').replace(/^\.\//, '').replace(/[.,;:!?)'"`]+$/, ''))
      .filter(Boolean),
  )];
  return memories.filter((m) => {
    const byKeyword = (m.scope.prompts ?? []).some((k) => {
      const kw = k.trim();
      if (!kw) return false;
      return new RegExp(`(?<![A-Za-z0-9_])${keywordForms(kw)}(?![A-Za-z0-9_])`, 'i').test(text);
    });
    return byKeyword || lessonMatchesPrompt(m, text, promptPaths);
  });
}

/**
 * A prompt keyword as a regex source that also matches its ordinary other forms, when its last
 * word is plain letters: test(s|ed|ing), releas(e|es|ed|ing), cit(y|ies).
 * @param {string} kw
 * @returns {string}
 */
function keywordForms(kw) {
  const m = /^(.*?)([A-Za-z]{3,})$/.exec(kw);
  if (!m) return escapeRegExp(kw).replace(/\s+/g, '\\s+');
  const head = escapeRegExp(m[1]).replace(/\s+/g, '\\s+');
  const word = m[2];
  if (/[^aeiou]y$/i.test(word)) return `${head}${word.slice(0, -1)}(?:y|ies|ied)`;
  if (/e$/i.test(word)) return `${head}${word.slice(0, -1)}(?:e|es|ed|ing)`;
  return `${head}${word}(?:s|es|ed|ing)?`;
}

// ---- patterns from memory files run under a time limit (docs/CONTRACT.md, Bounded time) ----

/** @type {import('node:vm').Context | null} */
let vmContext = null;
/** @type {import('node:vm').Script | null} */
let vmScript = null;
/** Patterns that already ran out of time in this process count as no match. */
const tooSlow = new Set();
const PATTERN_TIMEOUT_MS = 50;

/**
 * Every match of a pattern from a memory file in a text, as [index, length] pairs,
 * run in a vm context with a time limit. A pattern that takes too long gives no match.
 * @param {RegExp} re
 * @param {string} text
 * @param {string} [flags] extra flags (`m` to test many lines in one run)
 * @returns {[number, number][]}
 */
function timedMatches(re, text, flags = '') {
  if (tooSlow.has(re.source)) return [];
  if (!vmScript) {
    vmContext = vm.createContext({ re: null, s: '' });
    vmScript = new vm.Script('Array.from(s.matchAll(re), (m) => [m.index, m[0].length])');
  }
  const ctx = /** @type {{ re: RegExp | null, s: string }} */ (/** @type {unknown} */ (vmContext));
  ctx.re = new RegExp(re.source, [...new Set(re.flags + 'g' + flags)].join(''));
  ctx.s = text;
  try {
    return /** @type {[number, number][]} */ (vmScript.runInContext(/** @type {import('node:vm').Context} */ (vmContext), { timeout: PATTERN_TIMEOUT_MS }));
  } catch {
    tooSlow.add(re.source);
    return [];
  } finally {
    ctx.re = null;
    ctx.s = '';
  }
}

/**
 * Does a text hold more matches of a pattern than the text it replaces (time limited)? So an edit
 * that adds a banned call is seen in a file that already has one, and an edit that only keeps or
 * removes one is not.
 * @param {string} source
 * @param {string} text
 * @param {string} oldText
 * @returns {boolean}
 */
function addsMatch(source, text, oldText) {
  const re = safeRegExp(source);
  if (!re) return false;
  const now = timedMatches(re, text).length;
  return now > 0 && now > timedMatches(re, oldText).length;
}

/**
 * Does a pattern from a memory file match a text (time limited)?
 * @param {string} source
 * @param {string} text
 * @param {string} [flags] extra flags (`i` on a disk that ignores letter case)
 * @returns {boolean}
 */
export function timedTest(source, text, flags = '') {
  const re = safeRegExp(source);
  return !!re && timedMatches(re, text, flags).length > 0;
}

/**
 * The program name of a program guard (a pattern that is only a program name:
 * optional ^ and \b, the name, optional \b and $), or null. A name never starts
 * with `-`: `--no-verify` is an option, matched as a regex.
 * @param {string} pattern
 * @returns {string | null}
 */
function programGuardName(pattern) {
  const m = /^\^?(?:\\b)?([A-Za-z0-9_.][A-Za-z0-9_.-]*)(?:\\b)?\$?$/.exec(pattern);
  return m ? m[1] : null;
}

/**
 * Every part of a command, with the parts of the commands it runs (bash -c, a shell
 * fed by a heredoc or a pipe, ssh, eval ..., and $(...) or backticks), to a small depth.
 * @param {string} command
 * @param {number} [depth]
 * @returns {Part[]}
 */
function allParts(command, depth = 0) {
  const parsed = parseCommand(command);
  /** @type {Part[]} */
  const out = [...parsed.parts];
  if (depth < 3) {
    for (const p of parsed.parts) for (const inner of innerCommands(p)) out.push(...allParts(inner, depth + 1));
    for (const sub of parsed.subs) out.push(...allParts(sub, depth + 1));
  }
  return out;
}

/**
 * Does the command run nsit (as the program of one of its parts), rather than only mention it?
 * @param {string} command
 * @returns {boolean}
 */
export function runsNsit(command) {
  return allParts(command).some((p) => programWords(p)[0]?.text.replace(/^.*\//, '') === 'nsit');
}

/**
 * Does the command run `nsit remember` (nsit as the program of one of its parts),
 * rather than only mention it?
 * @param {string} command
 * @returns {boolean}
 */
export function runsNsitRemember(command) {
  return allParts(command).some((p) => {
    const w = programWords(p);
    return w.length > 1 && w[0].text.replace(/^.*\//, '') === 'nsit' && w.slice(1).find((x) => !x.text.startsWith('-'))?.text === 'remember';
  });
}

/** nsit subcommands that only read the store/instruction files or write only the plugin's own memory store (`verify` is excluded: it runs stored commands). */
const OWN_NSIT = new Set(['find', 'list', 'show', 'proposals', 'history', 'lint', 'status', 'context', 'remember', 'retire', 'check']);
/** Separators between parts that run them one after another, never into each other. */
const SEQUENCE_SEPS = new Set(['', '&&', '||', ';', '\n']);

/**
 * Is the command nothing but calls of this plugin's own CLI that read, or write only its own
 * memory store (`remember`, `retire`, `check`)? Each part must run `nsit` or `<pluginRoot>/bin/nsit`
 * itself (no wrapper, env assignment or other path), and the command must hold no redirect, heredoc,
 * pipe, subshell, background job, substitution or `$` expansion. PreToolUse approves these only
 * after the secret guard, guarded-memory check and guard blocks have run.
 * @param {string} command
 * @param {string} pluginRoot CLAUDE_PLUGIN_ROOT, '' when unknown
 * @returns {boolean}
 */
export function ownNsit(command, pluginRoot) {
  if (!command || command.length > 4000) return false;
  const parsed = parseCommand(command);
  if (parsed.subs.length || !parsed.parts.length) return false;
  const ownBin = pluginRoot ? path.join(path.resolve(pluginRoot), 'bin', 'nsit') : '';
  return parsed.parts.every((p) => {
    if (p.depth || p.heredoc || p.stdin !== null || p.feedsShell || !SEQUENCE_SEPS.has(p.sep)) return false;
    // a `$` or backtick is literal only inside one single-quoted span ('^npm( |$)', --x='a$')
    if (p.words.some((w) => w.op || (/[$`]/.test(w.text) && !/^(?:--[a-z-]+=)?'[^']*'$/.test(command.slice(w.start, w.end))))) return false;
    const prog = p.words[0].text;
    // the bare word, or the plugin's own bin/nsit spelled exactly: no `.` or `..` segment, no
    // normalising (a `link/../` path compares equal lexically while running another binary)
    const own = prog === 'nsit' || (!!ownBin && prog === ownBin && !prog.split('/').some((seg) => seg === '.' || seg === '..'));
    return own && OWN_NSIT.has(p.words[1]?.text ?? '');
  });
}

/**
 * Memories a Bash command tries to retire via `nsit retire <id>`, or replace via
 * `nsit remember --supersedes <id>`. `guard` is the new memory's raw `--guard` JSON
 * (null for a retire or a supersede without `--guard`), so the caller can tell a
 * reworded rule that keeps its guard from one that weakens or drops it.
 * @param {string} command
 * @returns {{ id: string, guard: string | null }[]}
 */
export function nsitGuardTamperIds(command) {
  /** @type {{ id: string, guard: string | null }[]} */
  const ids = [];
  for (const p of allParts(command)) {
    const w = programWords(p);
    if (w.length < 3 || w[0].text.replace(/^.*\//, '') !== 'nsit') continue;
    const args = w.slice(1).map((x) => x.text);
    const sub = args.find((x) => !x.startsWith('-'));
    if (sub === 'retire') {
      const subIdx = args.indexOf('retire');
      for (let k = subIdx + 1; k < args.length; k++) {
        if (args[k] === '--reason') { k++; continue; }
        if (args[k].startsWith('-')) continue;
        ids.push({ id: args[k], guard: null });
        break;
      }
    } else if (sub === 'remember') {
      let sup = '';
      /** @type {string | null} */
      let guard = null;
      for (let k = 0; k < args.length; k++) {
        if (args[k] === '--supersedes' && args[k + 1]) { sup = args[++k]; }
        else if (args[k].startsWith('--supersedes=')) { sup = args[k].slice('--supersedes='.length); }
        else if (args[k] === '--guard') { guard = args[k + 1] ?? ''; k++; }
        else if (args[k].startsWith('--guard=')) { guard = args[k].slice('--guard='.length); }
      }
      if (sup) ids.push({ id: sup, guard });
    }
  }
  return ids;
}

/**
 * Does a Bash guard pattern match a command as an action? A program guard matches
 * a part only when that part runs the program: as the program after assignments,
 * wrappers and runner prefixes, as one of those wrappers or runners, or as the script
 * an interpreter is given. Any other pattern is tested against the full command and
 * each part, starting at each wrapper, runner and the program (leading assignments and
 * `cd` parts dropped); a match lying wholly inside text (quotes or a heredoc body of a
 * program that only carries text, any argument of echo, printf and the grep family,
 * a comment) is a mention and does not count; the commands a part runs (bash -c, a
 * shell fed on stdin, ssh, eval, $(...) ...) are tested too.
 * @param {string} pattern
 * @param {string} command
 * @param {number} [depth]
 * @returns {boolean}
 */
export function bashGuardMatches(pattern, command, depth = 0) {
  if (matchesAsWritten(pattern, command, depth)) return true;
  return spellings(command).some((s) => matchesAsWritten(pattern, s, depth));
}

/** command -> its other spellings, kept for the patterns tested against the same command. */
/** @type {Map<string, string[]>} */
const spellingCache = new Map();

/**
 * Other spellings of a command that run the same thing, so a guard reads what runs and not
 * only what is written: variables the command sets itself filled in (`F=-w; gofmt $F`,
 * `G=gofmt; $G -w`), `$(echo x)` replaced by x, a `for` loop's variable replaced by each of
 * its items, and every wrapper and program word as its lower-case base name
 * (`/usr/bin/env curl`, and `CURL` on a disk that ignores letter case).
 * @param {string} command
 * @returns {string[]}
 */
function spellings(command) {
  if (!command || command.length > 8000) return [];
  const cached = spellingCache.get(command);
  if (cached) return cached;
  /** @type {Set<string>} */
  const out = new Set();
  // `go  test`, `go<tab>test`: the shell reads a run of spaces or tabs between words as one space
  const flat = singleSpaced(command);
  if (flat !== command) out.add(flat);
  if (/[$`]/.test(command)) {
    /** @type {Map<string, string>} */
    const single = new Map();
    /** @type {[string, string[]][]} */
    const loops = [];
    for (const p of parseCommand(command).parts) {
      const set = assignments(p);
      if (set) {
        for (const [n, v] of set) { if (/[$`]/.test(v)) single.delete(n); else single.set(n, v); }
        continue;
      }
      const ws = p.words.filter((w) => !(!w.quoted && w.text === 'do'));
      if (ws[0]?.text === 'for' && ws[2]?.text === 'in' && /^[A-Za-z_]\w*$/.test(ws[1]?.text ?? '')) {
        loops.push([ws[1].text, ws.slice(3).filter((w) => !w.op && !/[$`]/.test(w.text)).map((w) => w.text).slice(0, 12)]);
      }
    }
    /**
     * @param {string} text
     * @param {Map<string, string>} vars
     */
    const fill = (text, vars) => text.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (m, a, b) => vars.get(a ?? b) ?? m);
    let filled = single.size ? fill(command, single) : command;
    filled = filled.replace(/\$\(\s*(?:echo|printf)\s+(?:-n\s+)?["']?([^"'()$`|;&<>\n]*?)["']?\s*\)|`\s*(?:echo|printf)\s+(?:-n\s+)?["']?([^"'()$`|;&<>\n]*?)["']?\s*`/g, (m, a, b) => a ?? b ?? m);
    if (filled !== command) out.add(filled);
    for (const [name, items] of loops.slice(0, 2)) for (const item of items) out.add(fill(filled, new Map([[name, item]])));
  }
  for (const text of [command, ...out]) {
    let cur = text;
    for (let k = 0; k < 3; k++) {
      const next = plainPrograms(cur);
      if (next === cur) break;
      out.add(next);
      cur = next;
    }
  }
  // `git -C . push`, `cargo --offline update`: the same subcommand with the program's own options in front
  for (const text of [command, ...out]) {
    for (const withValues of [false, true]) {
      const bare = withoutProgramOptions(text, withValues);
      if (bare !== text) out.add(bare);
      // `php -d display_errors=1 -l file`: the banned option stands behind another one
      const one = withoutProgramOptions(text, withValues, true, 1);
      if (one !== text) out.add(one);
    }
    // `composer -n dump-autoload`: -n takes a value for kubectl, not for every program
    const plain = withoutProgramOptions(text, false, false);
    if (plain !== text) out.add(plain);
  }
  // `make test 2>&1`, `make test > log`: the same run with its output sent somewhere else
  for (const text of [command, ...out]) {
    const bare = withoutRedirects(text);
    if (bare !== text) out.add(bare);
  }
  out.delete(command);
  const list = [...out].slice(0, 60);
  if (spellingCache.size >= 16) spellingCache.clear();
  spellingCache.set(command, list);
  return list;
}

/**
 * The command with each run of spaces and tabs outside quotes written as one space, the way
 * the shell reads it (`go  test` and `go<tab>test` as `go test`).
 * @param {string} command
 * @returns {string}
 */
function singleSpaced(command) {
  if (!/[ \t]{2,}|\t/.test(command)) return command;
  let out = '';
  let quote = '';
  let gap = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      out += c;
      if (c === '\\' && quote === '"' && i + 1 < command.length) out += command[++i];
      else if (c === quote) quote = '';
      continue;
    }
    if (c === ' ' || c === '\t') {
      if (!gap) out += ' ';
      gap = true;
      continue;
    }
    gap = false;
    if (c === '\\' && i + 1 < command.length) { out += c + command[++i]; continue; }
    if (c === '"' || c === "'") quote = c;
    out += c;
  }
  return out;
}

/**
 * The command with each part's redirections left out (`make test > log 2>&1 | tail` as
 * `make test | tail`). A part with a heredoc is left as written.
 * @param {string} command
 * @returns {string}
 */
function withoutRedirects(command) {
  /** @type {[number, number][]} */
  const cuts = [];
  for (const p of parseCommand(command).parts) {
    if (p.heredoc) continue;
    const i = p.words.findIndex((w) => w.op && /^(?:>>?|<|>&|&>>?|>\|)$/.test(w.text));
    // a redirect before the program (`> log make test`) is rare and left alone
    if (i < 1) continue;
    let from = p.words[i].start;
    // `2>`, `&>`: the descriptor or the & written against the operator belongs to it
    while (from > p.words[i - 1].end && /[\d&]/.test(command[from - 1])) from--;
    while (from > p.words[i - 1].end && /\s/.test(command[from - 1])) from--;
    cuts.push([from, p.words[p.words.length - 1].end]);
  }
  if (!cuts.length) return command;
  cuts.sort((a, b) => b[0] - a[0]);
  let out = command;
  for (const [a, b] of cuts) out = out.slice(0, a) + out.slice(b);
  return out;
}

/** Options of a program that take the next word as their value (`git -C dir`, `cargo --manifest-path f`, `kubectl -n ns`). */
const VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--manifest-path', '--config', '-Z', '--color', '--context', '-n', '--kubeconfig', '--prefix', '-H', '--host', '--profile', '--region', '--cwd', '--dir', '--project', '--exec-path', '--target-dir', '--filter']);

/**
 * The command with the options between each program and its subcommand left out
 * (`git -C . push --force` as `git push --force`, `cargo +nightly update` as `cargo update`).
 * With `withValues`, every option also takes the next plain word as its value when a word is
 * left after it to be the subcommand (`rake -f Rakefile test` as `rake test`), for the programs
 * whose value options are not in the list. Without `knownValues` no listed option takes a value
 * (`composer -n dump-autoload` as `composer dump-autoload`); `limit` drops only the first options
 * (`php -d x=1 -l f` as `php -l f`).
 * @param {string} command
 * @param {boolean} [withValues]
 * @param {boolean} [knownValues]
 * @param {number} [limit]
 * @returns {string}
 */
function withoutProgramOptions(command, withValues = false, knownValues = true, limit = Infinity) {
  /** @type {[number, number][]} */
  const cuts = [];
  for (const p of parseCommand(command).parts) {
    const { program } = commandHeads(p.words);
    if (program === -1) continue;
    let i = program + 1;
    let dropped = 0;
    while (dropped < limit && i < p.words.length && !p.words[i].op && !p.words[i].quoted && /^(?:--?|\+)\w/.test(p.words[i].text)) {
      const next = p.words[i + 1];
      const after = p.words[i + 2];
      const plainValue = withValues && !p.words[i].text.includes('=') && next && !next.op && !/^(?:--?|\+)\w/.test(next.text) && after && !after.op;
      i += (knownValues && VALUE_OPTIONS.has(p.words[i].text) && next && !next.op) || plainValue ? 2 : 1;
      dropped++;
    }
    if (i > program + 1 && i < p.words.length && !p.words[i].op) cuts.push([p.words[program + 1].start, p.words[i].start]);
  }
  if (!cuts.length) return command;
  cuts.sort((a, b) => b[0] - a[0]);
  let out = command;
  for (const [a, b] of cuts) out = out.slice(0, a) + out.slice(b);
  return out;
}

/**
 * The command with each wrapper, runner and program word reduced to its lower-case base name.
 * @param {string} command
 * @returns {string}
 */
function plainPrograms(command) {
  /** @type {[number, number, string][]} */
  const edits = [];
  for (const p of parseCommand(command).parts) {
    const { heads, program } = commandHeads(p.words);
    for (const i of program === -1 ? heads : [...heads, program]) {
      const w = p.words[i];
      if (!w || w.op || /[$`]/.test(w.text)) continue;
      const plain = w.text.replace(/^.*\//, '').toLowerCase();
      if (plain && plain !== w.text && /^[\w.@+-]+$/.test(plain)) edits.push([w.start, w.end, plain]);
    }
  }
  if (!edits.length) return command;
  edits.sort((a, b) => b[0] - a[0]);
  let out = command;
  for (const [s, e, t] of edits) out = out.slice(0, s) + t + out.slice(e);
  return out;
}

/**
 * bashGuardMatches for the command exactly as written.
 * @param {string} pattern
 * @param {string} command
 * @param {number} depth
 * @returns {boolean}
 */
function matchesAsWritten(pattern, command, depth) {
  const re = safeRegExp(pattern);
  if (!re || !command) return false;
  const program = programGuardName(pattern);
  if (program !== null) return allParts(command).some((p) => runs(p).includes(program));
  const parsed = parseCommand(command);
  const { text, joined, lines, runsInside } = guardView(parsed);
  /**
   * @param {number} s
   * @param {number} e
   */
  const isMention = (s, e) => {
    const end = Math.max(e, s + 1);
    for (let k = s; k < end; k++) if (!text[k]) return false;
    return true;
  };
  if (timedMatches(re, parsed.code).some(([i, len]) => !isMention(i, i + len))) return true;
  /** @param {number} pos offset in the joined text */
  const inCommand = (pos) => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid][0] <= pos) lo = mid; else hi = mid - 1;
    }
    return lines[lo][1] + (pos - lines[lo][0]);
  };
  if (/[\^$]/.test(pattern) && timedMatches(re, joined, 'm').some(([i, len]) => !isMention(inCommand(i), inCommand(i + len)))) return true;
  /** @type {string[]} */
  const inner = depth < 2 ? [...runsInside] : [];
  if (depth < 3) inner.push(...parsed.subs);
  return batched(inner).some((cmd) => bashGuardMatches(pattern, cmd, depth + 1));
}

/**
 * @typedef {object} GuardView
 * @property {Uint8Array} text     mentionMask of the command
 * @property {string} joined       each part from each wrapper, runner and the program, one per line
 * @property {[number, number][]} lines  each line's offset in `joined` and in the command
 * @property {string[]} runsInside the commands its parts run (innerCommands)
 */

/** What bashGuardMatches reads from a command whatever the pattern, kept per parsed command. */
/** @type {WeakMap<import('./shell.mjs').ParsedCommand, GuardView>} */
const guardViews = new WeakMap();

/**
 * The pattern-independent half of bashGuardMatches, worked out once per command, so
 * testing many patterns (guards, scope.commands) against one long command stays in bounded time.
 * Parts are taken again from each wrapper, runner and the program, for patterns anchored
 * with ^ or $; all of them go through a pattern in one run, one per line.
 * @param {import('./shell.mjs').ParsedCommand} parsed
 * @returns {GuardView}
 */
function guardView(parsed) {
  const cached = guardViews.get(parsed);
  if (cached) return cached;
  /** @type {string[]} */
  const slices = [];
  /** @type {[number, number][]} */
  const lines = [];
  let at = 0;
  /** @type {string[]} */
  const runsInside = [];
  for (const p of parsed.parts) {
    runsInside.push(...innerCommands(p));
    if (isCdOnly(p)) continue;
    const { heads, program: prog } = commandHeads(p.words);
    for (const i of prog === -1 ? heads : [...heads, prog]) {
      const start = p.words[i].start;
      const slice = parsed.code.slice(start, p.end).replace(/[\s;&|]+$/, '').replace(/\n/g, '\v');
      slices.push(slice);
      lines.push([at, start]);
      at += slice.length + 1;
    }
  }
  const view = { text: mentionMask(parsed), joined: slices.join('\n'), lines, runsInside };
  guardViews.set(parsed, view);
  return view;
}

/**
 * The commands a command runs, at most 100 on their own and the rest as one script
 * (bounded time for a command that holds thousands of them).
 * @param {string[]} commands
 * @returns {string[]}
 */
function batched(commands) {
  return commands.length <= 100 ? commands : [...commands.slice(0, 100), commands.slice(100).join('\n')];
}

/**
 * Expand a leading `~` or `$HOME`.
 * @param {string} p
 * @returns {string}
 */
function expandHome(p) {
  const home = process.env.HOME || '';
  if (p === '~' || p.startsWith('~/')) return path.join(home, p.slice(1));
  return p.replace(/^\$\{?HOME\}?(?=\/|$)/, home);
}

/**
 * A word with the variables the command itself set (`f=CLAUDE.md; ... $f`) filled in,
 * and `$PWD` when the folder is known.
 * @param {string} word
 * @param {string | null} dir
 * @param {Map<string, string>} vars
 * @returns {string}
 */
function fillVars(word, dir, vars) {
  return word.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, a, b) => {
    const name = a ?? b;
    return name === 'PWD' && dir !== null ? dir : vars.get(name) ?? m;
  });
}

/**
 * Resolve a word against a folder; null when it cannot be known (an unset variable, or an unknown folder).
 * @param {string | null} dir
 * @param {string} word
 * @param {Map<string, string>} [vars]
 * @returns {string | null}
 */
function resolveWord(dir, word, vars) {
  const w = expandHome(vars ? fillVars(word, dir, vars) : word);
  if (/[$`]/.test(w)) return null;
  if (path.isAbsolute(w)) return path.resolve(w);
  return dir === null ? null : path.resolve(dir, w);
}

/**
 * Each part of a command with the folder its paths resolve against and the variables
 * set so far: a `cd DIR` or `pushd DIR` part moves the folder for the parts after it
 * (until its `( ... )` group closes), `git -C DIR` moves it for that git command, and a
 * part that is only assignments (`f=CLAUDE.md`) sets variables. The commands a part runs
 * on this machine (bash -c, eval, a shell fed on stdin, xargs, find -exec) follow it,
 * starting in its folder. The folder is null when it cannot be known.
 * @param {string} command
 * @param {string | null} base
 * @param {Map<string, string>} vars
 * @param {number} [depth]
 * @returns {{ part: Part, dir: string | null, vars: Map<string, string> }[]}
 */
function partsWithDirs(command, base, vars, depth = 0) {
  const parsed = parseCommand(command);
  /** @type {{ part: Part, dir: string | null, vars: Map<string, string> }[]} */
  const out = [];
  let dir = base;
  /** @type {(string | null)[]} */
  const saved = [];
  for (const p of parsed.parts) {
    while (saved.length < p.depth) saved.push(dir);
    while (saved.length > p.depth) dir = /** @type {string | null} */ (saved.pop());
    const set = assignments(p);
    if (set) {
      vars = new Map(vars);
      for (const [name, value] of set) {
        const v = fillVars(value, dir, vars);
        if (/[$`]/.test(v)) vars.delete(name); else vars.set(name, v);
      }
      out.push({ part: p, dir, vars });
      continue;
    }
    const w = programWords(p);
    const prog = w[0]?.text;
    if (prog === 'cd' || prog === 'pushd') {
      const target = w.slice(1).find((x) => !/^-[LPe@]+$/.test(x.text));
      dir = !target ? expandHome('~') : target.text === '-' ? null : resolveWord(dir, target.text, vars);
      out.push({ part: p, dir, vars });
      continue;
    }
    if (prog === 'popd') { dir = null; out.push({ part: p, dir, vars }); continue; }
    let partDir = dir;
    if (prog === 'git') {
      for (let k = 1; k < w.length; k++) {
        if (w[k].text === '-C' && w[k + 1]) { partDir = resolveWord(partDir, w[k + 1].text, vars); k++; continue; }
        if (w[k].text === '-c') { k++; continue; }
        if (!w[k].text.startsWith('-')) break;
      }
    }
    out.push({ part: p, dir: partDir, vars });
    if (depth < 3) for (const inner of innerCommands(p, true)) out.push(...partsWithDirs(inner, partDir, vars, depth + 1));
  }
  if (depth < 3) for (const sub of parsed.subs) out.push(...partsWithDirs(sub, base, vars, depth + 1));
  return out;
}

/**
 * The variables every command starts with.
 * @param {string} projectDir
 * @returns {Map<string, string>}
 */
function startVars(projectDir) {
  return new Map([['CLAUDE_PROJECT_DIR', projectDir]]);
}

/**
 * The paths one write target stands for: a glob in its last segment names the entries
 * it matches; a folder that is removed, moved or restored stands for itself and the
 * files below it (bounded); a folder that files are copied into stands for those files in it.
 * @param {string} abs
 * @param {WriteTarget} t
 * @returns {string[]}
 */
function targetPaths(abs, t) {
  /** @type {string[]} */
  let list = [abs];
  if (/[*?]/.test(abs)) {
    const dir = path.dirname(abs);
    if (/[*?]/.test(dir)) return [];
    const re = globToRegExp(path.basename(abs));
    try { list = fs.readdirSync(dir).filter((n) => re.test(n)).slice(0, 200).map((n) => path.join(dir, n)); } catch { return []; }
  }
  /** @type {string[]} */
  const out = [];
  for (const one of list) {
    /** @type {fs.Stats | null} */
    let stat = null;
    try { stat = fs.statSync(one); } catch { stat = null; }
    if (t.ifExists && !stat) continue;
    if (stat && stat.isDirectory() && t.from) out.push(...t.from.map((s) => path.join(one, path.basename(s))));
    else if (stat && stat.isDirectory() && t.tree) out.push(one, ...findFiles(one, 8, () => true, 300));
    else out.push(one);
  }
  return out;
}

/**
 * Project-relative paths a Bash command writes to (redirects, tee, sed -i, mv, cp,
 * rm, truncate, git checkout, git restore ...; see writeTargets). Paths outside the project are dropped.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd] folder the command runs in (default the project)
 * @returns {string[]}
 */
export function bashWrites(command, projectDir, cwd) {
  /** @type {string[]} */
  const out = [];
  for (const abs of bashWritesAnywhere(command, projectDir, cwd)) {
    const rel = relativeToProject(abs, projectDir);
    if (rel !== null && rel !== '') out.push(rel);
  }
  return out;
}

/**
 * Every path a Bash command writes to, absolute (`~` expanded, `cd` followed),
 * inside the project or not. Used to find kept files (CLAUDE.md, .claude/rules ...) wherever they are.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function bashWritesAnywhere(command, projectDir, cwd) {
  /** @type {Set<string>} */
  const out = new Set();
  /** @type {Set<string>} */
  const seen = new Set();
  const start = cwd || projectDir;
  /** @type {{ text: string, dir: string | null }[]} */
  const sources = [command, ...spellings(command)].map((text) => ({ text, dir: start }));
  for (const s of bashScripts(command, projectDir, cwd)) sources.push({ text: s.body, dir: s.dir }, ...spellings(s.body).map((text) => ({ text, dir: s.dir })));
  for (const src of sources) {
    for (const { part, dir, vars } of partsWithDirs(src.text, src.dir, startVars(projectDir))) {
      for (const t of writeTargets(part)) {
        const abs = resolveWord(dir, t.path, vars);
        const key = `${abs}\u0000${t.tree ? 1 : 0}${t.ifExists ? 1 : 0}\u0000${t.from ? t.from.join('\u0000') : ''}`;
        if (!abs || seen.has(key)) continue;
        seen.add(key);
        for (const one of targetPaths(abs, t)) out.add(one);
      }
    }
    for (const one of findWrites(src.text, src.dir)) out.add(one);
  }
  return [...out];
}

/**
 * Files a `find` hands to something that changes them: `-delete`, `-exec <writer> {}`, or a
 * pipe into `xargs <writer>` (sed -i, rm, tee ...). The files are the ones under find's
 * folders that match its `-name`, bounded.
 * @param {string} command
 * @param {string | null} dir folder the command starts in
 * @returns {string[]}
 */
function findWrites(command, dir) {
  if (dir === null || command.length > 8000 || !/\bfind\b/.test(command)) return [];
  /** @param {string} inner a command that gets the found files as its last arguments or at `{}` */
  const changes = (inner) => {
    const part = parseCommand(inner.includes('{}') ? inner : `${inner} {}`).parts[0];
    return !!part && writeTargets(part).some((t) => t.path === '{}');
  };
  /** @type {string[]} */
  const out = [];
  const parts = parseCommand(command).parts;
  for (let k = 0; k < parts.length; k++) {
    const w = programWords(parts[k]);
    if (!w.length || w[0].text.replace(/^.*\//, '') !== 'find') continue;
    const args = w.slice(1).map((x) => x.text);
    let writes = args.includes('-delete') || innerCommands(parts[k], true).some(changes);
    const next = parts[k + 1];
    if (!writes && parts[k].sep === '|' && next) writes = innerCommands(next, true).some(changes);
    if (!writes) continue;
    const firstOption = args.findIndex((a) => a.startsWith('-') || a === '(' || a === '!');
    const roots = (firstOption === -1 ? args : args.slice(0, firstOption)).filter((a) => !/[$`]/.test(a));
    const nameAt = args.findIndex((a) => a === '-name' || a === '-iname');
    const nameRe = nameAt !== -1 && args[nameAt + 1] ? globToRegExp(args[nameAt + 1]) : null;
    for (const root of roots.length ? roots : ['.']) {
      const abs = path.resolve(dir, expandHome(root));
      /** @type {fs.Stats | null} */
      let stat = null;
      try { stat = fs.statSync(abs); } catch { stat = null; }
      if (!stat) continue;
      if (stat.isFile()) { out.push(abs); continue; }
      out.push(...findFiles(abs, 8, (f) => !nameRe || nameRe.test(path.basename(f)), 300));
    }
  }
  return out;
}

/** Shells that run a script file given as their first plain argument. */
const SCRIPT_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'source', '.']);

/**
 * The shell scripts a Bash command runs from a file (`bash t.sh`, `./t.sh`, `source env.sh`),
 * with the folder each runs in: a guard reads them like the command itself. Small text files
 * only, at most three; a file run directly counts when it has a shell shebang or a shell extension.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {{ body: string, dir: string | null }[]}
 */
function bashScripts(command, projectDir, cwd) {
  /** @type {{ body: string, dir: string | null }[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  if (!command || command.length > 8000) return out;
  let root = projectDir;
  try { root = fs.realpathSync(projectDir); } catch { /* keep the given folder */ }
  for (const text of [command, ...spellings(command)]) {
    for (const { part, dir, vars } of partsWithDirs(text, cwd || projectDir, startVars(projectDir))) {
      if (out.length >= 3) return out;
      const w = programWords(part);
      if (!w.length) continue;
      const prog = w[0].text;
      const name = prog.replace(/^.*\//, '');
      let file = '';
      const viaShell = SCRIPT_SHELLS.has(name);
      if (viaShell) {
        const args = w.slice(1);
        if (args.some((x) => /^-[a-z]*c[a-z]*$/.test(x.text))) continue;
        file = args.find((x) => !x.text.startsWith('-'))?.text ?? '';
      } else if (prog.includes('/')) file = prog;
      if (!file) continue;
      const abs = resolveWord(dir, file, vars);
      if (!abs || seen.has(abs)) continue;
      seen.add(abs);
      try {
        // only a script of this project is read: where a link leads counts, not where it sits
        const real = fs.realpathSync(abs);
        if (real !== root && !real.startsWith(root + path.sep)) continue;
        const stat = fs.statSync(real);
        if (!stat.isFile() || stat.size > 65536) continue;
        const body = fs.readFileSync(real, 'utf8');
        if (body.includes('\u0000')) continue;
        if (!viaShell && !/^#!.*\b(?:ba|z|da|k)?sh\b/.test(body) && !/\.(?:sh|bash|zsh|ksh)$/.test(abs)) continue;
        out.push({ body, dir });
      } catch { /* not readable: nothing to read */ }
    }
  }
  return out;
}

/** Folder -> whether its volume ignores letter case. */
/** @type {Map<string, boolean>} */
const caseFolds = new Map();

/**
 * Does the volume holding this existing folder ignore letter case (macOS and Windows
 * defaults)? The folder reached with every letter's case flipped is then the same inode.
 * @param {string} dir
 * @returns {boolean}
 */
export function foldsCase(dir) {
  let v = caseFolds.get(dir);
  if (v === undefined) {
    const flipped = dir.replace(/[a-z]/gi, (ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()));
    try {
      const a = fs.statSync(dir);
      const b = flipped === dir ? a : fs.statSync(flipped);
      v = flipped !== dir && a.ino === b.ino && a.dev === b.dev;
    } catch { v = false; }
    caseFolds.set(dir, v);
  }
  return v;
}

/**
 * File names that inline code in a Bash command can open (`python -c "open('CLAUDE.md', 'a')"`),
 * as written. Used by the secret write guard and the guarded-memory tamper check: such code may read or write them.
 * @param {string} command
 * @returns {string[]}
 */
export function bashInlineCodeFiles(command) {
  return allParts(command).flatMap(inlineCodeStrings);
}

/**
 * Project-relative paths that inline code in a Bash command names (see inlineCodeStrings),
 * resolved where each part runs (`cd`, variables followed). Only strings that look like a
 * file: with a `/`, a file extension, or naming something that exists. Used by file guards.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function bashInlineCodeWrites(command, projectDir, cwd) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const { part, dir, vars } of partsWithDirs(command, cwd || projectDir, startVars(projectDir))) {
    for (const s of inlineCodeStrings(part)) {
      const abs = resolveWord(dir, s, vars);
      if (!abs || !(s.includes('/') || /\.[a-z0-9]{1,6}$/.test(abs) || fs.existsSync(abs))) continue;
      const rel = relativeToProject(abs, projectDir);
      if (rel) out.add(rel);
    }
  }
  return [...out];
}

/**
 * How many of a command's parts a Bash guard pattern matches (at least 1), so a call that
 * runs a guarded command twice (`docker compose down -v; ...; docker compose down -v`) counts twice.
 * @param {string} pattern
 * @param {string} command
 * @returns {number}
 */
export function bashGuardCount(pattern, command) {
  if (!command || command.length > 8000) return 1;
  const parsed = parseCommand(command);
  let n = 0;
  for (const p of parsed.parts.slice(0, 40)) {
    if (!p.words.length || isCdOnly(p) || assignments(p)) continue;
    if (bashGuardMatches(pattern, parsed.code.slice(p.words[0].start, p.end).replace(/[\s;&|]+$/, ''))) n++;
  }
  return Math.max(1, n);
}

/**
 * Project-relative paths a Bash command names: words with `/`, or naming an existing file.
 * @param {string} command
 * @param {string} projectDir
 * @param {string} [cwd]
 * @returns {string[]}
 */
export function bashPaths(command, projectDir, cwd) {
  /** @type {string[]} */
  const out = [];
  let stats = 0;
  for (const { part, dir, vars } of partsWithDirs(command, cwd || projectDir, startVars(projectDir))) {
    for (const w of part.words) {
      if (w.op) continue;
      const t = w.text.replace(/^-*[A-Za-z_][\w.-]*=/, '');
      if (!t || /\s/.test(t) || t.startsWith('~') || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) continue;
      const bare = !t.includes('/') && !t.includes('$');
      if (bare && ++stats > 200) continue; // bounded time: look up at most 200 bare words
      const abs = resolveWord(dir, t, vars);
      if (!abs) continue;
      if (!t.includes('/')) {
        try { if (!fs.statSync(abs).isFile()) continue; } catch { continue; }
      }
      const rel = relativeToProject(abs, projectDir);
      if (rel !== null && rel !== '' && !out.includes(rel)) out.push(rel);
    }
  }
  return out;
}

/**
 * The folders a command runs in: where it starts, and every folder it changes to (`cd backend; ...`).
 * Its output's relative paths are read from one of these.
 * @param {string} command
 * @param {string} projectDir
 * @param {string | undefined} cwd
 * @returns {string[]}
 */
export function bashDirs(command, projectDir, cwd) {
  /** @type {string[]} */
  const out = [cwd || projectDir];
  for (const { dir } of partsWithDirs(command, cwd || projectDir, startVars(projectDir))) if (dir && !out.includes(dir)) out.push(dir);
  return out;
}

/**
 * Memories whose scope.paths match any of these project-relative paths.
 * @param {Memory[]} memories
 * @param {string[]} rels
 * @returns {Memory[]}
 */
export function memoriesForRelPaths(memories, rels) {
  if (!rels.length) return [];
  return memories.filter((m) => (m.scope.paths ?? []).some((g) => rels.some((r) => globMatch(r, g))));
}

/**
 * A ban on editing (edit, modify, change, alter, touch) is about files that exist. Creating a
 * new file is not an edit, and is often the very thing the rule asks for ("never edit files in
 * migrations/; always add a new migration instead"). False when the banned part of the rule also
 * names adding or creating.
 * @param {string} rule
 * @returns {boolean}
 */
function editOnlyBan(rule) {
  const m = /\b(?:never|do not|don't|don’t|must not|mustn't)\s+(?:hand[- ]?edit|manually\s+edit|edit|modify|change|alter|touch)\b([^.;!?]*)/i.exec(rule || '');
  if (!m) return false;
  const clause = m[1].split(/,\s*(?=(?:always|instead|but|use|regenerate|run|make)\b)/i)[0];
  return !/\b(?:add|create|write|put|place|save|commit|generate)\b/i.test(clause);
}

/**
 * Is every part of the command that the guard matches spelled the way the guard's own `instead`
 * says to run it? A guard on bare `pytest` whose instead is "use poetry run pytest" reads
 * `poetry run pytest` through its runner and would block the very command it recommends.
 * Only a part with a wrapper or runner in front can be the instead; the bare program never is.
 * @param {Guard} guard
 * @param {string} command
 * @returns {boolean}
 */
export function runsItsInstead(guard, command) {
  // bounded time: a long generated script is never "the instead"
  if (!guard.instead || !command || command.length > 4000) return false;
  const parsed = parseCommand(command);
  if (parsed.parts.length > 40) return false;
  let matched = 0;
  for (const p of parsed.parts) {
    if (!p.words.length || isCdOnly(p) || assignments(p)) continue;
    const text = parsed.code.slice(p.words[0].start, p.end).replace(/[\s;&|]+$/, '');
    if (!bashGuardMatches(guard.pattern, text)) continue;
    matched++;
    const { heads, program } = commandHeads(p.words);
    if (!heads.length || program === -1) return false;
    // `uvx poetry run pytest`: the instead ("poetry run pytest") behind one more launcher is still the instead
    const named = heads.some((h) => {
      const phrase = p.words.slice(h, program + 1).map((w) => w.text).join(' ');
      return new RegExp(`(?:^|[\\s\`'"(])${escapeRegExp(phrase)}(?:$|[\\s\`'".,;:)])`).test(guard.instead);
    });
    if (!named) return false;
  }
  return matched > 0;
}

/**
 * Every guard that fires for a tool call. A Bash guard tests the command; a file
 * guard (tool Edit or Write) applies to every tool that changes the file: Edit,
 * Write, MultiEdit, NotebookEdit, and a Bash command that writes to it. A file guard whose
 * rule only bans editing does not fire for a file that does not exist yet (`subject.exists`).
 * A file guard with `content` fires only when the text being written matches it too, and the text
 * it replaces did not (an edit of a line that already breaks the rule adds nothing).
 * @param {Memory[]} memories
 * @param {string} toolName
 * @param {{ command?: string, rel?: string | null, writes?: string[], exists?: (rel: string) => boolean, projectDir?: string, cwd?: string, ownNsit?: boolean, text?: string, oldText?: string, ignoreContent?: boolean }} subject
 *   `ownNsit`: the command is nothing but this plugin's own CLI; `projectDir` (and `cwd` for a Bash command) lets a guard read the script files a command runs and follow the disk's letter case; `ignoreContent`: match file guards by path alone (for path-only `nsit context --path`)
 * @returns {Memory[]}
 */
export function firingGuards(memories, toolName, subject) {
  const isFileTool = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(toolName);
  // on a disk that ignores letter case, SRC/A.JS is src/a.js
  const fold = !!subject.projectDir && foldsCase(subject.projectDir);
  /** @type {string[] | null} */
  let bodies = null;
  /** the script files the command runs, read once and only when a Bash guard is tested */
  const scripts = () => (bodies ??= toolName === 'Bash' && subject.projectDir && subject.command ? bashScripts(subject.command, subject.projectDir, subject.cwd).map((x) => x.body) : []);
  return memories.filter((m) => {
    const g = m.guard;
    if (!g || m.status !== 'active') return false;
    if (g.tool === 'Bash') {
      if (toolName !== 'Bash') return false;
      // the plugin's own CLI only quotes a command (`nsit context --command "gem install x"`)
      if (subject.ownNsit && !/nsit/.test(g.pattern)) return false;
      if (bashGuardMatches(g.pattern, subject.command ?? '') && !runsItsInstead(g, subject.command ?? '')) return true;
      return scripts().some((body) => bashGuardMatches(g.pattern, body) && !runsItsInstead(g, body));
    }
    /** @param {string} rel */
    const applies = (rel) => timedTest(g.pattern, rel, fold ? 'i' : '') && (!subject.exists || subject.exists(rel) || !editOnlyBan(m.rule));
    if (isFileTool) return subject.rel != null && applies(subject.rel) && (!g.content || !!subject.ignoreContent || addsMatch(g.content, subject.text ?? '', subject.oldText ?? ''));
    // a shell write shows only its command: the text it writes is somewhere in it
    if (toolName === 'Bash') return (subject.writes ?? []).some(applies) && (!g.content || timedTest(g.content, subject.command ?? ''));
    return false;
  });
}
