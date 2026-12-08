// @ts-check
// A small shell reader, enough for guards, path scopes and the secret write guard
// (docs/CONTRACT.md section 1, "Matching rules"). It is not a full shell parser:
// it splits a command into parts on && || ; | and newlines, reads words with
// quotes removed, notes which characters sit inside quotes or a heredoc body,
// names what a part runs, and lists the files a part writes to.

/**
 * @typedef {object} Word
 * @property {string} text    the word with quotes removed
 * @property {number} start   offset of its first character in the command
 * @property {number} end     offset after its last character
 * @property {boolean} quoted some of it was inside quotes
 * @property {boolean} op     a redirect operator (>, >>, <, <<, >&, <<<)
 */

/**
 * @typedef {object} Part
 * @property {number} start   offset of the part in the command
 * @property {number} end     offset after its last character (heredoc bodies included)
 * @property {Word[]} words
 * @property {boolean} heredoc the part feeds a heredoc
 * @property {number} depth   how many `( ... )` subshells the part sits in
 * @property {string} sep     the operator that ended the part (`|`, `&&`, `;` ...), '' at the end
 * @property {string | null} stdin  what the part reads on stdin when the command spells it out:
 *   heredoc bodies, a here-string, or the text `echo`, `printf` or `cat <<EOF` pipes into it
 * @property {boolean} feedsShell  its output is piped into a program that runs it (a shell, psql, ssh, python ...)
 */

/**
 * @typedef {object} ParsedCommand
 * @property {string} text
 * @property {string} code     the text with `# comments` blanked out (same offsets)
 * @property {Part[]} parts
 * @property {Uint8Array} masked  1 where a character is inside quotes or a heredoc body
 * @property {string[]} subs       contents of $(...) and backticks: commands of their own
 * @property {[number, number][]} subSpans  where each of them sits: from its `$` or opening backtick to after its close
 */

/**
 * Index of the `)` that closes the `$(` at i (or of the closing backtick), or the end.
 * @param {string} text
 * @param {number} i index of `$` (for `$(`) or of the opening backtick
 * @returns {number}
 */
function closeOf(text, i) {
  if (text[i] === '`') {
    let j = i + 1;
    while (j < text.length && text[j] !== '`') j += text[j] === '\\' ? 2 : 1;
    return Math.min(j, text.length);
  }
  let depth = 0;
  /** @type {{ delim: string, strip: boolean }[]} heredocs whose bodies start after the next newline */
  let heredocs = [];
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') { j++; continue; }
    if (c === '<' && text.startsWith('<<', j) && text[j + 2] !== '<') {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|()<>'"]+))/.exec(text.slice(j, j + 300));
      if (m) { heredocs.push({ delim: m[2] ?? m[3] ?? m[4], strip: m[1] === '-' }); j += m[0].length - 1; continue; }
    }
    if (c === '\n' && heredocs.length) { // a heredoc body is literal text: skip it (an apostrophe in it opens no quote)
      let pos = j + 1;
      for (const h of heredocs) {
        while (pos < text.length) {
          let eol = text.indexOf('\n', pos);
          if (eol === -1) eol = text.length;
          const line = text.slice(pos, eol);
          pos = eol + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
        }
      }
      heredocs = [];
      j = pos - 1;
      continue;
    }
    if (c === "'") { const k = text.indexOf("'", j + 1); j = k === -1 ? text.length : k; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return j; }
  }
  return text.length;
}

/** Long commands already read in this process: one hook call reads the same command several times. */
/** @type {Map<string, ParsedCommand>} */
const parsedLong = new Map();

/**
 * Read a command into parts and words. Callers treat the result as read-only.
 * @param {string} command
 * @returns {ParsedCommand}
 */
export function parseCommand(command) {
  const text = command || '';
  if (text.length < 2000) return readCommand(text);
  let parsed = parsedLong.get(text);
  if (!parsed) {
    if (parsedLong.size >= 8) parsedLong.clear();
    parsed = readCommand(text);
    parsedLong.set(text, parsed);
  }
  return parsed;
}

/**
 * @param {string} text
 * @returns {ParsedCommand}
 */
