// @ts-check
// Dependency anchors `dep:<name>@<major>` or `dep:<name>@<major>.<minor>` (docs/CONTRACT.md section 1). Manifests are
// read line by line, tolerantly; no TOML or YAML library. Whatever a line holds, reading
// goes on to the end of the file: a requirement such as "celery[redis]" closes nothing.

import fs from 'node:fs';
import path from 'node:path';
import { findFiles } from './walk.mjs';

/**
 * @typedef {object} Declaration
 * @property {string} name     as written
 * @property {string} version  as written ('' when none)
 * @property {string} [major]  set when the name carries it (a Go module path ending in /vN)
 * @property {boolean} [inherits]  a Cargo `workspace = true` entry: the version is in [workspace.dependencies]
 */

/**
 * Manifest file names, how to read them, and which characters are the same in a name
 * (Python: `-`, `_` and `.`; Rust crates: `-` and `_`).
 * @type {{ test: (name: string, dir: string) => boolean, fold?: RegExp, read: (text: string) => Declaration[] }[]}
 */
const MANIFESTS = [
  { test: (n) => n === 'package.json', read: (t) => jsonSections(t, ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) },
  { test: (n) => n === 'composer.json', read: (t) => jsonSections(t, ['require', 'require-dev']) },
  { test: (n) => n === 'pyproject.toml', fold: /[-_.]+/g, read: readPyproject },
  { test: (n, dir) => /^requirements.*\.(?:txt|in)$/.test(n) || (path.basename(dir) === 'requirements' && /\.(?:txt|in)$/.test(n)), fold: /[-_.]+/g, read: (t) => t.split(/\r?\n/).map(pep508).filter(isDecl) },
  { test: (n) => n === 'Pipfile', fold: /[-_.]+/g, read: (t) => tomlTables(t, (s) => s === 'packages' || s === 'dev-packages') },
  { test: (n) => n === 'Cargo.toml', fold: /[-_]+/g, read: (t) => tomlTables(t, (s) => /^(?:dependencies|dev-dependencies|build-dependencies|workspace\.dependencies|target\..+\.(?:dev-|build-)?dependencies)$/.test(s)) },
  { test: (n) => n === 'go.mod', read: readGoMod },
  { test: (n) => n === 'Gemfile', read: readGemfile },
];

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
 * A direct reference ("mylib @ git+https://...") declares the name without a version;
 * an option line (-r, -e, --hash) or a bare URL declares nothing.
 * @param {string} line
 * @returns {Declaration | null}
 */
