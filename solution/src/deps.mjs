// @ts-check
// Dependency anchors `dep:<name>@<major>` (docs/CONTRACT.md section 1). Manifests are
// read line by line, tolerantly; no TOML or YAML library.

import fs from 'node:fs';
import path from 'node:path';
import { findFiles } from './walk.mjs';

/**
 * @typedef {object} Declaration
 * @property {string} name     as written
 * @property {string} version  as written ('' when none)
 * @property {string} [major]  set when the name carries it (a Go module path ending in /vN)
 */

/** Manifest file names, how names compare in them, and how to read them. */
const MANIFESTS = /** @type {{ test: (n: string) => boolean, python?: boolean, read: (text: string) => Declaration[] }[]} */ ([
  { test: (n) => n === 'package.json', read: (t) => jsonSections(t, ['dependencies', 'devDependencies', 'peerDependencies']) },
  { test: (n) => n === 'composer.json', read: (t) => jsonSections(t, ['require', 'require-dev']) },
  { test: (n) => n === 'pyproject.toml', python: true, read: readPyproject },
  { test: (n) => /^requirements.*\.txt$/.test(n), python: true, read: (t) => t.split(/\r?\n/).map(pep508).filter(isDecl) },
  { test: (n) => n === 'Pipfile', python: true, read: (t) => tomlTables(t, (s) => s === 'packages' || s === 'dev-packages') },
  { test: (n) => n === 'Cargo.toml', read: (t) => tomlTables(t, (s) => /^(?:dependencies|dev-dependencies|build-dependencies|workspace\.dependencies|target\..+\.(?:dev-|build-)?dependencies)$/.test(s)) },
  { test: (n) => n === 'go.mod', read: readGoMod },
  { test: (n) => n === 'Gemfile', read: readGemfile },
]);

/**
 * @param {Declaration | null} d
 * @returns {d is Declaration}
 */
function isDecl(d) {
  return d !== null;
}

/**
 * @param {string} text
 * @param {string[]} sections
 * @returns {Declaration[]}
 */
function jsonSections(text, sections) {
  /** @type {Declaration[]} */
  const out = [];
  try {
    const j = JSON.parse(text);
    for (const s of sections) {
      const deps = j && typeof j === 'object' ? j[s] : null;
      if (deps && typeof deps === 'object') for (const [name, v] of Object.entries(deps)) out.push({ name, version: typeof v === 'string' ? v : '' });
    }
  } catch { /* not JSON: nothing declared */ }
  return out;
}

/**
 * One PEP 508 requirement ("django>=5.0,<6", "requests==2.31.0", "celery[redis]~=5.3").
 * @param {string} line
 * @returns {Declaration | null}
 */
