// @ts-check
// Instruction files: gathering, `nsit lint` and `nsit find`.

import fs from 'node:fs';
import path from 'node:path';
import { loadMemories } from './store.mjs';
import { tokenSet, jaccard, shared, nearDuplicate, sameTopic, escapeRegExp } from './text.mjs';
import { SKIP_DIRS as WALK_SKIP_DIRS, ruleMarkdownFiles } from './walk.mjs';

/** @typedef {import('./types.mjs').Memory} Memory */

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
 * @property {string} [scope]    for a memory: "global" or "scoped"
 */

const SKIP_DIRS = new Set([...WALK_SKIP_DIRS, 'coverage', '.cache']);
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
 * CLAUDE.md (root and nested), CLAUDE.local.md and `.claude/rules/**`. Nested
 * checkouts (folders with their own `.git`) are not entered.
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
      if (!e.isDirectory() || SKIP_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.claude')) continue;
      const child = path.join(dir, e.name);
      // A folder with its own `.git` (a linked worktree under .claude/worktrees, a
      // submodule, a nested clone) is another checkout: it is linted from inside.
      if (fs.existsSync(path.join(child, '.git'))) continue;
      walk(child, depth + 1);
    }
  };
  walk(projectDir, 0);
  out.push(...ruleMarkdownFiles(projectDir));
  return [...new Set(out)].sort();
}

/**
 * Instruction files plus non-retired memory files.
 * @param {string} projectDir
 * @param {Memory[]} [memories]  pre-loaded store (avoids re-reading)
 * @returns {InstructionFile[]}
 */
function instructionFiles(projectDir, memories) {
  /** @type {InstructionFile[]} */
  const files = [];
  for (const abs of instructionPaths(projectDir)) {
    try {
      files.push({ file: rel(projectDir, abs), lines: fs.readFileSync(abs, 'utf8').split(/\r?\n/), memory: false });
    } catch { /* unreadable */ }
  }
  for (const m of memories ?? loadMemories(projectDir)) {
    if (m.status === 'retired') continue;
    try {
      files.push({ file: rel(projectDir, m.file), lines: fs.readFileSync(m.file, 'utf8').split(/\r?\n/), memory: true, scope: m.scope.global ? 'global' : 'scoped' });
    } catch { /* unreadable */ }
  }
  return files;
}

/**
 * The lines that carry instructions: no headings, frontmatter, code fences, Why: lines.
 * @param {InstructionFile} f
 * @returns {InstructionLine[]}
 */