function readCommand(text) {
  const n = text.length;
  const masked = new Uint8Array(n);
  /** @type {string[]} */
  const subs = [];
  /** @type {[number, number][]} */
  const subSpans = [];
  /**
   * Record a substitution starting at i; returns the index of its last character.
   * @param {number} i
   */
  const takeSub = (i) => {
    const close = closeOf(text, i);
    subs.push(text.slice(i + (text[i] === '`' ? 1 : 2), close));
    subSpans.push([i, Math.min(close + 1, n)]);
    return Math.min(close, n - 1);
  };
  /** @type {Part[]} */
  const parts = [];
  let depth = 0;
  /** @returns {Part} */
  const newPart = (/** @type {number} */ at) => ({ start: at, end: at, words: [], heredoc: false, depth, sep: '', stdin: null, feedsShell: false });
  let part = newPart(0);
  let buf = '';
  let wordStart = -1;
  let wordEnd = 0;
  let quoted = false;
  /** @type {[number, number][]} */
  const comments = [];
  /** @type {{ delim: string, strip: boolean, part: Part }[]} */
  let pendingHeredocs = [];
  let expectHeredocDelim = /** @type {null | { strip: boolean }} */ (null);

  const endWord = () => {
    if (wordStart === -1) return;
    if (expectHeredocDelim) {
      pendingHeredocs.push({ delim: buf, strip: expectHeredocDelim.strip, part });
      expectHeredocDelim = null;
      part.heredoc = true;
    }
    part.words.push({ text: buf, start: wordStart, end: wordEnd, quoted, op: false });
    buf = '';
    wordStart = -1;
    quoted = false;
  };
  /**
   * @param {number} at
   * @param {string} sep
   */
  const endPart = (at, sep) => {
    endWord();
    part.end = at;
    part.sep = sep;
    if (part.words.length) parts.push(part);
    part = newPart(at);
  };
  /**
   * @param {string} op
   * @param {number} at
   */
  const pushOp = (op, at) => {
    if (wordStart !== -1 && /^\d+$/.test(buf) && !quoted) { buf = ''; wordStart = -1; } // fd number: 2>
    endWord();
    part.words.push({ text: op, start: at, end: at + op.length, quoted: false, op: true });
  };
  /**
   * Skip heredoc bodies that start after the newline at index i. Returns the index after them.
   * @param {number} i index of the newline
   * @returns {number}
   */
  const skipBodies = (i) => {
    let pos = i + 1;
    for (const h of pendingHeredocs) {
      for (;;) {
        if (pos >= n) break;
        let eol = text.indexOf('\n', pos);
        if (eol === -1) eol = n;
        const line = text.slice(pos, eol);
        const cmp = h.strip ? line.replace(/^\t+/, '') : line;
        if (cmp === h.delim) { pos = eol + 1; break; }
        h.part.stdin = (h.part.stdin ?? '') + line + '\n';
        for (let k = pos; k < eol; k++) masked[k] = 1;
        pos = eol + 1;
      }
    }
    pendingHeredocs = [];
    return Math.min(pos, n);
  };

  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === '\n') { i++; continue; } // line continuation
    if (c === '\\' && i + 1 < n) {
      if (wordStart === -1) wordStart = i;
      buf += text[i + 1];
      i++;
      wordEnd = i + 1;
      continue;
    }
    if (c === '#' && wordStart === -1) { // a comment runs to the end of the line
      let eol = text.indexOf('\n', i);
      if (eol === -1) eol = n;
      comments.push([i, eol]);
      i = eol - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      if (wordStart === -1) wordStart = i;
      quoted = true;
      let j = i + 1;
      while (j < n && text[j] !== c) {
        if (c === '"' && ((text[j] === '$' && text[j + 1] === '(') || text[j] === '`')) {
          // a command substitution runs, even inside double quotes: not masked
          const end = takeSub(j);
          buf += text.slice(j, end + 1);
          j = end + 1;
          continue;
        }
        if (c === '"' && text[j] === '\\' && j + 1 < n) { masked[j] = 1; j++; }
        masked[j] = 1;
        buf += text[j];
        j++;
      }
      i = j;
      wordEnd = Math.min(j + 1, n);
      continue;
    }
    if (c === '\n') {
      endWord();
      if (pendingHeredocs.length) {
        const next = skipBodies(i);
        endPart(next, '\n');
        i = next - 1;
      } else endPart(i + 1, '\n');
      continue;
    }
    if ((c === '$' && text[i + 1] === '(') || c === '`') {
      if (wordStart === -1) wordStart = i;
      const end = takeSub(i);
      buf += text.slice(i, end + 1);
      i = end;
      wordEnd = end + 1;
      continue;
    }
    if (c === '(' || c === ')') {
      endPart(i + 1, c);
      depth = Math.max(0, depth + (c === '(' ? 1 : -1));
      part.depth = depth;
      continue;
    }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === ';') { endPart(i + 1, ';'); continue; }
    if (c === '&' && text[i + 1] === '&') { endPart(i + 2, '&&'); i++; continue; }
    if (c === '|' && text[i + 1] === '|') { endPart(i + 2, '||'); i++; continue; }
    if (c === '|') { endPart(i + 1, '|'); continue; }
    if (c === '&' && text[i + 1] === '>') {
      const op = text[i + 2] === '>' ? '>>' : '>';
      pushOp(op, i); // &> file
      i += op.length;
      continue;
    }
    if (c === '&') { endPart(i + 1, '&'); continue; }
    if (c === '>') {
      if (text[i + 1] === '&') { pushOp('>&', i); i++; continue; }
      const op = text[i + 1] === '>' ? '>>' : text[i + 1] === '|' ? '>|' : '>';
      pushOp(op === '>|' ? '>' : op, i);
      i += op.length - 1;
      continue;
    }
    if (c === '<') {
      if (text.startsWith('<<<', i)) { pushOp('<<<', i); i += 2; continue; }
      if (text.startsWith('<<', i)) {
        const strip = text[i + 2] === '-';
        pushOp('<<', i);
        i += strip ? 2 : 1;
        expectHeredocDelim = { strip };
        continue;
      }
      pushOp('<', i);
      continue;
    }
    if (wordStart === -1) wordStart = i;
    buf += c;
    wordEnd = i + 1;
  }
  endPart(n, '');
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    const here = p.words.findIndex((w) => w.op && w.text === '<<<');
    if (here !== -1 && p.words[here + 1]) p.stdin = (p.stdin ?? '') + p.words[here + 1].text;
    // `echo "cmd" | sh`: what the shell reads is a command of its own
    const next = parts[k + 1];
    if (p.sep !== '|' || !next) continue;
    if (readsCommandsFromStdin(next)) {
      const w = programWords(p);
      const prog = w[0]?.text.replace(/^.*\//, '');
      if (prog === 'echo' || prog === 'printf') next.stdin = w.slice(1).filter((x) => x.quoted || !/^-[neE]+$/.test(x.text)).map((x) => x.text).join(' ');
      else if (prog === 'cat' && p.stdin !== null) next.stdin = p.stdin;
      p.feedsShell = true;
    } else if (runs(next).some((name) => STDIN_RUNNERS.has(name) || PYTHON.test(name))) p.feedsShell = true;
  }
  let code = text;
  if (comments.length) {
    code = '';
    let pos = 0;
    for (const [from, to] of comments) { code += text.slice(pos, from) + ' '.repeat(to - from); pos = to; }
    code += text.slice(pos);
  }
  return { text, code, parts, masked, subs, subSpans };
}