function pep508(line) {
  const t = line.replace(/\s+#.*$/, '').trim();
  if (!t || /^[-#]/.test(t) || /:\/\//.test(t)) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;]*)/.exec(t);
  return m ? { name: m[1], version: m[2].trim() } : null;
}

/**
 * Quoted strings in a text.
 * @param {string} text
 * @returns {string[]}
 */
function quoted(text) {
  return [...text.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map((m) => m[1] ?? m[2] ?? '');
}

/**
 * pyproject.toml: [project] dependencies, [project.optional-dependencies],
 * [dependency-groups], and the poetry dependency tables.
 * @param {string} text
 * @returns {Declaration[]}
 */
function readPyproject(text) {
  /** @type {Declaration[]} */
  const out = [];
  let section = '';
  let inDepsArray = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    const header = /^\s*\[\[?([^\]]+)\]\]?\s*$/.exec(line);
    if (header) { section = header[1].trim(); inDepsArray = false; continue; }
    if (section === 'project') {
      if (/^\s*dependencies\s*=/.test(line)) inDepsArray = true;
      if (inDepsArray) {
        out.push(...quoted(line.replace(/^\s*dependencies\s*=/, '')).map(pep508).filter(isDecl));
        if (/\]/.test(line)) inDepsArray = false;
      }
    } else if (section === 'project.optional-dependencies' || section === 'dependency-groups') {
      out.push(...quoted(line.replace(/^\s*[\w.-]+\s*=/, '')).map(pep508).filter(isDecl));
    } else if (/^tool\.poetry\.(?:dependencies|dev-dependencies|group\.[^.]+\.dependencies)$/.test(section)) {
      const d = tomlKeyValue(line);
      if (d && d.name.toLowerCase() !== 'python') out.push(d);
    }
  }
  return out;
}

/**
 * `name = "1.0"` or `name = { version = "1", ... }` (version '' for path or git sources).
 * @param {string} line
 * @returns {Declaration | null}
 */
function tomlKeyValue(line) {
  const m = /^\s*["']?([A-Za-z0-9_][\w.-]*)["']?\s*=\s*(.*)$/.exec(line);
  if (!m) return null;
  const v = m[2].trim();
  if (v.startsWith('{')) {
    const ver = /\bversion\s*=\s*["']([^"']*)["']/.exec(v);
    return { name: m[1], version: ver ? ver[1] : '' };
  }
  const q = /^["']([^"']*)["']/.exec(v);
  return { name: m[1], version: q ? q[1] : '' };
}

/**
 * Key-value dependency tables (Pipfile, Cargo.toml), also `[dependencies.name]` tables.
 * @param {string} text
 * @param {(section: string) => boolean} isDeps
 * @returns {Declaration[]}
 */
function tomlTables(text, isDeps) {
  /** @type {Declaration[]} */
  const out = [];
  let section = '';
  /** @type {Declaration | null} */
  let table = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      section = header[1].trim();
      table = null;
      const dot = section.lastIndexOf('.');
      if (dot > 0 && isDeps(section.slice(0, dot))) {
        table = { name: section.slice(dot + 1).replace(/^["']|["']$/g, ''), version: '' };
        out.push(table);
      }
      continue;
    }
    if (table) {
      const ver = /^\s*version\s*=\s*["']([^"']*)["']/.exec(line);
      if (ver) table.version = ver[1];
    } else if (isDeps(section)) {
      const d = tomlKeyValue(line);
      if (d) out.push(d);
    }
  }
  return out;
}

/**
 * go.mod `require` lines, single or in a block. A module path ending in /vN carries its major.
 * @param {string} text
 * @returns {Declaration[]}
 */
function readGoMod(text) {
  /** @type {Declaration[]} */
  const out = [];
  let block = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (/^require\s*\($/.test(line)) { block = true; continue; }
    if (block && line === ')') { block = false; continue; }
    const m = block ? /^(\S+)\s+(\S+)/.exec(line) : /^require\s+(\S+)\s+(\S+)/.exec(line);
    if (!m) continue;
    const suffix = /\/v(\d+)$/.exec(m[1]);
    out.push({ name: m[1], version: m[2], ...(suffix ? { major: suffix[1] } : {}) });
  }
  return out;
}

/**
 * Gemfile `gem "name", "~> 7.1"`.
 * @param {string} text
 * @returns {Declaration[]}
 */
function readGemfile(text) {
  /** @type {Declaration[]} */
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*gem\s+["']([^"']+)["']\s*(?:,\s*["']([^"']*)["'])?/.exec(raw);
    if (m) out.push({ name: m[1], version: m[2] ?? '' });
  }
  return out;
}

/** @type {Map<string, { file: string, python: boolean, decls: Declaration[] }[]>} */
const cache = new Map();

/**
 * Every manifest in the project root and up to three folders below it, with what it declares.
 * @param {string} projectDir
 * @returns {{ file: string, python: boolean, decls: Declaration[] }[]}
 */
function manifests(projectDir) {
  const hit = cache.get(projectDir);
  if (hit) return hit;
  const files = findFiles(projectDir, 3, (n) => MANIFESTS.some((k) => k.test(n)), 50);
  const out = files.map((abs) => {
    const kind = MANIFESTS.find((k) => k.test(path.basename(abs)));
    let text = '';
    try { text = fs.readFileSync(abs, 'utf8').slice(0, 256 * 1024); } catch { text = ''; }
    return { file: path.relative(projectDir, abs).split(path.sep).join('/'), python: !!kind?.python, decls: kind ? kind.read(text) : [] };
  });
  cache.set(projectDir, out);
  return out;
}

/**
 * Reason a `dep:<name>@<major>` anchor is broken, or null while some manifest declares it at that major.
 * @param {string} anchor
 * @param {string} projectDir
 * @returns {string | null}
 */
export function brokenDep(anchor, projectDir) {
  const m = /^dep:(.+)@(\d+)$/.exec(anchor);
  if (!m) return `anchor ${anchor} is broken: not of the form dep:<package>@<major>`;
  const [, want, major] = m;
  const all = manifests(projectDir);
  if (!all.length) return `anchor ${anchor} is broken: no manifest found`;
  /** @type {{ file: string, d: Declaration }[]} */
  const found = [];
  for (const mf of all) {
    const norm = (/** @type {string} */ s) => (mf.python ? s.toLowerCase().replace(/[-_.]+/g, '-') : s.toLowerCase());
    for (const d of mf.decls) {
      const names = [d.name, d.name.replace(/\/v\d+$/, '')].map(norm);
      if (names.includes(norm(want))) found.push({ file: mf.file, d });
    }
  }
  if (!found.length) return `anchor ${anchor} is broken: ${all.slice(0, 3).map((x) => x.file).join(', ')} has no ${want}`;
  for (const { d } of found) {
    const declared = d.major ?? /\d+/.exec(d.version)?.[0];
    if (declared === undefined || declared === major) return null; // no version, *, git or path source keeps it
  }
  return `anchor ${anchor} is broken: ${found[0].file} has ${found[0].d.name} ${found[0].d.version}`;
}