function instructionLines(f) {
  /** @type {InstructionLine[]} */
  const out = [];
  let inFence = false;
  let open = false; // the line before is an instruction this one may continue
  let inFrontmatter = f.lines[0]?.trim() === '---';
  f.lines.forEach((raw, i) => {
    const t = raw.trim();
    if (inFrontmatter) {
      if (i > 0 && t === '---') inFrontmatter = false;
      return;
    }
    if (/^(```|~~~)/.test(t)) { inFence = !inFence; open = false; return; }
    if (inFence || !t || /^#/.test(t) || /^Why:/i.test(t) || /^<!--/.test(t)) { open = false; return; }
    // a hard-wrapped sentence is one instruction: a line that goes on (indented under the line
    // before, or after a line that did not end its sentence) is read with it, so "Don't use yarn"
    // + "or npm: ..." is not taken for a line that says to use npm
    const last = out[out.length - 1];
    const startsBlock = /^(?:[-*+]|\d+[.)])\s+|^[|>]/.test(t);
    if (open && last && !startsBlock && (/^\s{2,}/.test(raw) || !/[.!?:;]\s*$/.test(last.text)) && last.text.length + t.length < 600) {
      last.text += ` ${t}`;
      return;
    }
    out.push({ file: f.file, line: i + 1, text: t });
    open = true;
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

/** Tool families (docs/CONTRACT.md section 2): tools of one family replace each other, other families never conflict. */
const TOOL_FAMILIES = [['npm', 'yarn', 'pnpm', 'bun'], ['pip', 'uv', 'poetry', 'pipenv', 'conda', 'pdm'], ['mvn', 'gradle']];
/** @type {Record<string, string>} */
const TOOL_ALIASES = { maven: 'mvn' };
/** A tool name as a word; a lockfile or config file name (`yarn.lock`, `pnpm-lock.yaml`, `pip.conf`) is not a mention. */
const TOOL_END = String.raw`(?![\w@/-]|[.-]lock|\.\w)`;
const MANAGER = new RegExp(String.raw`(?<![\w@./-])(${[...TOOL_FAMILIES.flat(), ...Object.keys(TOOL_ALIASES)].join('|')})${TOOL_END}`, 'gi');

/**
 * The family of a tool (its list), or null.
 * @param {string} tool
 * @returns {string[] | null}
 */
function familyOf(tool) {
  return TOOL_FAMILIES.find((f) => f.includes(tool)) ?? null;
}
/** After a tool's name: the line reports that it breaks or is not used here, it does not tell you to use it. */
const SYMPTOM_AFTER = /^[^.;!?]{0,48}?\b(?:fails?|failed|failing|breaks?|broke|broken|errors?(?: out)?|crash(?:es|ed)?|hangs?|does(?:n't| not) work|won't work|will not work|(?:is|are) (?:stale|deprecated|forbidden|banned|gone|not (?:used|allowed|supported|installed)))\b/i;

/**
 * @param {string} text
 * @param {number} end index after a tool's name
 * @returns {boolean}
 */
function reportsTrouble(text, end) {
  return SYMPTOM_AFTER.test(text.slice(end).replace(/`/g, ''));
}

const NEGATION_BEFORE = /\b(?:not|never|no|don't|do not|avoid|instead of|rather than|nor|without)\b[^.;,]{0,20}$/i;
/** Right before a tool's name: the line describes what happens when it is run ("so `npm install` inside it rewrites the lockfile", "if you run npm install"), it does not tell you to run it. */
const SCENARIO_BEFORE = /\b(?:so|because|since|if|when|whenever|otherwise|while)\s+(?:(?:you|we|they|someone|anyone|it|claude|an? agent)\s+(?:run|runs|ran|use|uses|used|do|does|did|call|calls|called)\s+|(?:running|using|calling)\s+)?[`'"]?$/i;

/** Right before a tool's name: it names a thing of that tool ("the bun workspace", "our npm registry"), not the tool to use. */
const NAMES_A_THING = /\b(?:the|a|an|our|its|their|this|that)\s+[`'"]?$/i;
/** After one of these words the rest of the line is the reason, not the instruction. */
const REASON_START = /\b(?:because|since|why:|so that)\b/i;

/**
 * Character spans of a line that give a reason: parenthesised asides and everything after "because" / "since".
 * A span that itself says to use something ("(use pnpm)") is not a reason.
 * @param {string} text
 * @returns {[number, number][]}
 */
function reasonSpans(text) {
  /** @type {[number, number][]} */
  const spans = [];
  for (const m of text.matchAll(/\(([^()]*)\)/g)) {
    if (!/^\s*(?:use|run|with|via|prefer|install(?:ed)? with)\b/i.test(m[1])) spans.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  }
  const r = REASON_START.exec(text);
  if (r && r.index > 0) spans.push([r.index, text.length]);
  return spans;
}

/**
 * Tools of any family a line tells you to use (negated mentions excluded).
 * @param {string} text
 * @returns {string[]}
 */
function managersUsed(text) {
  /** @type {Set<string>} */
  const used = new Set();
  // a reason is not an instruction: "(pnpm breaks the bun workspace)", "because the bun workspace ..."
  const reasons = reasonSpans(text);
  for (const m of text.matchAll(MANAGER)) {
    const at = m.index ?? 0;
    const before = text.slice(0, at);
    const name = m[1].toLowerCase();
    if (reasons.some(([a, b]) => at >= a && at < b) || NAMES_A_THING.test(before) && /^\s+[a-z]/i.test(text.slice(at + m[0].length))) continue;
    if (NEGATION_BEFORE.test(before) || SCENARIO_BEFORE.test(before) || reportsTrouble(text, at + m[0].length)) continue;
    if (name === 'pip' && /\buv\s+$/i.test(before)) continue; // `uv pip install` names uv
    used.add(TOOL_ALIASES[name] ?? name);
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
 * One text says always what the other says never, in nearly the same words
 * ("do not run gem push" against "always run gem push after tagging").
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function polarConflict(a, b) {
  const pa = polarity(a);
  const pb = polarity(b);
  return !!pa && !!pb && pa.polarity !== pb.polarity && sameWords(pa.rest, pb.rest);
}

/**
 * Two word sets say the same thing: most words shared, or the shorter one (two words or more)
 * wholly inside the longer ("use tabs for indentation" in "use tabs for indentation, use 4 spaces").
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {boolean}
 */
function sameWords(a, b) {
  if (jaccard(a, b) >= 0.6) return true;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  return small.size >= 2 && [...small].every((w) => big.has(w));
}

// ---- replacement conflicts ("use X, not Y") ------------------------------------

/**
 * @typedef {object} Replacement
 * @property {string} use     the tool/command the memory says to use (lowercase)
 * @property {string} avoid   the one it replaces (lowercase)
 */

const LEAD_VERBS = new Set(['use', 'uses', 'using', 'run', 'runs', 'with', 'via', 'call', 'always', 'prefer', 'now', 'only', 'the', 'a', 'an', 'and', 'but', 'so', 'it', 'we', 'this', 'repo', 'project']);
const WORD = /[A-Za-z0-9@][\w@./-]*/g;

/**
 * Words of a short phrase, backticks dropped, lead verbs skipped.
 * @param {string} phrase
 * @returns {string[]}
 */
function phraseWords(phrase) {
  phrase = phrase.split(/\b(?:because|since|as|so|for|when|if|which|that|unless|until|after|before)\b/i)[0];
  return (phrase.replace(/`/g, ' ').match(WORD) ?? []).map((w) => w.toLowerCase().replace(/[.]+$/, '')).filter((w) => w && !LEAD_VERBS.has(w));
}

/**
 * The differing head words of two phrases ("yarn install" vs "npm install" -> yarn, npm).
 * @param {string[]} useWords
 * @param {string[]} avoidWords
 * @returns {Replacement | null}
 */
function diffPair(useWords, avoidWords) {
  const use = useWords.find((w) => !avoidWords.includes(w));
  const avoid = avoidWords.find((w) => !useWords.includes(w));
  if (!use || !avoid || use.length < 2 || avoid.length < 2 || /^\d+$/.test(avoid)) return null;
  return { use, avoid };
}

/**
 * Replacements stated in a memory: "use X, not Y", "X instead of Y", "X rather than Y",
 * "switched/moved/migrated from Y to X", "replaced Y with X", and a single package
 * manager named positively (it replaces the others).
 * @param {string} rule
 * @returns {Replacement[]}
 */
function replacements(rule) {
  /** @type {Replacement[]} */
  const out = [];
  for (const clause of rule.split(/[.;:!?\n]+/)) {
    // "not"/"never" right after an auxiliary ("do not run", "must never deploy") negates a verb: no pair
    const neg = /(?<!\b(?:do|does|did|must|should|shall|will|would|can|could|may|might|need|is|are|was|were|am|be|has|have|had)\s*),?\s+(?:not|never|instead of|rather than)\s+/i.exec(clause);
    if (neg) {
      let left = clause.slice(0, neg.index).split(/,/).pop() ?? '';
      const lead = [...left.matchAll(/\b(?:use|uses|using|run|runs|with|via|prefer)\s+/gi)].pop();
      if (lead) left = left.slice((lead.index ?? 0) + lead[0].length);
      const right = clause.slice(neg.index + neg[0].length).split(/,/)[0];
      const prepositional = /^\s*(?:from|in|on|at|to|into|by|for|over|under|inside|outside)\b/i.test(right);
      const pair = prepositional ? null : diffPair(phraseWords(left).slice(lead ? 0 : -2, lead ? 3 : undefined), phraseWords(right).slice(0, 3));
      if (pair) out.push(pair);
    }
    const from = /\b(?:switch(?:ed)?|mov(?:e|ed)|migrat(?:e|ed)|chang(?:e|ed)|went)\s+from\s+(.+?)\s+to\s+(.+)$/i.exec(clause);
    if (from) {
      const pair = diffPair(phraseWords(from[2]).slice(0, 3), phraseWords(from[1]).slice(-3));
      if (pair) out.push(pair);
    }
    const repl = /\breplac(?:e|ed|es)\s+(.+?)\s+with\s+(.+)$/i.exec(clause);
    if (repl) {
      const pair = diffPair(phraseWords(repl[2]).slice(0, 3), phraseWords(repl[1]).slice(-3));
      if (pair) out.push(pair);
    }
  }
  const managers = managersUsed(rule);
  for (const family of TOOL_FAMILIES) {
    const named = managers.filter((t) => family.includes(t));
    if (named.length === 1) for (const other of family) if (other !== named[0]) out.push({ use: named[0], avoid: other });
  }
  const seen = new Set();
  return out.filter((r) => (seen.has(`${r.use}>${r.avoid}`) ? false : (seen.add(`${r.use}>${r.avoid}`), true)));
}

/**
 * Does an instruction line tell the reader to use `tool` (in backticks, or "use/run/with tool"),
 * without negating it?
 * @param {string} text
 * @param {string} tool
 * @returns {boolean}
 */
function tellsToUse(text, tool) {
  const t = escapeRegExp(tool);
  const uvPip = tool === 'pip' ? String.raw`(?<!\buv\s)` : '';
  const word = new RegExp(`${uvPip}(?<![\\w@./-])${t}${TOOL_END}`, 'i');
  const inTicks = (text.match(/`[^`]+`/g) ?? []).some((span) => word.test(span));
  const phrase = new RegExp(`\\b(?:use|uses|using|run|runs|with|via|install(?:ed)? with|prefer)\\s+(?:the\\s+)?${t}${TOOL_END}`, 'i');
  const m = phrase.exec(text) ?? (inTicks ? word.exec(text) : null);
  if (!m) return false;
  return !NEGATION_BEFORE.test(text.slice(0, m.index)) && !SCENARIO_BEFORE.test(text.slice(0, m.index)) && !reportsTrouble(text, m.index + m[0].length);
}

/**
 * Does `line` prescribe an avoided tool from `reps` without naming its replacement?
 * @param {{ use: string, avoid: string }[]} reps
 * @param {string} line
 * @returns {boolean}
 */
function conflictsWithReps(reps, line) {
  return reps.some((r) => {
    // a line that also tells you to use the new tool is fine; one that only names it ("use pnpm, never npm") is the opposite
    return !tellsToUse(line, r.use) && tellsToUse(line, r.avoid);
  });
}

/**
 * Instruction-file lines (not memories) that contradict a memory's rule text.
 * @param {string} projectDir
 * @param {string} rule
 * @returns {InstructionLine[]}
 */
export function conflictsFor(projectDir, rule) {
  const reps = replacements(rule);
  if (!reps.length) return [];
  /** @type {InstructionLine[]} */
  const hits = [];
  for (const f of instructionFiles(projectDir)) {
    if (f.memory) continue;
    for (const l of instructionLines(f)) {
      if (conflictsWithReps(reps, l.text)) hits.push(l);
    }
  }
  return hits;
}

/**
 * Does a line contradict a memory rule as a replacement conflict ("use X, not Y"
 * in the rule, Y prescribed by the line without naming X)?
 * @param {string} rule
 * @param {string} line
 * @returns {boolean}
 */
export function replacementConflict(rule, line) {
  return conflictsWithReps(replacements(rule), line);
}

/**
 * Tools a text says not to use: "never use X", "don't use X", "stop using X", "avoid X".
 * @param {string} text
 * @returns {Set<string>}
 */
function avoidedTools(text) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of text.matchAll(/\b(?:never|don'?t|do not|stop|avoid|no longer)\s+(?:use\s+|using\s+|run\s+|running\s+)?`?([A-Za-z0-9@][\w@./-]*)`?/gi)) {
    out.add(m[1].toLowerCase().replace(/[.]+$/, ''));
  }
  return out;
}

/**
 * A text contradicts a replacement rule: it flips a stated pair ("use npm instead of
 * yarn" against "use yarn, not npm", where both name both tools), says not to use the
 * tool the rule prescribes ("never use postgres" against "use postgres, not sqlite"),
 * or is a replacement conflict either way.
 * @param {string} rule
 * @param {string} text
 * @returns {boolean}
 */
export function contradicts(rule, text) {
  const reps = replacements(rule);
  const said = replacements(text);
  if (reps.some((r) => said.some((p) => p.use === r.avoid || p.avoid === r.use))) return true;
  const avoided = avoidedTools(text);
  if (reps.some((r) => avoided.has(r.use))) return true;
  return conflictsWithReps(reps, text) || conflictsWithReps(said, rule);
}

/** @typedef {InstructionLine & { scope?: string }} ScopedLine */

/**
 * Pairs that are never contradictions: the root CLAUDE.md against a nested one
 * (a scoped override), a global memory against a narrower one, and two halves of one line.
 * @param {ScopedLine} a
 * @param {ScopedLine} b
 * @returns {boolean}
 */
function exempt(a, b) {
  if (a.file === b.file && a.line === b.line) return true;
  const root = (/** @type {string} */ f) => f === 'CLAUDE.md' || f === 'CLAUDE.local.md';
  const nested = (/** @type {string} */ f) => /\/CLAUDE(?:\.local)?\.md$/.test(f);
  if ((root(a.file) && nested(b.file)) || (root(b.file) && nested(a.file))) return true;
  if (a.scope && b.scope && (a.scope === 'global') !== (b.scope === 'global')) return true;
  return false;
}

/**
 * `nsit lint` findings, one string per finding.
 * @param {string} projectDir
 * @returns {string[]}
 */
export function lint(projectDir) {
  const allMemories = loadMemories(projectDir);
  const files = instructionFiles(projectDir, allMemories);
  /** @type {string[]} */
  const findings = [];
  for (const f of files) {
    const count = f.lines[f.lines.length - 1] === '' ? f.lines.length - 1 : f.lines.length;
    if (!f.memory && count > 200) findings.push(`${f.file}: too-long: ${count} lines (over 200); split it or move scoped rules into memories`);
  }
  const parsed = files.map((f) => ({ f, items: instructionLines(f) }));
  const lines = parsed.flatMap(({ f, items }) => items.map((l) => ({ ...l, scope: f.scope, memory: f.memory, body: stripBullet(l.text) })));
  const docLines = parsed.filter(({ f }) => !f.memory).flatMap(({ items }) => items);
  const where = (/** @type {InstructionLine} */ l) => `${l.file}:${l.line}`;

  // duplicates
  for (let i = 0; i < lines.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = lines[j];
      const b = lines[i];
      // a memory that says what a CLAUDE.md or rules line says is the line edited in place and the
      // memory saved, as the skill asks: not a duplicate. Two lines of the instruction files, or two memories, are.
      if (a.memory !== b.memory) continue;
      const same = nearDuplicate(a.body, b.body) && !replacementConflict(a.body, b.body) && !replacementConflict(b.body, a.body);
      if (same) {
        findings.push(`${where(b)}: duplicate: same instruction as ${where(a)}: "${b.body.slice(0, 100)}"`);
        break;
      }
    }
  }

  // package manager contradiction (a nested CLAUDE.md is a scoped override, not a contradiction)
  /** @type {{ mgr: string, l: ScopedLine }[]} */
  const uses = [];
  for (const l of lines) {
    const mine = managersUsed(l.body);
    for (const mgr of mine) {
      const other = uses.find((u) => u.mgr !== mgr && familyOf(u.mgr) === familyOf(mgr) && !mine.includes(u.mgr) && !exempt(u.l, l));
      if (other) {
        findings.push(`${where(l)}: contradiction: says ${mgr} here but ${other.mgr} at ${where(other.l)}; pick one package manager`);
        break;
      }
    }
    for (const mgr of mine) uses.push({ mgr, l });
  }

  // two active memories that replace each other's tool (a global and a narrower one is an override)
  const active = allMemories.filter((m) => m.status === 'active');
  for (let i = 0; i < active.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = active[j];
      const b = active[i];
      if (Boolean(a.scope.global) !== Boolean(b.scope.global)) continue;
      if (replacementConflict(a.rule, b.rule) || replacementConflict(b.rule, a.rule)) {
        findings.push(`${rel(projectDir, b.file)}: contradiction: conflicts with memory ${a.id} ("${a.rule.replace(/\s+/g, ' ').slice(0, 80)}")`);
      }
    }
  }

  // two active memories about the same thing in different words (a restated or reversed rule),
  // unless one was saved next to the other on purpose (--keep-both)
  for (let i = 0; i < active.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = active[j];
      const b = active[i];
      if (a.kind === 'lesson' || b.kind === 'lesson') continue;
      const onPurpose = (b.beside ?? '').split(',').includes(a.id) || (a.beside ?? '').split(',').includes(b.id);
      if (onPurpose || !sameTopic(a.rule, b.rule) || replacementConflict(a.rule, b.rule) || replacementConflict(b.rule, a.rule)) continue;
      findings.push(`${rel(projectDir, b.file)}: same topic as memory ${a.id} ("${a.rule.replace(/\s+/g, ' ').slice(0, 80)}"); if one replaces the other, save it again with --supersedes, else --keep-both`);
    }
  }

  // active memories that replace a tool an instruction line still prescribes
  for (const m of active) {
    const reps = replacements(m.rule);
    if (!reps.length) continue;
    for (const l of docLines) {
      if (conflictsWithReps(reps, l.text)) {
        findings.push(`${where(l)}: contradiction: conflicts with memory ${m.id} ("${m.rule.replace(/\s+/g, ' ').slice(0, 80)}"); replace this line`);
      }
    }
  }

  // always X vs never X
  const polar = lines.map((l) => ({ l, p: polarity(l.body) })).filter((x) => x.p);
  for (let i = 0; i < polar.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = polar[j];
      const b = polar[i];
      if (!a.p || !b.p || a.p.polarity === b.p.polarity || exempt(a.l, b.l)) continue;
      if (sameWords(a.p.rest, b.p.rest)) {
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