const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'exec']);
/** Wrapper options that take a value (the value goes with the wrapper). */
const WRAPPER_VALUED = /** @type {Record<string, RegExp>} */ ({
  sudo: /^-[ugUCDhprT]$/,
  env: /^-[uSC]$/,
  nice: /^-n$/,
  exec: /^-a$/,
});
/**
 * Runner prefixes: the program is the word after them and their options (docs/CONTRACT.md
 * section 1). `between` are options before the second word that take a value, `valued`
 * the ones after the runner. `python -m` (any python, with options before -m) is read apart.
 * @type {{ words: string[], between?: RegExp, valued?: RegExp }[]}
 */
const RUNNERS = [
  { words: ['npx'], valued: /^(?:-p|--package|-w|--workspace|--prefix)$/ },
  { words: ['bunx'], valued: /^(?:-p|--package)$/ },
  { words: ['uvx'], valued: /^(?:--from|--with|--python|-p)$/ },
  { words: ['uv', 'run'], between: /^(?:--directory|--project)$/, valued: /^(?:--with|--with-requirements|--python|-p|--project|--directory|--env-file|--group|--extra|--package)$/ },
  { words: ['poetry', 'run'] },
  { words: ['pipenv', 'run'] },
  { words: ['pdm', 'run'] },
  { words: ['bundle', 'exec'] },
  { words: ['pnpm', 'exec'], between: /^(?:--filter|-F|-C|--dir)$/ },
  { words: ['pnpm', 'dlx'], between: /^(?:--filter|-F|-C|--dir)$/, valued: /^--package$/ },
];
/** Shell keywords and group markers after which a part's command starts. */
const KEYWORDS = new Set(['{', '}', '!', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', 'fi', 'done']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
/** Programs whose first plain argument is a script they run. */
const INTERPRETERS = new Set([...SHELLS, 'source', '.', 'node', 'deno', 'bun', 'tsx', 'ts-node', 'ruby', 'perl', 'php']);
const PYTHON = /^python[\d.]*$/;
/** Programs that run what they are sent on stdin (besides the shells). */
const STDIN_RUNNERS = new Set([...SHELLS, 'psql', 'mysql', 'mariadb', 'sqlite3', 'ssh', 'node', 'ruby', 'perl', 'php', 'redis-cli', 'mongosh', 'kubectl']);

/**
 * A path's last segment.
 * @param {string} p
 * @returns {string}
 */
const base = (p) => p.replace(/^.*\//, '');

/**
 * Index after a runner prefix that starts at word i (with its options), or -1.
 * @param {Word[]} words
 * @param {number} i
 * @returns {number}
 */
function afterRunner(words, i) {
  /** @param {number} k */
  const at = (k) => (words[k] && !words[k].op ? words[k].text : undefined);
  /**
   * @param {number} k
   * @param {RegExp} [valued]
   */
  const skipOptions = (k, valued) => {
    for (let t = at(k); t !== undefined && t.startsWith('-') && t !== '--'; t = at(k)) k += valued?.test(t) ? 2 : 1;
    return at(k) === '--' ? k + 1 : k;
  };
  const first = at(i);
  if (first === undefined) return -1;
  if (PYTHON.test(base(first))) {
    for (let k = i + 1, t = at(k); t !== undefined && t.startsWith('-'); t = at(k)) {
      if (/^-[a-zA-Z]*m$/.test(t)) return k + 1;
      k += /^-[XW]$/.test(t) ? 2 : 1;
    }
    return -1;
  }
  for (const r of RUNNERS) {
    if (first !== r.words[0]) continue;
    let k = i + 1;
    if (r.words[1]) {
      k = skipOptions(k, r.between);
      if (at(k) !== r.words[1]) continue;
      k++;
    }
    return skipOptions(k, r.valued);
  }
  return -1;
}

/**
 * Where a part's command starts: `heads` are the wrappers (sudo, env, time, nice, nohup,
 * command, exec, timeout N) and runner prefixes (npx, uv run, python -m ...) in front,
 * after leading VAR=value assignments and keywords; `program` is the word they run,
 * -1 when there is none (`command -v x` only asks about x).
 * @param {Word[]} words
 * @returns {{ heads: number[], program: number }}
 */
export function commandHeads(words) {
  /** @type {number[]} */
  const heads = [];
  let i = 0;
  for (;;) {
    const w = words[i];
    if (!w || w.op) return { heads, program: -1 };
    if (!w.quoted && KEYWORDS.has(w.text)) { i++; continue; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) { i++; continue; }
    if (w.text === 'timeout') {
      heads.push(i);
      i++;
      while (words[i] && words[i].text.startsWith('-')) i += /^-[sk]$/.test(words[i].text) ? 2 : 1;
      if (words[i] && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i].text)) i++;
      continue;
    }
    const after = afterRunner(words, i);
    if (after !== -1) { heads.push(i); i = after; continue; }
    if (WRAPPERS.has(w.text)) {
      const name = w.text;
      heads.push(i);
      i++;
      let asks = false;
      while (words[i] && words[i].text.startsWith('-') && words[i].text !== '--') {
        if (name === 'command' && /^-[vV]+$/.test(words[i].text)) asks = true;
        i += WRAPPER_VALUED[name]?.test(words[i].text) ? 2 : 1;
      }
      if (words[i] && words[i].text === '--') i++;
      if (asks) return { heads, program: -1 };
      continue;
    }
    return { heads, program: i };
  }
}

/**
 * Words of a part from the program on, without redirect operators and their targets.
 * @param {Part} part
 * @returns {Word[]}
 */
export function programWords(part) {
  const i = commandHeads(part.words).program;
  if (i === -1) return [];
  /** @type {Word[]} */
  const out = [];
  const ws = part.words;
  for (let k = i; k < ws.length; k++) {
    if (ws[k].op) { k++; continue; }
    out.push(ws[k]);
  }
  return out;
}

/**
 * Every name a part runs: the wrappers and runners in front, the program (folders
 * and an `@version` dropped), and the script an interpreter is given (`bash scripts/deploy.sh`).
 * @param {Part} part
 * @returns {string[]}
 */
export function runs(part) {
  const names = commandHeads(part.words).heads.map((h) => base(part.words[h].text));
  const w = programWords(part);
  if (!w.length) return names;
  if (!names.length && w.length === 2 && /^(?:--version|-v|-V|--help|-h)$/.test(w[1].text)) return [];
  const prog = base(w[0].text).replace(/(?<=.)@.*$/, '');
  names.push(prog);
  if (INTERPRETERS.has(prog) || PYTHON.test(prog)) {
    for (let k = (prog === 'bun' || prog === 'deno') && w[1]?.text === 'run' ? 2 : 1; k < w.length; k++) {
      const t = w[k].text;
      if (/^-[a-zA-Z]*[ce]$|^--eval$/.test(t)) break; // inline code, not a script
      if (t.startsWith('-')) continue;
      names.push(base(t));
      break;
    }
  }
  return names;
}

/**
 * Is the part only `cd <dir>`?
 * @param {Part} part
 * @returns {boolean}
 */
export function isCdOnly(part) {
  const w = programWords(part);
  return w.length > 0 && w[0].text === 'cd' && w.length <= 2;
}

/**
 * git's subcommand after its global options (-C dir, -c name=value, --git-dir=..., ...).
 * @param {string[]} args the words after `git`
 * @returns {{ word: string, at: number } | null}
 */
function gitSubcommand(args) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (/^-[Cc]$|^--(?:git-dir|work-tree|namespace|exec-path|config-env|super-prefix)$/.test(a)) { k++; continue; }
    if (a.startsWith('-')) continue;
    return { word: a, at: k };
  }
  return null;
}

