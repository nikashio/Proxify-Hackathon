// @ts-check
// Instruction files: gathering, `nsit lint` and `nsit find`.

import fs from 'node:fs';
import path from 'node:path';
import { loadMemories } from './store.mjs';
import { tokenSet, jaccard, shared, numberKey } from './text.mjs';

/**
 * @typedef {object} InstructionLine
 * @property {string} file   project-relative
 * @property {number} line   1-based
 * @property {string} text   the line as written (trimmed)
 */

/**
 * @typedef {object} InstructionFile
 * @property {string} file       project-relative
 * @property {string[]} lines
 * @property {boolean} memory    a memory store file
 */

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'vendor', '.next', 'coverage', 'target', '.venv', 'venv', '__pycache__', '.cache']);
const MAX_DEPTH = 6;

/**
 * @param {string} projectDir
 * @param {string} abs
 * @returns {string}
 */
function rel(projectDir, abs) {
  return path.relative(projectDir, abs).split(path.sep).join('/');
}

/**
 * CLAUDE.md (root and nested), CLAUDE.local.md and `.claude/rules/**`.
 * @param {string} projectDir
 * @returns {string[]} absolute paths
 */
function instructionPaths(projectDir) {
  /** @type {string[]} */
  const out = [];
  /**
   * @param {string} dir
   * @param {number} depth
   */
  const walk = (dir, depth) => {
    /** @type {fs.Dirent[]} */
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isFile() && (e.name === 'CLAUDE.md' || e.name === 'CLAUDE.local.md')) out.push(path.join(dir, e.name));
    }
    if (depth >= MAX_DEPTH) return;
    for (const e of entries) {
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !(e.name.startsWith('.') && e.name !== '.claude')) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(projectDir, 0);
  const rulesDir = path.join(projectDir, '.claude', 'rules');
  /** @param {string} dir */
  const walkRules = (dir) => {
    /** @type {fs.Dirent[]} */
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkRules(full);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(full);
    }
  };
  walkRules(rulesDir);
  return [...new Set(out)].sort();
}

/**
 * Instruction files plus non-retired memory files.
 * @param {string} projectDir
 * @returns {InstructionFile[]}
 */
export function instructionFiles(projectDir) {
  /** @type {InstructionFile[]} */
  const files = [];
  for (const abs of instructionPaths(projectDir)) {
    try {
      files.push({ file: rel(projectDir, abs), lines: fs.readFileSync(abs, 'utf8').split(/\r?\n/), memory: false });
    } catch { /* unreadable */ }
  }
  for (const m of loadMemories(projectDir)) {
    if (m.status === 'retired') continue;
    try {
      files.push({ file: rel(projectDir, m.file), lines: fs.readFileSync(m.file, 'utf8').split(/\r?\n/), memory: true });
    } catch { /* unreadable */ }
  }
  return files;
}

/**
 * The lines that carry instructions: no headings, frontmatter, code fences, Why: lines.
 * @param {InstructionFile} f
 * @returns {InstructionLine[]}
 */
