// @ts-check
// A small shell reader, enough for guards, path scopes and the secret write guard
// (docs/CONTRACT.md section 1, "Matching rules"). It is not a full shell parser:
// it splits a command into parts on && || ; | and newlines, reads words with
// quotes removed, notes which characters sit inside quotes or a heredoc body,
// and lists the files a part writes to.

/**
 * @typedef {object} Word
 * @property {string} text    the word with quotes removed
 * @property {number} start   offset of its first character in the command
 * @property {boolean} quoted some of it was inside quotes
 * @property {boolean} op     a redirect operator (>, >>, <, <<, >&, <<<)
 */

/**
 * @typedef {object} Part
 * @property {number} start   offset of the part in the command
 * @property {number} end     offset after its last character (heredoc bodies included)
 * @property {Word[]} words
 * @property {boolean} heredoc the part feeds a heredoc
 */

/**
 * @typedef {object} ParsedCommand
 * @property {string} text
 * @property {Part[]} parts
 * @property {Uint8Array} masked  1 where a character is inside quotes or a heredoc body
 */

/**
 * Read a command into parts and words.
 * @param {string} command
 * @returns {ParsedCommand}
 */
export function parseCommand(command) {
  const text = command || '';
  const n = text.length;
  const masked = new Uint8Array(n);
  /** @type {Part[]} */
  const parts = [];
  /** @type {Part} */
  let part = { start: 0, end: 0, words: [], heredoc: false };
  let buf = '';
  let wordStart = -1;
  let quoted = false;
  /** @type {{ delim: string, strip: boolean }[]} */
  let pendingHeredocs = [];
  let expectHeredocDelim = /** @type {null | { strip: boolean }} */ (null);

  const endWord = () => {
    if (wordStart === -1) return;
    if (expectHeredocDelim) {
      pendingHeredocs.push({ delim: buf, strip: expectHeredocDelim.strip });
      expectHeredocDelim = null;
      part.heredoc = true;
    }
    part.words.push({ text: buf, start: wordStart, quoted, op: false });
    buf = '';
    wordStart = -1;
    quoted = false;
  };
  /** @param {number} at */
  const endPart = (at) => {
    endWord();
    part.end = at;
    if (part.words.length) parts.push(part);
    part = { start: at, end: at, words: [], heredoc: false };
  };
  /**
   * @param {string} op
   * @param {number} at
   */
  const pushOp = (op, at) => {
    if (wordStart !== -1 && /^\d+$/.test(buf) && !quoted) { buf = ''; wordStart = -1; } // fd number: 2>
    endWord();
    part.words.push({ text: op, start: at, quoted: false, op: true });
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
      continue;
    }
    if (c === "'" || c === '"') {
      if (wordStart === -1) wordStart = i;
      quoted = true;
      let j = i + 1;
      while (j < n && text[j] !== c) {
        if (c === '"' && text[j] === '\\' && j + 1 < n) { masked[j] = 1; j++; }
        masked[j] = 1;
        buf += text[j];
        j++;
      }
      i = j;
      continue;
    }
    if (c === '\n') {
      endWord();
      if (pendingHeredocs.length) {
        const next = skipBodies(i);
        endPart(next);
        i = next - 1;
      } else endPart(i + 1);
      continue;
    }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === ';') { endPart(i + 1); continue; }
    if (c === '&' && text[i + 1] === '&') { endPart(i + 2); i++; continue; }
    if (c === '|' && text[i + 1] === '|') { endPart(i + 2); i++; continue; }
    if (c === '|') { endPart(i + 1); continue; }
    if (c === '&' && text[i + 1] === '>') {
      const op = text[i + 2] === '>' ? '>>' : '>';
      pushOp(op, i);
      i += op.length;
      continue;
    }
    if (c === '&') { endPart(i + 1); continue; }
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
  }
  endPart(n);
  return { text, parts, masked };
}

const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'exec', 'npx']);

/**
 * Index of the first word of a part that is the program, after leading
 * VAR=value assignments and wrappers (sudo, env, time, nice, nohup, command,
 * exec, timeout N). Returns -1 when the part has no program.
 * @param {Word[]} words
 * @param {boolean} [withNpx] also drop npx (the similar-commands rule does, guards do not)
 * @returns {number}
 */
export function programIndex(words, withNpx = false) {
  let i = 0;
  for (;;) {
    const w = words[i];
    if (!w) return -1;
    if (w.op) return -1;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.text)) { i++; continue; }
    if (w.text === 'timeout') {
      i++;
      while (words[i] && words[i].text.startsWith('-')) i += /^-[sk]$/.test(words[i].text) ? 2 : 1;
      if (words[i] && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i].text)) i++;
      continue;
    }
    if (WRAPPERS.has(w.text) && (withNpx || w.text !== 'npx')) {
      const name = w.text;
      i++;
      while (words[i] && words[i].text.startsWith('-')) {
        i += name === 'nice' && words[i].text === '-n' ? 2 : 1;
      }
      continue;
    }
    return i;
  }
}

/**
 * Words of a part from the program on, without redirect operators and their targets.
 * @param {Part} part
 * @returns {Word[]}
 */