/**
 * Program name of a part, with the subcommand for git ("git commit").
 * @param {Part} part
 * @returns {string}
 */
function programName(part) {
  const w = programWords(part);
  if (!w.length) return '';
  const prog = base(w[0].text);
  if (prog === 'git') {
    const sub = gitSubcommand(w.slice(1).map((x) => x.text));
    return sub ? `git ${sub.word}` : 'git';
  }
  return prog;
}

/** Programs whose every argument is text, quoted or not. */
const PLAIN_TEXT = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag']);
const TEXT_ONLY = new Set([...PLAIN_TEXT, 'git commit', 'git log', 'git tag', 'git notes', 'git stash', 'gh']);

/**
 * Does this part's program only carry text (so a quoted match is a mention)?
 * Not when its output is piped into a shell: then the text runs.
 * @param {Part} part
 * @returns {boolean}
 */
function carriesTextOnly(part) {
  if (part.feedsShell) return false;
  const name = programName(part);
  if (TEXT_ONLY.has(name)) return true;
  if ((name === 'cat' || name === 'tee') && part.stdin !== null) return true; // a heredoc or a here-string
  return false;
}

/**
 * 1 for every character that is only text: inside quotes or a heredoc body of a part
 * whose program only carries text, and the arguments of echo, printf and the grep
 * family, quoted or not (never a redirect or its target). A `$(...)` or backtick
 * substitution in such a part is masked too: what it prints is only text, and what
 * it runs is tested as a command of its own (ParsedCommand.subs).
 * @param {ParsedCommand} parsed
 * @returns {Uint8Array}
 */