export function instructionLines(f) {
  /** @type {InstructionLine[]} */
  const out = [];
  let inFence = false;
  let inFrontmatter = f.lines[0]?.trim() === '---';
  f.lines.forEach((raw, i) => {
    const t = raw.trim();
    if (inFrontmatter) {
      if (i > 0 && t === '---') inFrontmatter = false;
      return;
    }
    if (/^(```|~~~)/.test(t)) { inFence = !inFence; return; }
    if (inFence || !t || /^#/.test(t) || /^Why:/i.test(t) || /^<!--/.test(t)) return;
    out.push({ file: f.file, line: i + 1, text: t });
  });
  return out;
}

/**
 * @param {string} text
 * @returns {string}
 */
function stripBullet(text) {
  return text.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s+/, '');
}

const MANAGER = /\b(npm|yarn|pnpm|bun)\b(?![.-]lock)/gi;
const NEGATION_BEFORE = /\b(?:not|never|no|don't|do not|avoid|instead of|rather than|nor|without)\b[^.;,]{0,20}$/i;

/**
 * Package managers a line tells you to use (negated mentions excluded).
 * @param {string} text
 * @returns {string[]}
 */
function managersUsed(text) {
  /** @type {Set<string>} */
  const used = new Set();
  for (const m of text.matchAll(MANAGER)) {
    const before = text.slice(0, m.index ?? 0);
    if (NEGATION_BEFORE.test(before)) continue;
    used.add(m[1].toLowerCase());
  }
  return [...used];
}

/**
 * @param {string} text
 * @returns {{ polarity: 'always' | 'never', rest: Set<string> } | null}
 */
function polarity(text) {
  const m = /\b(always|never|do not|don't)\b(.*)$/i.exec(text);
  if (!m) return null;
  const p = m[1].toLowerCase() === 'always' ? 'always' : 'never';
  const rest = tokenSet(m[2]);
  return rest.size ? { polarity: p, rest } : null;
}

/**
 * `nsit lint` findings, one string per finding.
 * @param {string} projectDir
 * @returns {string[]}
 */
export function lint(projectDir) {
  const files = instructionFiles(projectDir);
  /** @type {string[]} */
  const findings = [];
  for (const f of files) {
    const count = f.lines[f.lines.length - 1] === '' ? f.lines.length - 1 : f.lines.length;
    if (!f.memory && count > 200) findings.push(`${f.file}: too-long: ${count} lines (over 200); split it or move scoped rules into memories`);
  }
  const lines = files.flatMap(instructionLines).map((l) => ({ ...l, body: stripBullet(l.text), set: tokenSet(stripBullet(l.text)) }));
  const where = (/** @type {InstructionLine} */ l) => `${l.file}:${l.line}`;

  // duplicates
  for (let i = 0; i < lines.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = lines[j];
      const b = lines[i];
      const same = a.body.toLowerCase() === b.body.toLowerCase() || (a.set.size >= 4 && b.set.size >= 4 && numberKey(a.body) === numberKey(b.body) && jaccard(a.set, b.set) >= 0.8);
      if (same) {
        findings.push(`${where(b)}: duplicate: same instruction as ${where(a)}: "${b.body.slice(0, 100)}"`);
        break;
      }
    }
  }

  // package manager contradiction
  /** @type {Map<string, InstructionLine>} */
  const firstUse = new Map();
  for (const l of lines) for (const mgr of managersUsed(l.body)) if (!firstUse.has(mgr)) firstUse.set(mgr, l);
  if (firstUse.size > 1) {
    const [[firstMgr, firstLine], ...others] = [...firstUse.entries()];
    for (const [mgr, l] of others) {
      findings.push(`${where(l)}: contradiction: says ${mgr} here but ${firstMgr} at ${where(firstLine)}; pick one package manager`);
    }
  }

  // always X vs never X
  const polar = lines.map((l) => ({ l, p: polarity(l.body) })).filter((x) => x.p);
  for (let i = 0; i < polar.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = polar[j];
      const b = polar[i];
      if (!a.p || !b.p || a.p.polarity === b.p.polarity) continue;
      if (jaccard(a.p.rest, b.p.rest) >= 0.6) {
        findings.push(`${where(b.l)}: contradiction: "${b.l.body.slice(0, 80)}" conflicts with ${where(a.l)}: "${a.l.body.slice(0, 80)}"`);
      }
    }
  }
  return findings;
}

/**
 * `nsit find TEXT`: lines on the same topic (shared stemmed words).
 * @param {string} projectDir
 * @param {string} query
 * @returns {InstructionLine[]}
 */
export function find(projectDir, query) {
  const q = tokenSet(query);
  if (!q.size) return [];
  const need = Math.min(2, q.size);
  /** @type {{ hit: InstructionLine, score: number }[]} */
  const hits = [];
  for (const f of instructionFiles(projectDir)) {
    for (const l of instructionLines(f)) {
      const score = shared(q, tokenSet(l.text));
      if (score >= need) hits.push({ hit: l, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score).map((h) => h.hit);
}
