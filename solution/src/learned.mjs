// @ts-check
// What failures teach across sessions (docs/CONTRACT.md section 3, PostToolUse and
// PostToolUseFailure). Two local files, both in the local tier's folder (the main
// checkout for a linked worktree, excluded from git):
//
// - `lessons.jsonl`: lesson candidates the hook writes itself when a failed command is
//   followed by a changed one that works. One line per pair of command shapes.
// - `failures.jsonl`: one signature per real failure (tool, shape, error hash), appended.
//
// Neither holds free text from a command, a tool name or an error. A command SHAPE is built
// in two modes from one reader. The strict shape, the only form ever written (here, in the
// history and in notices), keeps only words from a built-in vocabulary (vocab.mjs) or names
// found in the repository at write time: the program, subcommand words, a package script,
// make target, script file or well-known binary, and flag names. The loose shape, for the
// read side only, accepts a name when a stored shape already holds it, so a hook can compare
// the current command without reading a file. An ERROR is kept only as the first 12 hex
// characters of the SHA-256 of its normalised first line. A finished shape still goes
// through the secret detection before it is written. Nothing here calls a model or the
// network, and every reader skips lines it does not know (older formats included).

import fs from 'node:fs';
import path from 'node:path';
import { tierPath, ensureLocalExcluded, writeAtomic } from './store.mjs';
import { redact, findSecrets } from './secrets.mjs';
import { parseCommand, commandHeads } from './shell.mjs';
import { stripHeredocs } from './text.mjs';
import { readHistory } from './history.mjs';
import { proposalId } from './proposals.mjs';
import { SUBCOMMANDS, KNOWN_BINS, KNOWN_PROGRAMS, MULTI_PURPOSE, INTERPRETERS, FLAG_NAMES, OPTION_VALUES, BUILTIN_AGENTS, MCP_SERVERS, MCP_WORDS } from './vocab.mjs';

export const LESSONS_FILE = 'lessons.jsonl';
export const FAILURES_FILE = 'failures.jsonl';
/** A candidate or a failure not seen for this long no longer counts and is dropped on the next write. */
export const LEARNED_MAX_DAYS = 30;
/** Lesson candidates kept, newest first. */
const MAX_LESSONS = 100;
/** Above this size failures.jsonl keeps only its newest half. */
export const FAILURES_MAX_BYTES = 64 * 1024;
/** Sessions remembered per candidate. */
const MAX_SESSIONS = 10;
/** Format of the lines written now; a line without it (an older format, with looser shapes) is ignored and dropped. */
const FORMAT = 3;
const SHAPE_MAX = 80;
/** A longer command gives no shape: a cut could leave half a word that looks like a name. */
const COMMAND_MAX = 2000;
const KEY_MAX = 60;
/** Fewest plain words an error line needs to count as a signature. */
const KEY_MIN_WORDS = 3;
/** An error as stored: the first 12 hex characters of a SHA-256. */
const ERROR_HASH = /^[0-9a-f]{12}$/;
/** Earlier sessions a failure needs before it is called a repeat (still failing in each). */
export const REPEAT_SESSIONS = 2;
/** Longest proposal text: it must fit a history detail (160) with its `seen in NN sessions: "` prefix and closing quote. */
const PROPOSAL_TEXT_MAX = 134;

/**
 * @typedef {object} LessonCandidate
 * @property {string} t         ISO time it was last seen
 * @property {string} failed    shape of the command that failed
 * @property {string} worked    shape of the changed command that worked
 * @property {string} error     error hash of the failure, '' when the error had none
 * @property {string[]} sessions short session ids it was seen in, oldest first
 */

/**
 * @typedef {object} FailureSignature
 * @property {string} t
 * @property {string} session  short session id
 * @property {string} tool
 * @property {string} shape
 * @property {string} error    error hash
 */