export function programWords(part) {
  const i = programIndex(part.words);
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
 * Is the part only `cd <dir>`?
 * @param {Part} part
 * @returns {boolean}
 */
export function isCdOnly(part) {
  const w = programWords(part);
  return w.length > 0 && w[0].text === 'cd' && w.length <= 2;
}

/**
 * Program name of a part, with the subcommand for git ("git commit").
 * @param {Part} part
 * @returns {string}
 */
function programName(part) {
  const w = programWords(part);
  if (!w.length) return '';
  const prog = w[0].text.replace(/^.*\//, '');
  if (prog === 'git') {
    const sub = w.slice(1).find((x) => !x.text.startsWith('-'));
    return sub ? `git ${sub.text}` : 'git';
  }
  return prog;
}

const TEXT_ONLY = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'git commit', 'git log', 'git tag', 'git notes', 'git stash', 'gh']);

/**
 * Does this part's program only carry text (so a quoted match is a mention)?
 * @param {Part} part
 * @returns {boolean}
 */
export function carriesTextOnly(part) {
  const name = programName(part);
  if (TEXT_ONLY.has(name)) return true;
  if ((name === 'cat' || name === 'tee') && part.heredoc) return true;
  return false;
}

/**
 * Quoted arguments that a part runs as a command: bash -c, sh -c, ssh, eval,
 * xargs, psql -c, mysql -e, docker exec.
 * @param {Part} part
 * @returns {string[]}
 */
export function innerCommands(part) {
  const w = programWords(part);
  if (!w.length) return [];
  const prog = w[0].text.replace(/^.*\//, '');
  const args = w.slice(1);
  if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(prog)) {
    const c = args.findIndex((x) => /^-[a-z]*c[a-z]*$/.test(x.text));
    return c !== -1 && args[c + 1] ? [args[c + 1].text] : [];
  }
  if (prog === 'psql') {
    const c = args.findIndex((x) => x.text === '-c' || x.text === '--command');
    return c !== -1 && args[c + 1] ? [args[c + 1].text] : [];
  }
  if (prog === 'mysql') {
    const c = args.findIndex((x) => x.text === '-e' || x.text === '--execute');
    return c !== -1 && args[c + 1] ? [args[c + 1].text] : [];
  }
  if (prog === 'eval') return [args.map((x) => x.text).join(' ')];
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
  if (prog === 'ssh') return after(args, /^-[iplobcDEFIJLmOQRSWw]$/, 1);
  if (prog === 'xargs') return after(args, /^-[IndPEsLa]$/, 0);
  if (prog === 'docker' && args[0]?.text === 'exec') return after(args.slice(1), /^-(?:e|u|w|-env|-user|-workdir)$/, 1);
  return [];
}

/**
 * The files a part writes to: redirect targets, tee, sed -i, perl -i, the
 * destination of mv or cp, rm, truncate, git checkout -- and git restore.
 * @param {Part} part
 * @returns {string[]}
 */
export function writeTargets(part) {
  /** @type {string[]} */
  const out = [];
  const ws = part.words;
  for (let k = 0; k < ws.length; k++) {
    if (ws[k].op && (ws[k].text === '>' || ws[k].text === '>>') && ws[k + 1] && !ws[k + 1].op) out.push(ws[k + 1].text);
  }
  const w = programWords(part);
  if (!w.length) return out;
  const prog = w[0].text.replace(/^.*\//, '');
  const args = w.slice(1).map((x) => x.text);
  const plain = args.filter((a) => !a.startsWith('-'));
  if (prog === 'tee') out.push(...plain);
  else if (prog === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) out.push(...plain);
  else if (prog === 'perl' && args.some((a) => /^-[a-zA-Z]*i/.test(a))) out.push(...plain);
  else if ((prog === 'mv' || prog === 'cp') && plain.length >= 2) {
    const t = args.findIndex((a) => a === '-t' || a === '--target-directory');
    out.push(t !== -1 && args[t + 1] ? args[t + 1] : plain[plain.length - 1]);
  } else if (prog === 'rm' || prog === 'unlink' || prog === 'shred') out.push(...plain);
  else if (prog === 'truncate') {
    for (let k = 0; k < args.length; k++) {
      if (args[k] === '-s' || args[k] === '-r') { k++; continue; }
      if (!args[k].startsWith('-')) out.push(args[k]);
    }
  } else if (prog === 'git' && args[0] === 'checkout') {
    const dd = args.indexOf('--');
    if (dd !== -1) out.push(...args.slice(dd + 1));
  } else if (prog === 'git' && args[0] === 'restore') {
    for (let k = 1; k < args.length; k++) {
      if (args[k] === '-s' || args[k] === '--source') { k++; continue; }
      if (!args[k].startsWith('-')) out.push(args[k]);
    }
  }
  return out;
}

/**
 * Path-like words of a command: a word with `/`, or one naming an existing file
 * (checked by the caller). Quotes are already stripped; a leading `name=` is dropped.
 * @param {ParsedCommand} parsed
 * @returns {string[]}
 */
export function pathWords(parsed) {
  /** @type {string[]} */
  const out = [];
  for (const p of parsed.parts) {
    for (const w of p.words) {
      if (w.op) continue;
      const t = w.text.replace(/^-*[A-Za-z_][\w.-]*=/, '');
      if (t && !/\s/.test(t)) out.push(t);
    }
  }
  return out;
}