export function mentionMask(parsed) {
  const out = new Uint8Array(parsed.text.length);
  let sub = 0; // parts and substitutions are both in text order
  for (const p of parsed.parts) {
    if (!carriesTextOnly(p)) {
      // a part that only sets variables runs nothing: its quoted value is text, and a use of the
      // variable is read where it is used, with the value filled in
      if (assignments(p)) for (let k = p.start; k < p.end; k++) out[k] = parsed.masked[k];
      continue;
    }
    for (let k = p.start; k < p.end; k++) out[k] = parsed.masked[k];
    while (sub < parsed.subSpans.length && parsed.subSpans[sub][0] < p.start) sub++;
    for (; sub < parsed.subSpans.length && parsed.subSpans[sub][0] < p.end; sub++) out.fill(1, parsed.subSpans[sub][0], parsed.subSpans[sub][1]);
    if (!PLAIN_TEXT.has(programName(p))) continue;
    /** @type {Word | null} */
    let prev = null;
    for (let k = commandHeads(p.words).program + 1; k < p.words.length; k++) {
      const w = p.words[k];
      if (w.op) { k++; prev = null; continue; }
      for (let c = prev ? prev.end : w.start; c < w.end; c++) out[c] = 1;
      prev = w;
    }
  }
  return out;
}