/** Words commandHeads reports in front of the program that are wrappers, not runners. */
const WRAPPER_HEADS = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'exec', 'timeout']);
/** Parts that move around or print: never the work, so never part of a shape. */
const NOT_THE_WORK = new Set(['cd', 'pushd', 'popd', 'echo', 'printf', 'pwd', 'sleep', 'export', 'source', '.', 'true', 'false', ':', 'set', 'unset', 'clear', 'date']);
/** Programs behind a pipe that only shape the output. */
const OUTPUT_FILTERS = new Set(['head', 'tail', 'cut', 'wc', 'sort', 'uniq', 'tee', 'less', 'more', 'column', 'nl', 'tr', 'fold', 'grep', 'rg', 'jq']);
const PROGRAM = /^[A-Za-z][A-Za-z0-9._+-]{0,30}$/;
/** A package script, make target, just recipe or task name, before it is looked up in the repository. */
const NAME = /^[A-Za-z][A-Za-z0-9:._-]{0,30}$/;
/** The file an interpreter runs, by its last path segment. */
const SCRIPT_BASENAME = /^[A-Za-z][A-Za-z0-9._-]{0,40}\.(?:js|mjs|cjs|ts|mts|tsx|py|sh|bash|zsh|rb|pl|php)$/;
const SHORT_FLAG = /^-[A-Za-z]{1,3}$/;
/** A long flag: lower case and hyphens, or camelCase (`--noEmit`); kept only when the vocabulary has it. */
const LONG_FLAG = /^--[a-z][A-Za-z-]{1,24}$/;
/** A single-dash long flag, Go style (`-race`, `-count`). */
const GO_FLAG = /^-[a-z][a-z-]{1,24}$/;
const MAX_FLAGS = 6;
const PYTHON = /^python[0-9.]*$/;
const MCP_NAME = /^mcp__([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*)__([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*)$/;
const AGENT_TYPE = /^[a-z][a-z0-9:-]{1,40}$/;

/**
 * What the next positional word after `<program> <word>` is: a package script, a binary
 * (shaped as its own program, one level), a script file, or a second subcommand.
 * @type {Record<string, Record<string, 'script' | 'bin' | 'file' | 'sub2'>>}
 */
const RUNNER_FORMS = {
  npm: { run: 'script', 'run-script': 'script', exec: 'bin' },
  pnpm: { run: 'script', exec: 'bin', dlx: 'bin' },
  yarn: { run: 'script', exec: 'bin', dlx: 'bin' },
  bun: { run: 'file', x: 'bin' },
  deno: { run: 'file' },
  tsx: { watch: 'file' },
  poetry: { run: 'bin' },
  uv: { run: 'bin' },
  pipenv: { run: 'bin' },
  hatch: { run: 'bin' },
  pdm: { run: 'bin' },
  bundle: { exec: 'bin' },
};
/** Package managers whose first plain word may be a script of package.json (`yarn build`). */
const BARE_SCRIPT = new Set(['yarn', 'pnpm', 'bun']);
/** Runners whose first plain word is the binary they run. */
const BIN_FIRST = new Set(['npx', 'pnpx', 'bunx', 'uvx']);
/** Runners whose first plain word is a target of a file in the repository. */
const TARGET_FIRST = new Set(['make', 'just', 'task']);

/**
 * A name that could be a random token rather than a word: upper case and digits together, or four digits.
 * @param {string} s
 * @returns {boolean}
 */
function tokenLike(s) {
  return (/[A-Z]/.test(s) && /\d/.test(s)) || /\d\D*\d\D*\d\D*\d/.test(s) || /[A-Z][^A-Z]*[A-Z][^A-Z]*[A-Z][^A-Z]*[A-Z]/.test(s);
}

/** @param {string} p */
const base = (p) => p.replace(/^.*\//, '');

/**
 * How a shape checks the names it keeps. `strict` (writing): against the repository and the
 * built-in vocabularies, at write time. `loose` (reading only, nothing it builds is written):
 * a name is accepted when a stored shape already holds it, so the current command can be
 * compared with stored shapes without touching a file.
 * @typedef {object} Names
 * @property {(w: import('./shell.mjs').Word) => string | null} program  the program word, by its basename
 * @property {(name: string) => boolean} script   a script of the nearest package.json
 * @property {(runner: string, name: string) => boolean} target  a make target, just recipe or task
 * @property {(text: string) => string | null} file  a script file an interpreter runs, by its basename
 * @property {(name: string) => boolean} known  a name some stored shape already holds (loose only)
 */

/**
 * @typedef {{ cwd?: string, projectDir: string }} Where
 */

/**
 * @param {string} root
 * @param {string} p
 * @returns {boolean}
 */
function inside(root, p) {
  return p === root || p.startsWith(root + path.sep);
}

/**
 * @param {string} file
 * @returns {string}
 */
function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/**
 * Names checked against the repository at write time: the hook input's folder and the project root.
 * Each file is read at most once per shape.
 * @param {Where} where
 * @returns {Names}
 */
function repoNames(where) {
  const root = path.resolve(where.projectDir);
  const cwd = where.cwd ? path.resolve(where.cwd) : '';
  const dirs = [...new Set([cwd && inside(root, cwd) ? cwd : '', root].filter(Boolean))];
  /** @type {Map<string, Set<string>>} */
  const cache = new Map();
  /**
   * @param {string} key
   * @param {() => Set<string>} load
   */
  const once = (key, load) => {
    let v = cache.get(key);
    if (!v) { v = load(); cache.set(key, v); }
    return v;
  };
  /**
   * Names in files of the repository, by a regex whose first group is the name (or several, space-separated).
   * @param {string[]} files
   * @param {RegExp} re
   */
  const namesIn = (files, re) => {
    /** @type {Set<string>} */
    const out = new Set();
    for (const d of dirs) for (const f of files) for (const m of readText(path.join(d, f)).matchAll(re)) for (const n of m[1].trim().split(/\s+/)) out.add(n);
    return out;
  };
  return {
    program(w) {
      const name = base(w.text);
      if (w.text.includes('/')) return this.file(w.text) === name ? name : null;
      // never looked up on PATH: what is installed differs per machine, and any word may name some binary
      return KNOWN_PROGRAMS.has(name) || KNOWN_BINS.has(name) ? name : null;
    },
    script(name) {
      return once('scripts', () => {
        /** @type {Set<string>} */
        const out = new Set();
        for (const d of dirs) {
          try {
            const pkg = JSON.parse(readText(path.join(d, 'package.json')) || '{}');
            if (pkg && typeof pkg.scripts === 'object' && pkg.scripts) for (const k of Object.keys(pkg.scripts)) out.add(k);
          } catch { /* not JSON */ }
        }
        return out;
      }).has(name);
    },
    target(runner, name) {
      if (runner === 'make') return once('make', () => namesIn(['Makefile', 'makefile', 'GNUmakefile'], /^([^\s:#=][^:#=\n]*):(?!=)/gm)).has(name);
      if (runner === 'just') return once('just', () => namesIn(['justfile', 'Justfile', '.justfile'], /^@?([A-Za-z_][\w-]*)[^\n:=]*:(?!=)/gm)).has(name);
      return once('task', () => namesIn(['Taskfile.yml', 'Taskfile.yaml'], /^ {2}([A-Za-z0-9_.:-]+):/gm)).has(name);
    },
    file(text) {
      const name = base(text);
      for (const d of dirs) {
        const p = path.resolve(d, text);
        if (inside(root, p) && isFile(p)) return name;
      }
      return null;
    },
    known: () => false,
  };
}

/**
 * Names accepted at read time: those a stored shape already holds (they were checked when written).
 * @param {ReadonlySet<string>} known
 * @returns {Names}
 */
function storedNames(known) {
  return {
    program: (w) => {
      const name = base(w.text);
      return KNOWN_PROGRAMS.has(name) || KNOWN_BINS.has(name) || known.has(name) ? name : null;
    },
    script: (name) => known.has(name),
    target: (_runner, name) => known.has(name),
    file: (text) => (known.has(base(text)) ? base(text) : null),
    known: (name) => known.has(name),
  };
}

/**
 * A flag as kept: `-x` (one to three letters) or a long flag of the vocabulary, with its
 * `=value` only when every `=` part of the value is in the value vocabulary; null otherwise.
 * @param {string} text
 * @returns {string | null}
 */
function flagWord(text) {
  const [name, ...values] = text.split('=');
  const withValue = () => (values.length && values.every((v) => OPTION_VALUES.has(v)) ? text : name);
  if (text.startsWith('--')) return LONG_FLAG.test(name) && FLAG_NAMES.has(name.slice(2)) ? withValue() : null;
  if (SHORT_FLAG.test(name)) return name;
  // Go style single-dash long flags (`go test -race`), only names of the vocabulary
  return GO_FLAG.test(name) && FLAG_NAMES.has(name.slice(1)) ? withValue() : null;
}

/**
 * @typedef {object} Shape
 * @property {string[]} words
 * @property {boolean} specific  more than a multi-purpose program's name and flags
 */

/**
 * Shape of one program and what follows it. Every word kept is the program (checked), a
 * subcommand of the vocabulary, a checked script, target, binary or script file, or a flag
 * of the vocabulary. The word after any flag is never a name (it may be the flag's value),
 * and after `--` nothing is.
 * @param {import('./shell.mjs').Word[]} words  redirects already removed
 * @param {number} i  index of the program word
 * @param {Names} names
 * @param {boolean} nested  a binary a runner runs: shaped one level, no runner form followed again
 * @returns {Shape | null}
 */
function programShape(words, i, names, nested) {
  const prog = words[i];
  if (!prog || prog.quoted || !PROGRAM.test(base(prog.text)) || tokenLike(base(prog.text))) return null;
  const name = nested ? nestedName(prog.text) : names.program(prog);
  if (!name) return null;
  const out = [name];
  let specific = nested || !MULTI_PURPOSE.has(name);
  let flags = 0;
  const python = PYTHON.test(name);
  /** @type {'sub' | 'sub2' | 'pkg' | 'script' | 'bin' | 'file' | 'module' | 'target' | 'none'} what the next considered word may be */
  let slot = INTERPRETERS.has(name) || python ? 'file' : nested ? 'sub' : BIN_FIRST.has(name) ? 'bin' : TARGET_FIRST.has(name) ? 'target' : BARE_SCRIPT.has(name) ? 'pkg' : 'sub';
  let skip = false;
  let ended = false;
  for (let k = i + 1; k < words.length; k++) {
    const w = words[k];
    if (!w.quoted && w.text === '--') { ended = true; skip = false; continue; }
    if (!w.quoted && w.text.length > 1 && w.text.startsWith('-')) {
      if (python && slot === 'file' && /^-[A-Za-z]*m$/.test(w.text)) { out.push('-m'); slot = 'module'; continue; }
      const f = flagWord(w.text);
      if (f && !out.includes(f) && flags < MAX_FLAGS) { out.push(f); flags++; }
      skip = true;
      continue;
    }
    if (skip) { skip = false; continue; }
    if (ended || slot === 'none') continue;
    const t = w.quoted ? '' : w.text;
    const form = nested ? undefined : RUNNER_FORMS[name]?.[t];
    if (slot === 'sub' || slot === 'pkg' || (slot === 'file' && (SUBCOMMANDS.has(t) || form) && (name === 'deno' || name === 'bun' || name === 'tsx'))) {
      if (SUBCOMMANDS.has(t) || form) {
        out.push(t);
        // `npm run`, `npx`, `uv run` say little: the script or binary after them makes the shape specific
        if (!form) specific = true;
        slot = form ?? 'sub2';
      } else if (slot === 'pkg' && name === 'bun' && SCRIPT_BASENAME.test(base(t))) {
        slot = 'file';
        k--;
      } else if (slot === 'pkg' && plainName(t) && names.script(t)) {
        out.push(t);
        specific = true;
        slot = 'none';
      } else if (slot === 'pkg' && KNOWN_BINS.has(t)) {
        // `pnpm tsc`, `yarn jest`: a binary of the project, shaped one level down
        slot = 'bin';
        k--;
      } else slot = 'none';
      continue;
    }
    if (slot === 'sub2') {
      if (SUBCOMMANDS.has(t)) out.push(t);
      slot = 'none';
      continue;
    }
    if (slot === 'script') {
      if (plainName(t) && names.script(t)) { out.push(t); specific = true; }
      slot = 'none';
      continue;
    }
    if (slot === 'target') {
      if (plainName(t) && names.target(name, t)) { out.push(t); specific = true; }
      slot = 'none';
      continue;
    }
    if (slot === 'file') {
      const file = SCRIPT_BASENAME.test(base(t)) && !tokenLike(base(t)) ? names.file(t) : null;
      if (file) { out.push(file); specific = true; }
      else if (name === 'bun' && plainName(t) && names.script(t)) { out.push(t); specific = true; }
      slot = 'none';
      continue;
    }
    // a binary or module a runner runs: shaped as its own program, one level down
    const inner = t ? programShape(words, k, names, true) : null;
    if (!inner) { slot = 'none'; continue; }
    for (const part of inner.words) if (!(part.startsWith('-') && out.includes(part))) out.push(part);
    return { words: out, specific: true };
  }
  return { words: out, specific };
}

/**
 * A binary a runner runs, kept only when it is a well-known tool, a subcommand word or an interpreter.
 * @param {string} text
 * @returns {string | null}
 */
function nestedName(text) {
  if (text.includes('/')) return null;
  return KNOWN_BINS.has(text) || SUBCOMMANDS.has(text) || INTERPRETERS.has(text) || PYTHON.test(text) ? text : null;
}

/**
 * @param {string} t
 * @returns {boolean}
 */
function plainName(t) {
  return !!t && NAME.test(t) && !tokenLike(t);
}

/**
 * Shape of one part of a command, '' when the part is not the work, null when it cannot be read.
 * @param {import('./shell.mjs').Word[]} raw
 * @param {Names} names
 * @returns {Shape | '' | null}
 */
function partShape(raw, names) {
  /** @type {import('./shell.mjs').Word[]} */
  const words = [];
  for (let k = 0; k < raw.length; k++) {
    if (raw[k].op) { k++; continue; } // a redirect and its target
    words.push(raw[k]);
  }
  const { heads, program } = commandHeads(words);
  // a runner in front (npx, uv run, python -m) is where the shape starts; wrappers are skipped
  let start = program;
  for (const h of heads) if (!WRAPPER_HEADS.has(words[h].text)) { start = h; break; }
  if (start === -1) return '';
  if (!words[start].quoted && NOT_THE_WORK.has(base(words[start].text))) return '';
  return programShape(words, start, names, false);
}

/**
 * Shape of a Bash command: for each part that does the work (at most three, joined with ` && `).
 * @param {string} command
 * @param {Names} names
 * @returns {Shape | null}
 */
function buildShape(command, names) {
  if (!command || typeof command !== 'string' || command.length > COMMAND_MAX) return null;
  try {
    const parsed = parseCommand(stripHeredocs(command));
    /** @type {Shape[]} */
    const shapes = [];
    let afterPipe = false;
    for (const part of parsed.parts) {
      const s = partShape(part.words, names);
      if (s === null) return null;
      if (s && !(afterPipe && OUTPUT_FILTERS.has(s.words[0]))) shapes.push(s);
      afterPipe = part.sep === '|';
    }
    if (!shapes.length || shapes.length > 3) return null;
    const text = shapes.map((s) => s.words.join(' ')).join(' && ');
    return text.length <= SHAPE_MAX ? { words: text.split(' '), specific: shapes.every((s) => s.specific) } : null;
  } catch {
    return null;
  }
}

/**
 * The strict shape of a Bash command, the only form ever written (lessons.jsonl,
 * failures.jsonl, history details, notices): every name in it is in a built-in vocabulary or
 * was found in the repository just now. Null when it cannot be built safely or says nothing.
 * Before it is written it still goes through `storable`.
 * @param {string} command
 * @param {Where} where
 * @returns {string | null}
 */
export function commandShape(command, where) {
  return buildShape(command, repoNames(where))?.words.join(' ') ?? null;
}

/**
 * The shape of the current Bash command for comparing with stored shapes: a name counts only
 * when a stored shape already holds it. No file is read. Never written anywhere.
 * @param {string} command
 * @param {ReadonlySet<string>} known  words of the stored shapes (`knownWords`)
 * @returns {string | null}
 */
export function looseShape(command, known) {
  return buildShape(command, storedNames(known))?.words.join(' ') ?? null;
}

/**
 * Every word of these stored shapes.
 * @param {Iterable<string>} shapes
 * @returns {Set<string>}
 */
export function knownWords(shapes) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const s of shapes) for (const w of s.split(' ')) if (w && w !== '&&') out.add(w);
  return out;
}

/**
 * An MCP tool name as kept: its server is in `.mcp.json` of the project or a well-known one,
 * and every word of the tool part is in the vocabulary. Null otherwise.
 * @param {string} tool
 * @param {string} projectDir
 * @returns {string | null}
 */
function mcpName(tool, projectDir) {
  const m = MCP_NAME.exec(tool);
  if (!m || tool.length > 80) return null;
  const [, server, name] = m;
  if (server.split(/[_-]/).some((s) => s.length > 24 || tokenLike(s)) || name.split(/[_-]/).some((s) => !(SUBCOMMANDS.has(s) || MCP_WORDS.has(s)))) return null;
  if (MCP_SERVERS.has(server)) return tool;
  try {
    const cfg = JSON.parse(readText(path.join(projectDir, '.mcp.json')) || '{}');
    return cfg && typeof cfg.mcpServers === 'object' && cfg.mcpServers && Object.prototype.hasOwnProperty.call(cfg.mcpServers, server) ? tool : null;
  } catch {
    return null;
  }
}

/**
 * An Agent `subagent_type` as kept: a type Claude Code brings, or one the project defines in
 * `.claude/agents/<type>.md`. Null otherwise.
 * @param {string} type
 * @param {string} projectDir
 * @returns {string | null}
 */
function agentType(type, projectDir) {
  if (BUILTIN_AGENTS.has(type)) return type;
  if (!AGENT_TYPE.test(type) || type.includes(':') || tokenLike(type)) return null;
  return isFile(path.join(projectDir, '.claude', 'agents', `${type}.md`)) ? type : null;
}

/**
 * Shape of a tool call for a failure signature, strict: the Bash command's shape when it is
 * specific enough (a multi-purpose program needs a subcommand, a checked script or target, or
 * a script file); for the Agent (or older Task) tool its name plus a checked `subagent_type`;
 * an MCP tool's checked name. Nothing from a prompt or a description. Null for any other tool
 * (file tools fail per path, and a shape without the path means nothing).
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @param {Where} where
 * @returns {string | null}
 */
export function toolShape(tool, ti, where) {
  if (tool === 'Bash') {
    const s = typeof ti.command === 'string' ? buildShape(ti.command, repoNames(where)) : null;
    return s && s.specific ? s.words.join(' ') : null;
  }
  if (tool === 'Agent' || tool === 'Task') {
    const type = typeof ti.subagent_type === 'string' ? agentType(ti.subagent_type.trim(), where.projectDir) : null;
    return type ? `${tool} ${type}` : null;
  }
  return tool.startsWith('mcp__') ? mcpName(tool, where.projectDir) : null;
}

/**
 * Shape of the current tool call for comparing with stored signatures (read side, no file,
 * never written): Bash by `looseShape`, Agent and MCP by their name's form.
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @param {ReadonlySet<string>} known
 * @returns {string | null}
 */
export function currentShape(tool, ti, known) {
  if (tool === 'Bash') return typeof ti.command === 'string' ? looseShape(ti.command, known) : null;
  if (tool === 'Agent' || tool === 'Task') {
    const type = typeof ti.subagent_type === 'string' ? ti.subagent_type.trim() : '';
    return type && type.length <= 41 && !/\s/.test(type) ? `${tool} ${type}` : null;
  }
  return MCP_NAME.test(tool) && tool.length <= 80 ? tool : null;
}

/**
 * A tool's name as a notice or history detail may hold it: the built-in tools by name, an
 * MCP tool by its checked name, anything else as `a tool`.
 * @param {string} tool
 * @param {string} projectDir
 * @returns {string}
 */
export function toolLabel(tool, projectDir) {
  if (BUILTIN_TOOLS.has(tool)) return tool;
  return (tool.startsWith('mcp__') && mcpName(tool, projectDir)) || 'a tool';
}

/**
 * An Agent call's subagent type as a notice or history detail may hold it, or null.
 * @param {unknown} type
 * @param {string} projectDir
 * @returns {string | null}
 */
export function agentLabel(type, projectDir) {
  return typeof type === 'string' ? agentType(type.trim(), projectDir) : null;
}

/** Claude Code's own tools, named as they are. */
const BUILTIN_TOOLS = new Set(['Bash', 'Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Agent', 'Task', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite', 'LS']);

/**
 * The last gate before a shape is written: no secret pattern, no project env value, no
 * redaction marker, and nothing the command's own secrets would redact.
 * @param {string} text
 * @param {string} projectDir
 * @param {string} [source]  the command the text was built from
 * @returns {boolean}
 */
function storable(text, projectDir, source = '') {
  if (!text) return true;
  return !/redacted/i.test(text) && !findSecrets(text, projectDir).length && redact(text, projectDir, source.slice(0, COMMAND_MAX)) === text;
}

/**
 * Hash of an error: its first meaningful line, with numbers, paths, URLs, hex, quoted
 * strings and anything that is not a plain word stripped, lower-cased and clipped at a word
 * to about 60 characters; then the first 12 hex characters of its SHA-256. Null when no line
 * gives at least three words. The words themselves are never kept.
 * @param {string} error  the raw error
 * @returns {Promise<string | null>}
 */
export async function errorKey(error) {
  const key = errorWords(error);
  if (!key) return null;
  const { createHash } = await import('node:crypto'); // loaded here only: it adds 10 ms to every hook otherwise
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

/**
 * The normalised words an error hash is made from, or null.
 * @param {string} error
 * @returns {string | null}
 */
function errorWords(error) {
  if (!error || typeof error !== 'string') return null;
  for (const line of error.slice(0, 2000).split(/\r?\n/).slice(0, 12)) {
    if (/^\s*Exit code \d+\s*$/i.test(line)) continue;
    const cleaned = line
      .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*/g, ' ')
      // a quote opens only where no letter or digit stands before it: `can't` is one word
      .replace(/(?<![A-Za-z0-9])(?:"[^"]*"|'[^']*'|`[^`]*`)/g, ' ')
      .replace(/\S*[/\\]\S*/g, ' ')
      .replace(/\b0x[0-9a-f]+\b/gi, ' ');
    /** @type {string[]} */
    const words = [];
    for (const raw of cleaned.split(/\s+/)) {
      const w = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toLowerCase(); // a word with a digit in it is dropped whole
      if (w && w.length <= 24 && /^[a-z][a-z'_-]*$/.test(w)) words.push(w);
    }
    if (words.length < KEY_MIN_WORDS) continue;
    let key = '';
    for (const w of words) {
      if (key && key.length + 1 + w.length > KEY_MAX) break;
      key = key ? `${key} ${w}` : w;
    }
    return key;
  }
  return null;
}

/**
 * The text a tool's shape was built from, for the last gate (`storable`).
 * @param {import('./types.mjs').ToolInput} ti
 * @returns {string}
 */
export function shapeSource(ti) {
  return typeof ti.command === 'string' ? ti.command : typeof ti.subagent_type === 'string' ? ti.subagent_type : '';
}

/**
 * @param {string} projectDir
 * @param {string} name
 * @returns {string}
 */
function filePath(projectDir, name) {
  return path.join(tierPath(projectDir, 'local'), name);
}

/**
 * Lines of a JSONL file, parsed; missing file or bad lines give fewer entries, never an error.
 * @param {string} file
 * @returns {Record<string, unknown>[]}
 */
function readJsonl(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  /** @type {Record<string, unknown>[]} */
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
    } catch { /* skip */ }
  }
  return out;
}

/**
 * @param {string} t
 * @param {number} now
 * @returns {boolean}
 */
function recent(t, now) {
  const at = Date.parse(t);
  return !Number.isNaN(at) && now - at <= LEARNED_MAX_DAYS * 86400000;
}

/**
 * Lesson candidates seen in the last 30 days, in the current format only.
 * @param {string} projectDir
 * @param {number} [now]
 * @returns {LessonCandidate[]}
 */
export function readLessons(projectDir, now = Date.now()) {
  /** @type {LessonCandidate[]} */
  const out = [];
  for (const v of readJsonl(filePath(projectDir, LESSONS_FILE))) {
    const { t, failed, worked, error, sessions } = v;
    if (v.v !== FORMAT || typeof t !== 'string' || typeof failed !== 'string' || typeof worked !== 'string' || !recent(t, now)) continue;
    if (error !== '' && !(typeof error === 'string' && ERROR_HASH.test(error))) continue;
    const ids = Array.isArray(sessions) ? sessions.filter((s) => typeof s === 'string') : [];
    out.push({ t, failed, worked, error, sessions: ids });
  }
  return out;
}

/**
 * Record one fail-then-changed-success pair as a candidate (new, or seen again). The file is
 * rewritten atomically, without candidates older than 30 days or in an older format, newest
 * MAX_LESSONS kept. Returns the candidate as stored, or null when nothing was written. Never throws.
 * @param {string} projectDir
 * @param {{ failed: string, worked: string, error: string }} pair  shapes and error hash
 * @param {string} session  short session id
 * @param {string} [source]  the two commands, for the last gate
 * @returns {LessonCandidate | null}
 */
export function recordLesson(projectDir, pair, session, source = '') {
  try {
    if (!pair.failed || !pair.worked || pair.failed === pair.worked) return null;
    if (pair.error && !ERROR_HASH.test(pair.error)) return null;
    if (![pair.failed, pair.worked].every((s) => storable(s, projectDir, source))) return null;
    const now = Date.now();
    const all = readLessons(projectDir, now);
    const t = new Date(now).toISOString();
    let c = all.find((x) => x.failed === pair.failed && x.worked === pair.worked);
    if (c) {
      c.t = t;
      if (pair.error) c.error = pair.error;
      if (!c.sessions.includes(session)) c.sessions = [...c.sessions, session].slice(-MAX_SESSIONS);
    } else {
      c = { t, failed: pair.failed, worked: pair.worked, error: pair.error, sessions: [session] };
      all.push(c);
    }
    const kept = all.sort((a, b) => b.t.localeCompare(a.t)).slice(0, MAX_LESSONS);
    const file = filePath(projectDir, LESSONS_FILE);
    const existed = fs.existsSync(file);
    writeAtomic(file, kept.map((x) => JSON.stringify({ ...x, v: FORMAT })).join('\n') + '\n');
    if (!existed) ensureLocalExcluded(projectDir);
    return c;
  } catch {
    return null;
  }
}

/**
 * Lines of failures.jsonl: the signatures still counting, and how many lines the file holds.
 * @param {string} projectDir
 * @param {number} now
 * @returns {{ sigs: FailureSignature[], lines: number }}
 */
function loadFailures(projectDir, now) {
  /** @type {FailureSignature[]} */
  const sigs = [];
  let lines = 0;
  for (const v of readJsonl(filePath(projectDir, FAILURES_FILE))) {
    lines++;
    const { t, session, tool, shape, error } = v;
    if (v.v !== FORMAT || typeof t !== 'string' || typeof session !== 'string' || typeof tool !== 'string' || typeof shape !== 'string' || typeof error !== 'string' || !ERROR_HASH.test(error) || !recent(t, now)) continue;
    sigs.push({ t, session, tool, shape, error });
  }
  return { sigs, lines };
}

/**
 * Failure signatures seen in the last 30 days, in the current format only.
 * @param {string} projectDir
 * @param {number} [now]
 * @returns {FailureSignature[]}
 */
export function readFailures(projectDir, now = Date.now()) {
  return loadFailures(projectDir, now).sigs;
}

/**
 * Rewrite failures.jsonl atomically with these signatures only.
 * @param {string} projectDir
 * @param {FailureSignature[]} sigs
 * @returns {void}
 */
function writeFailures(projectDir, sigs) {
  writeAtomic(filePath(projectDir, FAILURES_FILE), sigs.map((x) => JSON.stringify({ ...x, v: FORMAT }) + '\n').join(''));
}

/**
 * Append one failure signature (one write call); above FAILURES_MAX_BYTES keep the newest
 * half, and a file still holding lines of an older format is rewritten without them. Never throws.
 * @param {string} projectDir
 * @param {FailureSignature} sig
 * @param {string} [source]  the text the shape was built from, for the last gate
 * @returns {void}
 */
export function recordFailure(projectDir, sig, source = '') {
  try {
    if (!ERROR_HASH.test(sig.error) || ![sig.tool, sig.shape].every((s) => storable(s, projectDir, source))) return;
    const file = filePath(projectDir, FAILURES_FILE);
    const existed = fs.existsSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!existed) ensureLocalExcluded(projectDir);
    // a last line cut short (a crash mid-write) must not swallow this one
    const torn = existed && !fs.readFileSync(file, 'utf8').endsWith('\n') && fs.statSync(file).size > 0;
    fs.appendFileSync(file, (torn ? '\n' : '') + JSON.stringify({ ...sig, v: FORMAT }) + '\n');
    const { sigs, lines } = loadFailures(projectDir, Date.now());
    if (fs.statSync(file).size > FAILURES_MAX_BYTES) writeFailures(projectDir, sigs.slice(Math.floor(sigs.length / 2)));
    else if (sigs.length < lines) writeFailures(projectDir, sigs);
  } catch {
    // best effort, like the history
  }
}

/**
 * The call works here now: drop every recorded failure of this tool and shape, in all
 * sessions. The shape is compared the read-side way (`currentShape`), so nothing but the
 * failures file is read, and nothing when there is none. Never throws.
 * @param {string} projectDir
 * @param {string} tool
 * @param {import('./types.mjs').ToolInput} ti
 * @returns {void}
 */
export function forgetFailures(projectDir, tool, ti) {
  try {
    if (!fs.existsSync(filePath(projectDir, FAILURES_FILE))) return;
    const { sigs, lines } = loadFailures(projectDir, Date.now());
    const shape = currentShape(tool, ti, knownWords(sigs.filter((f) => f.tool === tool).map((f) => f.shape)));
    const kept = shape ? sigs.filter((f) => f.tool !== tool || f.shape !== shape) : sigs;
    if (kept.length < lines) writeFailures(projectDir, kept);
  } catch {
    // best effort
  }
}

/**
 * Rewrite either learned file without lines of an older format (looser shapes may have kept
 * words that are not allowed now). Reads nothing when neither file exists. Never throws.
 * @param {string} projectDir
 * @returns {void}
 */
export function purgeOldLearned(projectDir) {
  for (const name of [LESSONS_FILE, FAILURES_FILE]) {
    try {
      const file = filePath(projectDir, name);
      if (!fs.existsSync(file)) continue;
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
      // a line of an older format, or whose error is not a 12 hex hash (`''` for a lesson without one), goes
      const kept = lines.filter((l) => {
        try {
          const v = JSON.parse(l);
          return v.v === FORMAT && typeof v.error === 'string' && (ERROR_HASH.test(v.error) || (name === LESSONS_FILE && v.error === ''));
        } catch { return false; }
      });
      if (kept.length < lines.length) writeAtomic(file, kept.length ? kept.join('\n') + '\n' : '');
    } catch {
      // best effort
    }
  }
}

/**
 * Either learned file exists: checked before anything else is read on PreToolUse.
 * @param {string} projectDir
 * @returns {boolean}
 */
export function hasLearned(projectDir) {
  return fs.existsSync(filePath(projectDir, LESSONS_FILE)) || fs.existsSync(filePath(projectDir, FAILURES_FILE));
}

/**
 * Earlier sessions (not `session`) in which this tool and shape failed, grouped by error hash.
 * A success of the shape removes its failures (`forgetFailures`), so every session counted
 * here ended with it still failing.
 * @param {FailureSignature[]} all
 * @param {string} tool
 * @param {string} shape
 * @param {string} session
 * @returns {Map<string, { sessions: Set<string>, last: string }>}
 */
export function earlierFailures(all, tool, shape, session) {
  /** @type {Map<string, { sessions: Set<string>, last: string }>} */
  const byKey = new Map();
  for (const f of all) {
    if (f.tool !== tool || f.shape !== shape || f.session === session) continue;
    const g = byKey.get(f.error) ?? { sessions: new Set(), last: f.t };
    g.sessions.add(f.session);
    if (f.t > g.last) g.last = f.t;
    byKey.set(f.error, g);
  }
  return byKey;
}

/**
 * The error hash that failed in the most earlier sessions, when that is at least REPEAT_SESSIONS.
 * @param {Map<string, { sessions: Set<string>, last: string }>} byKey
 * @returns {{ error: string, n: number, last: string } | null}
 */
export function repeatedFailure(byKey) {
  /** @type {{ error: string, n: number, last: string } | null} */
  let worst = null;
  for (const [error, g] of byKey) {
    if (g.sessions.size >= REPEAT_SESSIONS && (!worst || g.sessions.size > worst.n)) worst = { error, n: g.sessions.size, last: g.last };
  }
  return worst;
}

/**
 * Text of the proposal for a lesson candidate seen in two sessions, or null when it would not fit.
 * @param {LessonCandidate} c
 * @returns {string | null}
 */
export function lessonProposalText(c) {
  const text = `Run \`${c.worked}\` instead of \`${c.failed}\` here.`;
  return text.length <= PROPOSAL_TEXT_MAX ? text : null;
}

/**
 * Text of the proposal for a failure seen again in later sessions, or null when it would not fit.
 * @param {string} shape
 * @returns {string | null}
 */
export function failureProposalText(shape) {
  const text = `Do not retry \`${shape}\` unchanged: it keeps failing here with the same error.`;
  return text.length <= PROPOSAL_TEXT_MAX ? text : null;
}

/**
 * Proposal ids already queued (`suggested`) and already settled (accepted or dismissed), from
 * the history. Read only when a candidate or a signature matched, never on every call.
 * @param {string} projectDir
 * @returns {{ queued: Set<string>, settled: Set<string> }}
 */
export function proposalState(projectDir) {
  /** @type {Set<string>} */
  const queued = new Set();
  /** @type {Set<string>} */
  const settled = new Set();
  for (const e of readHistory(projectDir)) {
    if (!Array.isArray(e.ids)) continue;
    const into = e.type === 'suggested' ? queued : e.type === 'accepted' || e.type === 'dismissed' ? settled : null;
    if (into) for (const id of e.ids) if (typeof id === 'string') into.add(id);
  }
  return { queued, settled };
}

/**
 * The history detail of a learned proposal (proposals.mjs reads it back as a `suggested` entry).
 * @param {string} text
 * @param {number} sessions
 * @returns {{ id: string, detail: string }}
 */
export function learnedSuggestion(text, sessions) {
  return { id: proposalId(text), detail: `seen in ${sessions} sessions: "${text}"` };
}

/**
 * Short stable key for the once-per-session shown list (FNV-1a), prefixed by what it is.
 * A memory id never holds a colon, so these never collide with one.
 * @param {'lesson' | 'failed'} kind
 * @param {string[]} parts
 * @returns {string}
 */
export function learnedKey(kind, parts) {
  const text = parts.join('\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${kind}:${h.toString(16)}`;
}

/**
 * YYYY-MM-DD of an ISO time (UTC, as stored).
 * @param {string} t
 * @returns {string}
 */
export function day(t) {
  return t.slice(0, 10);
}