function pep508(line) {
  const t = line.replace(/\s+#.*$/, '').trim();
  if (!t || /^[-#]/.test(t)) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;]*)/.exec(t);
  if (!m) return null;
  if (m[2].startsWith('@')) return { name: m[1], version: '' };
  return /:\/\//.test(t) ? null : { name: m[1], version: m[2].trim() };
}

/**
 * The requirement strings in a piece of a TOML array (inline tables such as
 * `{include-group = "lint"}` are not requirements).
 * @param {string} text
 * @returns {Declaration[]}
 */
function requirements(text) {
  return [...text.replace(/\{[^}]*\}/g, '').matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map((m) => pep508(m[1] ?? m[2] ?? '')).filter(isDecl);
}

/**
 * A TOML line without its comment (a `#` inside quotes is kept).
 * @param {string} raw
 * @returns {string}
 */
function tomlLine(raw) {
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#') return raw.slice(0, i);
  }
  return raw;
}

/** A table header, `[name]` or `[[name]]`. Group 1 is the name. */
const TOML_HEADER = /^\s*\[\[?\s*([A-Za-z0-9_][^[\]]*?)\s*\]\]?\s*$/;
/** The key a line assigns. Group 1 is the key. */
const TOML_KEY = /^\s*([\w.-]+)\s*=/;

/**
 * pyproject.toml: [project] dependencies, [project.optional-dependencies],
 * [dependency-groups], [tool.uv] dev-dependencies and the poetry dependency tables.
 * @param {string} text
 * @returns {Declaration[]}
 */
function readPyproject(text) {
  /** @type {Declaration[]} */
  const out = [];
  let section = '';
  let inArray = false; // inside a requirement array, which may span lines
  for (const raw of text.split(/\r?\n/)) {
    const line = tomlLine(raw);
    const header = TOML_HEADER.exec(line);
    if (header) { section = header[1]; inArray = false; continue; }
    const key = TOML_KEY.exec(line);
    if (section === 'project' || section === 'tool.uv') {
      // the array runs until the next key, whatever brackets its strings hold ("celery[redis]")
      if (key) inArray = key[1] === (section === 'project' ? 'dependencies' : 'dev-dependencies');
      if (inArray) out.push(...requirements(key ? line.slice(key[0].length) : line));
    } else if (section === 'project.optional-dependencies' || section === 'dependency-groups') {
      out.push(...requirements(key ? line.slice(key[0].length) : line));
    } else if (/^tool\.poetry\.(?:dependencies|dev-dependencies|group\.[^.]+\.dependencies)$/.test(section)) {
      const d = tomlKeyValue(line);
      if (d && d.name.toLowerCase() !== 'python') out.push(d);
    }
  }
  return out;
}

/**
 * `name = "1.0"`, `name = { version = "1", ... }` (version '' for path or git sources,
 * the crate's real name when `package = "..."` renames it), `name.version = "1"`, or a
 * list of constraints `name = [{ version = "^4" }, { version = "^5" }]` (either one).
 * @param {string} line
 * @returns {Declaration | null}
 */
function tomlKeyValue(line) {
  const m = /^\s*["']?([A-Za-z0-9_][\w.-]*)["']?\s*=\s*(.*)$/.exec(line);
  if (!m) return null;
  const v = m[2].trim();
  const q = /^["']([^"']*)["']/.exec(v);
  const dotted = /^(.+)\.(version|workspace|path|git)$/.exec(m[1]);
  if (dotted) return { name: dotted[1], version: dotted[2] === 'version' && q ? q[1] : '', ...(dotted[2] === 'workspace' && /^true\b/.test(v) ? { inherits: true } : {}) };
  if (v.startsWith('{') || v.startsWith('[')) {
    const versions = [...v.matchAll(/(?<![\w-])version\s*=\s*["']([^"']*)["']/g)].map((x) => x[1]);
    const renamed = /(?<![\w-])package\s*=\s*["']([^"']+)["']/.exec(v);
    return { name: renamed ? renamed[1] : m[1], version: versions.join(' || '), ...(!versions.length && /(?<![\w-])workspace\s*=\s*true\b/.test(v) ? { inherits: true } : {}) };
  }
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
    const line = tomlLine(raw);
    const header = TOML_HEADER.exec(line);
    if (header) {
      section = header[1];
      table = null;
      const dot = section.lastIndexOf('.');
      if (dot > 0 && isDeps(section.slice(0, dot))) {
        table = { name: section.slice(dot + 1).replace(/^["']|["']$/g, ''), version: '' };
        out.push(table);
      }
      continue;
    }
    if (table) {
      const field = /^\s*(version|package)\s*=\s*["']([^"']*)["']/.exec(line);
      if (field && field[1] === 'version') table.version = field[2];
      else if (field) table.name = field[2];
      else if (/^\s*workspace\s*=\s*true\b/.test(line)) table.inherits = true;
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
 * Gemfile `gem "name", "~> 7.1"`, also `gem("name", ">= 0.18", "< 2.0")`: every
 * constraint after the name counts.
 * @param {string} text
 * @returns {Declaration[]}
 */
function readGemfile(text) {
  /** @type {Declaration[]} */
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*gem\s*\(?\s*["']([^"']+)["']((?:\s*,\s*["'][^"']*["'])*)/.exec(raw);
    if (m) out.push({ name: m[1], version: [...m[2].matchAll(/["']([^"']*)["']/g)].map((x) => x[1]).join(', ') });
  }
  return out;
}

/**
 * Does a declared version or range allow a major? `^7.1.0`, `~> 7.1`, `==4.2.*` and
 * `1.0` allow their own major; `>=4.2,<6` allows 4 and 5; `>=4.2` allows 4 and up;
 * `<6` allows up to 5; `^4 || ^5` allows either. No version (`*`, `latest`, a git,
 * path, URL or workspace source) allows any.
 * @param {string} version as written
 * @param {number} major
 * @returns {boolean}
 */
function allowsMajor(version, major) {
  let v = version.trim();
  const alias = /^npm:.*@([^@]*)$/.exec(v);
  if (alias) v = alias[1];
  else if (/^[a-z][a-z0-9+.-]*:|\//i.test(v)) return true;
  return v.split(/\s*\|\|?\s*/).some((alt) => {
    let lo = -Infinity;
    let hi = Infinity;
    // `~> 4.2` (Ruby) and `~=4.2` (Python) stay inside their own major: the `>` is not "or later"
    const range = alt.replace(/~[>=]\s*/g, '').replace(/(\S+)\s+-\s+(\S+)/, '>=$1 <=$2'); // 1.2.3 - 2.3.4
    for (const m of range.matchAll(/(<=|>=|<|>|!=)?\s*(?<![\w.])v?(\d+)((?:\.(?:\d+|[*xX]))*)(?:[-+][0-9A-Za-z.+-]*)?/g)) {
      const n = Number(m[2]);
      if (m[1] === '!=') continue;
      if (m[1] === '<') hi = Math.min(hi, /[1-9]/.test(m[3]) ? n : n - 1); // <6 and <6.0 stop at 5
      else if (m[1] === '<=') hi = Math.min(hi, n);
      else if (m[1] === '>=' || m[1] === '>') lo = Math.max(lo, n);
      else { lo = Math.max(lo, n); hi = Math.min(hi, n); }
    }
    return lo <= major && major <= hi;
  });
}

/**
 * Does the first version a declaration names start with these numbers (`5.18.2` and `^5.18.0`
 * with [5, 18])? A declaration with no version, or with fewer numbers than asked, cannot say no.
 * @param {string} version as written
 * @param {string[]} parts major, minor and maybe patch
 * @returns {boolean}
 */
function pinnedAt(version, parts) {
  const v = /(?<![\w.])v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version.replace(/^npm:.*@/, ''));
  if (!v) return true;
  return parts.every((n, i) => v[i + 1] === undefined || v[i + 1] === n);
}

/** @type {Map<string, { file: string, fold: RegExp | undefined, decls: Declaration[] }[]>} */
const cache = new Map();

/**
 * Every manifest in the project root and up to three folders below it, with what it declares.
 * @param {string} projectDir
 * @returns {{ file: string, fold: RegExp | undefined, decls: Declaration[] }[]}
 */
function manifests(projectDir) {
  const hit = cache.get(projectDir);
  if (hit) return hit;
  const files = findFiles(projectDir, 3, (n, dir) => MANIFESTS.some((k) => k.test(n, dir)), 50);
  const out = files.map((abs) => {
    const kind = MANIFESTS.find((k) => k.test(path.basename(abs), path.dirname(abs)));
    let text = '';
    try { text = fs.readFileSync(abs, 'utf8').slice(0, 256 * 1024).replace(/^\uFEFF/, ''); } catch { text = ''; }
    return { file: path.relative(projectDir, abs).split(path.sep).join('/'), fold: kind?.fold, decls: kind ? kind.read(text) : [] };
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
  const m = /^dep:(.+)@(\d+)((?:\.\d+){0,2})$/.exec(anchor);
  if (!m) return `anchor ${anchor} is broken: not of the form dep:<package>@<major> (or @<major>.<minor> for a pinned version)`;
  const [, want, major] = m;
  // dep:astro@5.18 holds only while the manifest pins that minor ("while we are pinned to 5.18.2")
  const pinned = m[3] ? [major, ...m[3].slice(1).split('.')] : null;
  const all = manifests(projectDir);
  if (!all.length) return `anchor ${anchor} is broken: no manifest found`;
  /** @type {{ file: string, d: Declaration }[]} */
  let found = [];
  for (const mf of all) {
    const norm = (/** @type {string} */ s) => (mf.fold ? s.toLowerCase().replace(mf.fold, '-') : s.toLowerCase());
    for (const d of mf.decls) {
      const names = [d.name, d.name.replace(/\/v\d+$/, '')].map(norm);
      if (names.includes(norm(want))) found.push({ file: mf.file, d });
    }
  }
  if (!found.length) return `anchor ${anchor} is broken: ${all.slice(0, 3).map((x) => x.file).join(', ')} has no ${want}`;
  // `name = { workspace = true }` takes its version from [workspace.dependencies]: that entry decides
  const own = found.filter((x) => !x.d.inherits);
  if (own.length) found = own;
  // the manifest at the project root decides when it declares the package: a nested app that still
  // has the old major does not keep the rule alive after the root moved on
  const root = found.filter((x) => !x.file.includes('/'));
  if (root.length) found = root;
  for (const { d } of found) {
    if (pinned) {
      if (pinnedAt(d.version, pinned)) return null;
      continue;
    }
    if (d.major !== undefined ? d.major === major : allowsMajor(d.version, Number(major))) return null;
  }
  return `anchor ${anchor} is broken: ${found[0].file} has ${found[0].d.name} ${found[0].d.version}`;
}