/**
 * Does the part run a shell that reads its commands from stdin (`sh`, `bash -s`), with
 * no script and no -c?
 * @param {Part} part
 * @returns {boolean}
 */
function readsCommandsFromStdin(part) {
  const w = programWords(part);
  return w.length > 0 && SHELLS.has(base(w[0].text)) && w.slice(1).every((x) => x.text.startsWith('-') && !/^-[a-z]*c[a-z]*$/.test(x.text));
}

/**
 * Commands a part runs from its arguments or its stdin: bash -c, sh -c, a shell fed by a
 * heredoc, a here-string or a pipe from echo, eval, xargs, find -exec, and (unless
 * `localOnly`) the ones that run somewhere else: ssh, psql -c, mysql -e, docker exec.
 * @param {Part} part
 * @param {boolean} [localOnly]
 * @returns {string[]}
 */
export function innerCommands(part, localOnly = false) {
  const w = programWords(part);
  if (!w.length) return [];
  const prog = base(w[0].text);
  const args = w.slice(1);
  if (SHELLS.has(prog)) {
    const c = args.findIndex((x) => /^-[a-z]*c[a-z]*$/.test(x.text));
    if (c !== -1) return args[c + 1] ? [args[c + 1].text] : [];
    return part.stdin !== null && readsCommandsFromStdin(part) ? [part.stdin] : [];
  }
  if (prog === 'eval') return [args.map((x) => x.text).join(' ')];
  if (prog === 'find') {
    /** @type {string[]} */
    const out = [];
    for (let k = 0; k < args.length; k++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[k].text)) continue;
      let e = k + 1;
      while (e < args.length && args[e].text !== ';' && args[e].text !== '+') e++;
      out.push(args.slice(k + 1, e).map((x) => x.text).join(' '));
      k = e;
    }
    return out;
  }
  /**
   * The words after the leading flags (skipping the values of flags that take one)
   * and `skip` positional words (the ssh host, the docker container).
   * @param {Word[]} list
   * @param {RegExp} valued flags that take a value
   * @param {number} skip
   * @returns {string[]}
   */
  const after = (list, valued, skip) => {
    let k = 0;
    let left = skip;
    while (k < list.length) {
      const t = list[k].text;
      if (t.startsWith('-')) { k += valued.test(t) ? 2 : 1; continue; }
      if (left > 0) { left--; k++; continue; }
      break;
    }
    const rest = list.slice(k).map((x) => x.text);
    return rest.length ? [rest.join(' ')] : [];
  };
  if (prog === 'xargs') return after(args, /^-[IndPEsLa]$/, 0);
  if (localOnly) return [];
  if (prog === 'psql') {
    const c = args.findIndex((x) => x.text === '-c' || x.text === '--command');
    return c !== -1 && args[c + 1] ? [args[c + 1].text] : [];
  }
  if (prog === 'mysql') {
    const c = args.findIndex((x) => x.text === '-e' || x.text === '--execute');
    return c !== -1 && args[c + 1] ? [args[c + 1].text] : [];
  }
  if (prog === 'ssh') return after(args, /^-[iplobcDEFIJLmOQRSWw]$/, 1);
  if (prog === 'docker' && args[0]?.text === 'exec') return after(args.slice(1), /^-(?:e|u|w|-env|-user|-workdir)$/, 1);
  return [];
}

/**
 * The quoted strings inside code a part runs inline (`python -c`, `node -e`, `ruby -e`,
 * `perl -e`, `php -r`, or code fed on stdin by a heredoc: `python3 - <<'EOF'`), and the
 * arguments given to that code: the file names such code can open.
 * @param {Part} part
 * @returns {string[]}
 */
export function inlineCodeStrings(part) {
  const w = programWords(part);
  if (!w.length) return [];
  const prog = base(w[0].text);
  if (!PYTHON.test(prog) && !['node', 'deno', 'bun', 'ruby', 'perl', 'php'].includes(prog)) return [];
  const flag = w.findIndex((x, k) => k > 0 && /^-[a-zA-Z]*[cepr]$|^--eval$|^--print$/.test(x.text));
  let code = '';
  /** @type {Word[]} */
  let args = [];
  if (flag !== -1 && w[flag + 1]) {
    code = w[flag + 1].text;
    args = w.slice(flag + 2);
  } else if (flag === -1 && part.stdin !== null) {
    // `python3 - <<'EOF'`, `node <<EOF`: no script file, so the code is what comes on stdin
    const first = w.findIndex((x, k) => k > 0 && (x.text === '-' || !x.text.startsWith('-')));
    if (first === -1 || w[first].text === '-') { code = part.stdin; args = first === -1 ? [] : w.slice(first + 1); }
  }
  // the arguments handed to that code (`python3 - "$f"`) are files it can open too
  return [...[...code.matchAll(/['"`]([^'"`\s]{1,300})['"`]/g)].map((m) => m[1]), ...args.filter((x) => !x.text.startsWith('-')).map((x) => x.text)];
}

/**
 * The names a part assigns when it is only assignments (`f=a.md`, `export DIR=config`), else null.
 * @param {Part} part
 * @returns {[string, string][] | null}
 */
export function assignments(part) {
  let ws = part.words;
  if (ws.some((w) => w.op)) return null;
  if (ws[0] && /^(?:export|local|declare|readonly|typeset)$/.test(ws[0].text)) ws = ws.slice(1).filter((w) => !w.text.startsWith('-'));
  if (!ws.length) return null;
  /** @type {[string, string][]} */
  const out = [];
  for (const w of ws) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(w.text);
    if (!m) return null;
    out.push([m[1], m[2]]);
  }
  return out;
}

/**
 * File arguments of `sed -i` / `perl -i`: never the script, which is the value of
 * -e/-f (sed) or -e (perl), or else the first non-option argument.
 * @param {string[]} args
 * @param {RegExp} scriptFlag an option whose value is a script
 * @returns {string[]}
 */
function inPlaceFiles(args, scriptFlag) {
  /** @type {string[]} */
  const files = [];
  let sawScriptFlag = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (scriptFlag.test(a)) { sawScriptFlag = true; k++; continue; }
    if (a === '-i' && args[k + 1] === '') { k++; continue; } // BSD sed -i ''
    if (a.startsWith('-')) continue;
    files.push(a);
  }
  return sawScriptFlag ? files : files.slice(1);
}

/**
 * @typedef {object} WriteTarget
 * @property {string} path        as written in the command
 * @property {boolean} [tree]     a file, a glob, or a folder with everything below it (rm, what mv moves away, git checkout and restore)
 * @property {string[]} [from]    when `path` is a folder, these land inside it under their own names (cp, mv, install, ln)
 * @property {boolean} [ifExists] counts only when it exists (a bare `git checkout` argument may be a branch)
 */

/**
 * What a part writes to: redirect targets, tee, sed -i, perl -i, mv, cp, install, ln,
 * rm, truncate, dd of=, curl -o, wget -O, sort -o, git checkout, restore, rm and mv.
 * @param {Part} part
 * @returns {WriteTarget[]}
 */
export function writeTargets(part) {
  /** @type {WriteTarget[]} */
  const out = [];
  /** @param {string[]} paths */
  const files = (paths) => out.push(...paths.map((p) => ({ path: p })));
  /** @param {string[]} paths */
  const trees = (paths) => out.push(...paths.map((p) => ({ path: p, tree: true })));
  const ws = part.words;
  for (let k = 0; k < ws.length; k++) {
    const next = ws[k + 1];
    if (!ws[k].op || !next || next.op) continue;
    if (ws[k].text === '>' || ws[k].text === '>>') files([next.text]);
    else if (ws[k].text === '>&' && !/^(?:\d+|-)$/.test(next.text)) files([next.text]); // >& file
  }
  const w = programWords(part);
  if (!w.length) return out;
  let prog = base(w[0].text);
  let args = w.slice(1).map((x) => x.text);
  if (prog === 'git') {
    const sub = gitSubcommand(args);
    if (!sub) return out;
    prog = `git ${sub.word}`;
    args = args.slice(sub.at + 1);
  }
  const plain = args.filter((a) => !a.startsWith('-'));
  /**
   * The value of an option given as `-o value` or `--long=value`.
   * @param {RegExp} flag
   */
  const optionValue = (flag) => {
    for (let k = 0; k < args.length; k++) {
      const eq = args[k].indexOf('=');
      if (flag.test(args[k]) && args[k + 1] !== undefined) return [args[k + 1]];
      if (eq > 0 && flag.test(args[k].slice(0, eq))) return [args[k].slice(eq + 1)];
    }
    return [];
  };
  if (prog === 'tee') files(plain);
  else if (prog === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) files(inPlaceFiles(args, /^-[a-zA-Z]*[ef]$|^--(?:expression|file)$/));
  else if (prog === 'perl' && args.some((a) => /^-[a-zA-Z]*i/.test(a))) files(inPlaceFiles(args, /^-[a-zA-Z]*e$|^-[a-zA-Z]*E$/));
  else if (['mv', 'cp', 'install', 'ln', 'git mv'].includes(prog) && plain.length >= 2) {
    const t = args.findIndex((a) => a === '-t' || a === '--target-directory');
    const dest = t !== -1 && args[t + 1] ? args[t + 1] : plain[plain.length - 1];
    const sources = plain.filter((a, k) => (t !== -1 ? a !== dest : k < plain.length - 1));
    out.push({ path: dest, from: sources });
    if (prog === 'mv' || prog === 'git mv') trees(sources);
  } else if (['rm', 'unlink', 'shred', 'git rm', 'git restore'].includes(prog)) {
    for (let k = 0; k < args.length; k++) {
      if (prog === 'git restore' && (args[k] === '-s' || args[k] === '--source')) { k++; continue; }
      if (!args[k].startsWith('-')) trees([args[k]]);
    }
  } else if (prog === 'truncate') {
    for (let k = 0; k < args.length; k++) {
      if (args[k] === '-s' || args[k] === '-r') { k++; continue; }
      if (!args[k].startsWith('-')) files([args[k]]);
    }
  } else if (prog === 'dd') files(args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3)));
  else if (prog === 'curl') files(optionValue(/^(?:-o|--output)$/));
  else if (prog === 'wget') files(optionValue(/^(?:-O|--output-document)$/));
  else if (prog === 'sort') files(optionValue(/^(?:-o|--output)$/));
  else if (prog === 'git checkout') {
    const dd = args.indexOf('--');
    if (dd !== -1) trees(args.slice(dd + 1));
    else {
      for (let k = 0; k < args.length; k++) {
        if (/^(?:-b|-B|--orphan)$/.test(args[k])) { k++; continue; } // the next word names a new branch
        if (!args[k].startsWith('-')) out.push({ path: args[k], tree: true, ifExists: true });
      }
    }
  }
  return out;
}
