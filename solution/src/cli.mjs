// @ts-check
// nsit command line: argument parsing and the subcommand table.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runContext } from './context.mjs';
import { loadMemories, createMemory, updateMemory, newId, today, ensureLocalExcluded, ignoredBy, asGuard, formatMemory, KINDS, addStrike, totalStrikes, guardMode } from './store.mjs';
import { findSecrets, redact } from './secrets.mjs';
import { nearDuplicate, sameTopic, looksLikeProgress, clip, relatedScore, negatedRestatement } from './text.mjs';
import { Journal, readHistory, HISTORY_TYPES, tag } from './history.mjs';
import { safeRegExp, nestedRepeat, bashGuardMatches, runsItsInstead, timedTest } from './match.mjs';
import { findFiles, SKIP_DIRS } from './walk.mjs';
import { runCheck, waitingBranch, untilMet, branchBase, brokenAnchor } from './check.mjs';
import { brokenDep } from './deps.mjs';
import { lint, find, conflictsFor, replacementConflict, contradicts, polarConflict } from './lint.mjs';
import { inferWatchGuard, fileGuardPath, codeNotPath } from './rules-guard.mjs';
import { pendingProposals, PROPOSAL_ID } from './proposals.mjs';

/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {import('./types.mjs').Memory} Memory */
/** @typedef {import('./types.mjs').MemoryKind} MemoryKind */
/** @typedef {import('./types.mjs').Scope} Scope */
/** @typedef {import('./types.mjs').Until} Until */
/** @typedef {import('./types.mjs').JsonValue} JsonValue */
/** @typedef {import('./types.mjs').HistoryEntry} HistoryEntry */
/** @typedef {import('./types.mjs').HistoryType} HistoryType */

/** A --who that names nobody: the caller had no name to give. */
const PLACEHOLDER_WHO = /^\s*(?:the\s+)?(?:user|me|human|you|someone|somebody|unknown|n\/?a|none|-+)\s*$/i;

/**
 * The --who to save: as given, or, when it names nobody ("user"), the repository's
 * `git config user.name`. A read-only git call; with no name set it is the value as given.
 * A missing --who stays missing (refused): the caller is asked who said it, not told.
 * @param {string | undefined} who
 * @param {string} projectDir
 * @returns {string | undefined}
 */
function whoOrGitName(who, projectDir) {
  if (!who || who === 'true' || !PLACEHOLDER_WHO.test(who)) return who;
  try {
    const r = spawnSync('git', ['config', 'user.name'], { cwd: projectDir, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    const name = r.status === 0 ? (r.stdout ?? '').trim() : '';
    return name && name.length <= 100 && !/[\n\r]/.test(name) ? name : who;
  } catch {
    return who;
  }
}

/**
 * @typedef {object} ParsedArgs
 * @property {string} command
 * @property {string[]} positionals
 * @property {Record<string, string[]>} flags  every value given for a flag, in order; boolean flags get "true"
 * @property {string[]} errors   unknown flags, missing values
 * @property {boolean} help      --help or -h was given
 */

/**
 * @typedef {object} Subcommand
 * @property {string} usage
 * @property {string[]} booleans   flags that take no value
 * @property {string[]} values     flags that take a value
 * @property {Record<string, string>} [aliases]  accepted spellings mapped to the canonical flag
 * @property {(args: ParsedArgs, ctx: RunContext) => number | Promise<number>} run  returns the exit code
 */

/** Printed above instruction lines a new memory contradicts. */
const CONFLICT_HEADING = 'These instruction lines now contradict this memory. Replace each one in place now with the Edit tool (do not append a second line, do not ask), keeping the file short:';

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_USAGE = 2;
const EXIT_REFUSED = 3;

/** @param {string} s */
const out = (s) => process.stdout.write(s.endsWith('\n') ? s : s + '\n');
/** @param {string} s */
const err = (s) => process.stderr.write(s.endsWith('\n') ? s : s + '\n');

/**
 * Last value of a flag, or undefined.
 * @param {ParsedArgs} args
 * @param {string} name
 * @returns {string | undefined}
 */
function flag(args, name) {
  const v = args.flags[name];
  return v && v.length ? v[v.length - 1] : undefined;
}

/**
 * Every value of a repeatable list flag, each split on commas.
 * @param {ParsedArgs} args
 * @param {string} name
 * @returns {string[]}
 */
function listFlag(args, name) {
  return (args.flags[name] ?? []).flatMap((v) => v.split(',')).map((s) => s.trim()).filter((s) => s && s !== 'true');
}

/**
 * @param {ParsedArgs} args
 * @returns {boolean}
 */
const wantsJson = (args) => flag(args, 'json') === 'true';

/**
 * @param {string} msg
 * @returns {number}
 */
function usageError(msg) {
  err(`nsit: ${msg}`);
  return EXIT_USAGE;
}

/** History of the running command (set by main); null outside main. */
/** @type {Journal | null} */
let journal = null;

/**
 * Record a history entry for the running command. Never throws.
 * @param {HistoryType} type
 * @param {string[]} [ids]
 * @param {string} [detail]
 * @returns {void}
 */
function record(type, ids, detail) {
  try { journal?.log(type, ids, detail); } catch { /* history is best effort */ }
}

/**
 * @param {string} msg
 * @param {string} [why] reason class for the history (no text from the arguments), e.g. "duplicate"
 * @param {string[]} [ids]
 * @returns {number}
 */
function refuse(msg, why, ids) {
  err(`nsit: refused: ${msg}`);
  if (why) record('refused', ids, why);
  return EXIT_REFUSED;
}

/**
 * @param {string} raw
 * @returns {JsonValue | undefined}
 */
function parseJson(raw) {
  try {
    return /** @type {JsonValue} */ (JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * @param {RunContext} ctx
 * @param {string} id
 * @returns {Memory | undefined}
 */
function byId(ctx, id) {
  return loadMemories(ctx.projectDir).find((m) => m.id === id);
}

/**
 * @param {Scope} scope
 * @returns {string}
 */
function scopeSummary(scope) {
  if (scope.global) return 'global';
  const parts = [];
  if (scope.paths) parts.push(`paths ${scope.paths.join(',')}`);
  if (scope.commands) parts.push(`commands ${scope.commands.join(',')}`);
  if (scope.prompts) parts.push(`prompts ${scope.prompts.join(',')}`);
  return parts.join('; ');
}

/**
 * Memory as plain JSON (no derived absolute path).
 * @param {RunContext} ctx
 * @param {Memory} m
 * @returns {Record<string, unknown>}
 */
function memoryJson(ctx, m) {
  const { file, extra, ...rest } = m;
  void extra;
  const json = { ...rest, strikes: totalStrikes(m), file: path.relative(ctx.projectDir, file).split(path.sep).join('/') };
  if (m.guard) json.guard = { ...m.guard, mode: guardMode(m) ?? m.guard.mode }; // the mode in force, strikes included
  return json;
}

/** Words that say a rule is limited to one place. */
const ONLY_HERE = /\b(?:only (?:in|within|inside|under)|only appl(?:y|ies) to|appl(?:y|ies) only to|for files (?:in|under))\b/i;
/** A path-like token. */
const PATH_TOKEN = /(?:\.{0,2}\/)?[\w.-]+(?:\/[\w.*-]+)*\/?/;

/**
 * The caller's folder relative to the project, `/`-separated; '' at the project root or outside it.
 * Both sides are resolved through symlinks, as the shell's cwd is.
 * @param {string} projectDir
 * @returns {string}
 */
function callerFolder(projectDir) {
  let rel = '';
  try {
    rel = path.relative(fs.realpathSync(projectDir), fs.realpathSync(process.cwd()));
  } catch {
    return '';
  }
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? '' : rel.split(path.sep).join('/');
}

/**
 * A --paths glob given from the subfolder `sub`, made project-relative the way a git pathspec
 * is read: relative to the caller's folder, unless its leading literal folder exists only at
 * the project root (a root-relative path copied from an injected memory line), then as given.
 * @param {string} projectDir
 * @param {string} sub
 * @param {string} glob
 * @returns {string}
 */
function rebaseGlob(projectDir, sub, glob) {
  const g = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!sub || g.startsWith('/')) return glob;
  const lead = g.split('/')[0];
  if (lead && lead !== '.' && lead !== '..' && !/[*?[{]/.test(lead)
    && !fs.existsSync(path.join(projectDir, sub, lead)) && fs.existsSync(path.join(projectDir, lead))) return glob;
  const joined = path.posix.normalize(`${sub}/${g}`);
  return joined.startsWith('..') ? glob : joined;
}

/**
 * An existing project path for a path-like token, or null: relative to the caller's folder
 * `sub` first, then to the project root. Returned project-relative.
 * @param {string} projectDir
 * @param {string} token
 * @param {string} [sub]
 * @returns {string | null}
 */
function existingPath(projectDir, token, sub = '') {
  const cleaned = token.replace(/^\.\//, '').replace(/\/\*\*?$|\/\*\*\/.*$/, '').replace(/[/.]+$/, '');
  if (!cleaned || cleaned.startsWith('..') || /[*]/.test(cleaned)) return null;
  try {
    if (sub && fs.existsSync(path.join(projectDir, sub, cleaned))) return `${sub}/${cleaned}`;
    return fs.existsSync(path.join(projectDir, cleaned)) ? cleaned : null;
  } catch {
    return null;
  }
}

/**
 * Does the rule text restrict itself to a place? Returns the reason and the place, or null.
 * A bare mention of a path is not a restriction.
 * @param {string} projectDir
 * @param {string} rule
 * @param {string} [sub] the caller's folder, where a place is looked up first
 * @returns {{ reason: string, place: string | null } | null}
 */
function restriction(projectDir, rule, sub = '') {
  const lead = new RegExp(`^\\s*(?:in|under|for|within|inside)\\s+(${PATH_TOKEN.source})\\s*[,:]`, 'i').exec(rule);
  if (lead) {
    const place = existingPath(projectDir, lead[1], sub);
    if (place) return { reason: `opens with "${lead[0].trim()}"`, place };
  }
  const under = new RegExp(`\\beverything (?:under|in|inside)\\s+(${PATH_TOKEN.source})`, 'i').exec(rule);
  if (under) {
    const place = existingPath(projectDir, under[1], sub);
    if (place) return { reason: `says "${under[0].trim()}"`, place };
  }
  const only = ONLY_HERE.exec(rule);
  if (only) {
    const after = new RegExp(`^\\s*(${PATH_TOKEN.source})`).exec(rule.slice((only.index ?? 0) + only[0].length));
    return { reason: `says "${only[0]}"`, place: after ? existingPath(projectDir, after[1], sub) : null };
  }
  return null;
}

/**
 * A glob suggestion for the refusal message.
 * @param {string} projectDir
 * @param {string | null} place
 * @returns {string}
 */
function globFor(projectDir, place) {
  if (!place) return 'src/area/**';
  try {
    return fs.statSync(path.join(projectDir, place)).isDirectory() ? `${place}/**` : place;
  } catch {
    return place;
  }
}

/**
 * Two scopes overlap: both global, or a shared path glob, command regex or prompt keyword.
 * @param {Scope} a
 * @param {Scope} b
 * @returns {boolean}
 */
function scopesOverlap(a, b) {
  if (a.global && b.global) return true;
  /** @param {string[] | undefined} x @param {string[] | undefined} y */
  const share = (x, y) => (x ?? []).some((v) => (y ?? []).includes(v));
  return share(a.paths, b.paths) || share(a.commands, b.commands) || share((a.prompts ?? []).map((p) => p.toLowerCase()), (b.prompts ?? []).map((p) => p.toLowerCase()));
}

/** @type {Subcommand['run']} */
function cmdRemember(args, ctx) {
  const kind = flag(args, 'kind');
  const rule = flag(args, 'rule');
  const why = flag(args, 'why');
  const who = whoOrGitName(flag(args, 'who'), ctx.projectDir);
  const source = flag(args, 'source');
  // one message names everything that is missing: a caller told about one flag per try fails four times in a row
  const badKind = !kind || !KINDS.includes(/** @type {MemoryKind} */ (kind));
  const lacks = [badKind ? '--kind' : '', !rule || rule === 'true' ? '--rule' : '', !why || why === 'true' ? '--why' : '', !who || who === 'true' ? '--who' : ''].filter(Boolean);
  const whole = lacks.length > 1 ? `. Missing here: ${lacks.join(', ')}. The whole call: nsit remember --kind rule --rule "<the rule>" --why "<the reason>" --who "<who said it>"` : '';
  if (badKind) return usageError(`--kind must be one of ${KINDS.join(', ')}${whole}`);
  if (!rule || rule === 'true') return usageError(`--rule TEXT is required${whole}`);
  if (!why || why === 'true') return refuse(`--why is required: say the reason behind the rule${whole}`, 'missing why');
  if (!who || who === 'true') return refuse('--who is required: say who said or decided it', 'missing who');
  if (rule.trim().length > 400) return refuse('--rule is longer than 400 characters: shorten it to one or two sentences', 'rule too long');
  if (why.trim().length > 300) return refuse('--why is longer than 300 characters: shorten it to one or two sentences', 'why too long');

  const paths = listFlag(args, 'paths');
  const commands = listFlag(args, 'commands');
  const prompts = listFlag(args, 'prompts');
  const anchors = listFlag(args, 'anchors');
  let confirmedGlobal = false;
  const scopeRaw = flag(args, 'scope');
  if (scopeRaw !== undefined) {
    const t = scopeRaw.trim();
    if (t.startsWith('{')) {
      const v = parseJson(t);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return usageError('--scope JSON must be an object like {"paths":["src/checkout/**"]}');
      if (v.global === true) confirmedGlobal = true;
      for (const [key, list] of /** @type {[string, string[]][]} */ ([['paths', paths], ['commands', commands], ['prompts', prompts]])) {
        const raw = v[key];
        const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
        for (const x of items) if (typeof x === 'string' && x.trim()) list.push(x.trim());
      }
    } else if (/^global$/i.test(t)) confirmedGlobal = true;
    else paths.push(...t.split(',').map((x) => x.trim()).filter(Boolean));
  }
  // paths given from a subfolder of the project are read relative to it, and stored project-relative
  const sub = callerFolder(ctx.projectDir);
  const givenPaths = paths.join(',');
  paths.splice(0, paths.length, ...paths.map((p) => rebaseGlob(ctx.projectDir, sub, p)));
  const rebased = paths.join(',') !== givenPaths;

  const verifyRaw = flag(args, 'verify');
  const verify = verifyRaw && verifyRaw !== 'true' ? verifyRaw.trim() : '';

  // secrets: never echo the value
  for (const [name, value] of /** @type {[string, string][]} */ ([['rule', rule], ['why', why], ['who', who], ['source', source ?? ''], ['anchors', anchors.join(' ')], ['until', flag(args, 'until') ?? ''], ['guard', flag(args, 'guard') ?? ''], ['verify', verify],
    ...paths.map((v) => ['paths', v]), ...commands.map((v) => ['commands', v]), ...prompts.map((v) => ['prompts', v])])) {
    const hits = findSecrets(value, ctx.projectDir);
    if (hits.length) return refuse(`--${name} holds a secret (${hits[0].kind}). Record where it lives (for example the env variable name), never the value.`, `secret (${hits[0].kind}) in --${name}`);
  }

  for (const c of commands) if (!safeRegExp(c)) return usageError(`--commands: invalid regex "${c}"`);
  for (const c of commands) if (nestedRepeat(c)) return usageError(`--commands "${c}": the pattern repeats a group that holds a repeat, so it can take too long to match; simplify it`);

  /** @type {Until | undefined} */
  let until;
  const untilRaw = flag(args, 'until');
  if (untilRaw) {
    const v = parseJson(untilRaw);
    const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
    const allowed = ['date', 'fileAbsent', 'fileExists', 'gitTag', 'gitBranchMerged', 'note'];
    if (!v || typeof v !== 'object' || Array.isArray(v) || keys.length !== 1 || !allowed.includes(keys[0]) || typeof v[keys[0]] !== 'string') {
      return usageError(`--until must be JSON with exactly one of ${allowed.join(', ')}, e.g. {"gitTag":"v2.0"}`);
    }
    if (keys[0] === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v.date))) return usageError('--until date must be YYYY-MM-DD');
    if ((keys[0] === 'gitTag' || keys[0] === 'gitBranchMerged') && String(v[keys[0]]).startsWith('-')) return usageError(`--until ${keys[0]} must not start with "-"`);
    until = /** @type {Until} */ ({ [keys[0]]: String(v[keys[0]]) });
    const base = until.gitBranchMerged ? branchBase(ctx.projectDir, until.gitBranchMerged) : undefined;
    if (base) until.base = base;
    const met = untilMet(until, ctx.projectDir);
    if (met) return refuse(`the end condition is already met (${met.replace(/^until met: /, '')}), so the memory would retire at once. Leave out --until, or give one that is not met yet.`, 'until already met');
  }

  // anchors: a path given from a subfolder is stored project-relative; one that is broken already is refused
  for (let i = 0; sub && i < anchors.length; i++) {
    if (anchors[i].startsWith('dep:')) continue;
    const hash = anchors[i].indexOf('#');
    const rel = hash === -1 ? anchors[i] : anchors[i].slice(0, hash);
    if (fs.existsSync(path.join(ctx.projectDir, rel))) continue;
    const found = existingPath(ctx.projectDir, rel, sub);
    if (found) anchors[i] = found + (hash === -1 ? '' : anchors[i].slice(hash));
  }
  for (const anchor of anchors) {
    if (!brokenAnchor([anchor], ctx.projectDir)) continue;
    const isDep = anchor.startsWith('dep:');
    const hash = anchor.indexOf('#');
    const rel = hash === -1 ? anchor : anchor.slice(0, hash);
    const what = isDep ? (brokenDep(anchor, ctx.projectDir) ?? '').replace(/^anchor \S+ is broken: /, '')
      : rel && fs.existsSync(path.join(ctx.projectDir, rel)) ? `${rel} does not contain ${anchor.slice(hash + 1)}`
        : `no file ${rel || '(empty path)'} in this project`;
    const hint = !isDep && hash === -1 && !/[/.]/.test(anchor) ? ' A symbol needs its file: path#symbol.' : '';
    return refuse(`--anchors ${anchor} is already broken (${what}), so the memory would be marked stale at once. An anchor is a project-relative path, path#symbol or dep:<package>@<major>.${hint} Fix it or leave out --anchors.`, 'anchor already broken');
  }

  // a rule that names a file git tracks is anchored to it, so a rename or a delete marks the rule
  // stale instead of leaving it to mislead ("all error rendering lives in ErrorMiddleware.php")
  // and a rule that states a package with its version ("we are on next 16", "astro is pinned at
  // 5.18.2") is anchored to that version, so a bump marks it stale
  const auto = !anchors.length && kind !== 'lesson';
  const autoAnchors = auto ? namedTrackedFiles(rule, ctx.projectDir) : [];
  const autoDeps = auto ? namedDeps(rule, ctx.projectDir) : [];
  anchors.push(...autoAnchors, ...autoDeps);

  const guardRaw = flag(args, 'guard');
  const guardJson = guardRaw ? parseJson(guardRaw) : undefined;
  let guard = guardRaw ? asGuard(guardJson) : undefined;
  let guardMoved = '';
  if (guardRaw && !guard) return usageError('--guard must be JSON like {"tool":"Bash","pattern":"regex","mode":"watch","instead":"..."} with tool Bash, Edit or Write');
  if (guardJson && typeof guardJson === 'object' && !Array.isArray(guardJson) && guardJson.mode !== undefined && guardJson.mode !== 'watch' && guardJson.mode !== 'block') {
    return usageError('--guard mode must be watch or block');
  }
  if (guard && !safeRegExp(guard.pattern)) return usageError(`--guard pattern is not a valid regex`);
  if (guard && !guard.instead.trim()) return refuse('--guard needs a non-empty "instead": a block must say what to do instead', 'guard without instead');
  if (guard && nestedRepeat(guard.pattern)) return usageError('--guard pattern repeats a group that holds a repeat, so it can take too long to match; simplify it');
  if (guard && guard.tool === 'Bash') {
    const spans = [...guard.instead.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    // "use go test -race ./...": the command after the leading verb is what will be run
    const bare = guard.instead.replace(/^\s*(?:please\s+)?(?:always\s+)?(?:use|run|try|prefer|call)\s+/i, '');
    const told = spans.length ? spans : bare !== guard.instead ? [guard.instead, bare] : [guard.instead];
    if (told.some((cmd) => bashGuardMatches(guard.pattern, cmd) && !runsItsInstead(guard, cmd))) {
      return refuse('the guard would block its own instead: change the pattern or the instead so the suggested command can run', 'guard blocks its own instead');
    }
  }
  if (guard && guard.tool === 'Bash') {
    // the code that must not be written was saved as a command pattern (`console\.log` on a Bash
    // guard): that fires on a shell command holding the text, never on the edit that adds it.
    // When the rule itself bans writing that code in a place, the guard becomes that file guard.
    const meant = inferWatchGuard(rule, { paths }, ctx.projectDir);
    if (meant?.content && safeRegExp(meant.content) && new RegExp(meant.content).test(guard.pattern.replace(/\\(.)/g, '$1'))) {
      guardMoved = guard.pattern;
      guard = { ...meant, mode: guard.mode, instead: guard.instead };
    }
  }
  if (guard && !guardMoved && guardJson && typeof guardJson === 'object' && !Array.isArray(guardJson) && 'content' in guardJson) {
    if (guard.tool === 'Bash') return usageError('--guard content is for an Edit or Write guard (it tests the text written into a file); a Bash guard tests the command with pattern');
    if (!guard.content || !safeRegExp(guard.content) || nestedRepeat(guard.content)) return usageError('--guard content must be a regex that is quick to match, e.g. "console\\.log"');
  }
  if (guard && !guardMoved && guard.tool !== 'Bash' && !guard.content) {
    // a file guard tests the path of the file being changed, never what is written into it: one
    // that matches most of the project blocks ordinary work (a model wrote `\.(js|ts)$` for "don't use module X")
    const files = findFiles(ctx.projectDir, 6, () => true, 2000, (name) => !SKIP_DIRS.has(name) && name !== 'coverage' && name !== '.claude');
    const rels = files.map((f) => path.relative(ctx.projectDir, f).split(path.sep).join('/'));
    const pattern = guard.pattern;
    const hit = rels.filter((r) => timedTest(pattern, r)).length;
    if (hit === 0 && codeNotPath(pattern)) {
      // the code that must not be written was put where the path belongs (`console\.log` as the
      // pattern of an Edit guard), so the guard would never fire: it becomes the content, and the
      // path comes from the rule's scope or the folder it names, else every file
      guard = { ...guard, pattern: fileGuardPath(rule, { paths }, ctx.projectDir) ?? '.', content: pattern };
      guardMoved = pattern;
    } else if (rels.length >= 10 && hit >= 8 && hit > rels.length * 0.4) {
      return refuse(`the guard's pattern matches ${hit} of ${rels.length} files in this project. A file guard tests the path of the file being edited, not what is written into it, so this would warn and then block ordinary edits. Name the folder or file the rule protects, or leave out --guard and keep the rule as advice.`, 'guard too broad');
    }
  }

  if (!until && looksLikeProgress(rule)) {
    return refuse('this reads like a progress or status note, not a durable rule. Add --until (e.g. {"gitBranchMerged":"name"} or {"date":"YYYY-MM-DD"}) so it retires itself, or leave it out of memory.', 'progress note');
  }

  const isPrivate = flag(args, 'private') === 'true';
  if ((kind === 'rule' || kind === 'decision') && !isPrivate && !paths.length && !commands.length && !prompts.length && !confirmedGlobal && !guard) {
    const r = restriction(ctx.projectDir, rule, sub);
    if (r) {
      return refuse(`the rule ${r.reason}, but no scope was given, so it would apply everywhere. Pass --paths "${globFor(ctx.projectDir, r.place)}" to scope it, or --scope global to confirm it applies everywhere.`, 'place rule without scope');
    }
  }

  const proposal = flag(args, 'proposal');
  if (proposal !== undefined && !PROPOSAL_ID.test(proposal)) return usageError('--proposal must be an id from `nsit proposals`, like p-1a2b3c4');

  const supersedes = flag(args, 'supersedes');
  const all = loadMemories(ctx.projectDir);
  const old = supersedes ? all.find((m) => m.id === supersedes) : undefined;
  if (supersedes && !old) return refuse(`--supersedes ${supersedes}: no memory with that id (see nsit list --all)`, 'supersedes an unknown id');
  if (old && old.status === 'retired') {
    return refuse(`--supersedes ${old.id}: that memory is already retired (${old.retiredReason || 'no reason recorded'}). Supersede the memory that replaced it, or record this one without --supersedes.`, 'supersedes a retired memory', [old.id]);
  }

  /** @type {Scope} */
  const scope = {};
  if (paths.length) scope.paths = paths;
  if (commands.length) scope.commands = commands;
  if (prompts.length) scope.prompts = prompts;
  if (!paths.length && !commands.length && !prompts.length) scope.global = true;

  for (const m of all) {
    if (m.status !== 'active' || m.id === supersedes) continue;
    if (!scopesOverlap(scope, m.scope)) continue;
    if (replacementConflict(rule, m.rule) || replacementConflict(m.rule, rule)) {
      return refuse(`this says the opposite of active memory ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). If it replaces it, run again with --supersedes ${m.id}.`, 'conflict', [m.id]);
    }
    // a reversed rule ("use npm, never pnpm" after "use pnpm, never npm", "never use snake_case
    // for JSON keys" after "use snake_case for JSON keys") shares every word: the opposite, not a duplicate
    if (contradicts(m.rule, rule) || contradicts(rule, m.rule) || negatedRestatement(m.rule, rule)) {
      return refuse(`this says the opposite of active memory ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). If the new rule replaces it, run again with --supersedes ${m.id}.`, 'conflict', [m.id]);
    }
  }

  for (const m of all) {
    if (m.status !== 'active' || m.id === supersedes) continue;
    // "always X" against "never X" shares every word and says the opposite: not a duplicate
    if (nearDuplicate(m.rule, rule) && !polarConflict(m.rule, rule)) {
      if (proposal) record('accepted', [proposal], `already ${m.id}`);
      return refuse(`an active memory already says nearly the same thing: ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). Do not save it again. If the user had to say it again, it was not followed: sharpen its wording or widen its scope with --supersedes ${m.id}, or add a --guard.`, 'duplicate', [m.id]);
    }
  }
  // the same topic in other words: a rule restated, or reversed, must not sit beside the old one unnoticed
  const keepBoth = flag(args, 'keep-both') === 'true';
  /** @type {string[]} */
  const beside = [];
  if (kind !== 'lesson') {
    for (const m of all) {
      if (m.status !== 'active' || m.id === supersedes || m.kind === 'lesson') continue;
      const isPolar = polarConflict(m.rule, rule);
      if (!isPolar && !sameTopic(m.rule, rule)) continue;
      if (!keepBoth && isPolar) {
        return refuse(`this says the opposite of active memory ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). If the new rule replaces it, run again with --supersedes ${m.id}. If both really hold, run again with --keep-both.`, 'conflict', [m.id]);
      }
      if (!keepBoth) {
        return refuse(`this is about the same thing as active memory ${m.id} ("${redact(m.rule, ctx.projectDir).slice(0, 120)}"). If the new rule replaces or restates it, run again with --supersedes ${m.id}. If both hold side by side, run again with --keep-both.`, 'same topic', [m.id]);
      }
      beside.push(m.id);
    }
  }
  const tier = isPrivate ? 'local' : 'shared';

  /** @type {Memory} */
  const memory = {
    id: newId(ctx.projectDir, rule),
    kind: /** @type {MemoryKind} */ (kind),
    status: 'active',
    who,
    when: today(),
    why,
    scope,
    strikes: 0,
    rule: rule.trim(),
    tier,
    file: '',
  };
  if (source && source !== 'true') memory.source = source;
  else if (kind === 'decision' || kind === 'rule') memory.source = 'user message';
  if (until) memory.until = until;
  if (anchors.length) memory.anchors = anchors;
  const effectiveGuard = guard ?? ((kind === 'rule' || kind === 'decision') ? inferWatchGuard(rule, scope, ctx.projectDir, Boolean(until)) : undefined);
  if (effectiveGuard) memory.guard = effectiveGuard;
  if (verify) memory.verify = verify;
  if (old) memory.supersedes = old.id;
  if (beside.length) memory.beside = beside.slice(0, 8).join(',');

  createMemory(ctx.projectDir, memory);
  if (tier === 'local') ensureLocalExcluded(ctx.projectDir);
  if (old) updateMemory(old, (m) => { m.status = 'retired'; m.retiredReason = `superseded by ${memory.id}`; });
  record('saved', [memory.id], `"${clip(memory.rule, 70)}"`);
  if (old) record('superseded', [old.id], `by ${memory.id}`);
  if (proposal) record('accepted', [proposal], `as ${memory.id}`);

  const conflicts = conflictsFor(ctx.projectDir, memory.rule).map((c) => ({ ...c, text: redact(c.text, ctx.projectDir) }));
  // active rules on a related subject that the checks above let through ("API responses use
  // snake_case field names" before "... camelCase ..."): shown so Claude judges whether both hold
  const related = kind === 'lesson' ? [] : all
    .filter((m) => m.status === 'active' && m.id !== supersedes && m.kind !== 'lesson' && !beside.includes(m.id) && scopesOverlap(scope, m.scope))
    .map((m) => ({ m, score: relatedScore(m.rule, rule) }))
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, 2)
    .map(({ m }) => ({ id: m.id, rule: redact(m.rule, ctx.projectDir).replace(/\s+/g, ' ') }));
  if (wantsJson(args)) {
    out(JSON.stringify({ id: memory.id, file: path.relative(ctx.projectDir, memory.file), tier, supersedes: old?.id ?? null, conflicts, related }));
  } else {
    const ignored = tier === 'shared' ? ignoredBy(ctx.projectDir, memory.file) : null;
    if (ignored) out(`note: git ignores .claude/memory/ (${ignored}), so this memory stays on this machine and will not reach teammates through git.`);
    out(memory.id);
    if (autoAnchors.length) out(`anchors: ${autoAnchors.join(', ')} (named in the rule: if that file is renamed or removed, the rule is marked stale)`);
    if (guardMoved && guard) out(`guard: ${guardMoved} is code, not a path, so it was saved as the guard's content (tested against the text an edit adds), for files matching ${guard.pattern}`);
    if (autoDeps.length) out(`anchors: ${autoDeps.join(', ')} (the version the rule states: when the manifest moves off it, the rule is marked stale)`);
    if (rebased) out(`scope: paths ${paths.join(',')} (relative to the project root; given from ${sub})`);
    if (conflicts.length) {
      out(`${CONFLICT_HEADING}\n${conflicts.map((c) => `${c.file}:${c.line}: ${c.text}`).join('\n')}`);
    }
    if (related.length) {
      out(`Related active rules:\n${related.map((r) => `${r.id}: "${clip(r.rule, 160)}" (to retire: nsit retire ${r.id} --reason "replaced by ${memory.id}")`).join('\n')}`);
      out('If the new rule replaces one of them (they cannot both be true), retire it now with that command and tell the user in one line what was replaced. Do not ask first. If you cannot tell whether both hold, ask the user. If both hold, do nothing.');
    }
  }
  return EXIT_OK;
}

/**
 * Files a rule names that git tracks in this project: a path as written, or a bare file name
 * that exactly one tracked file has. At most two. Untracked files (build output, local env
 * files) are left out: they come and go without the rule changing.
 * @param {string} rule
 * @param {string} projectDir
 * @returns {string[]}
 */
function namedTrackedFiles(rule, projectDir) {
  const tokens = [...new Set([...rule.matchAll(/(?<![\w./@-])((?:[\w.@-]+\/)*[\w@-][\w.@-]*\.[A-Za-z][A-Za-z0-9]{0,7})(?![\w/-])/g)].map((m) => m[1].replace(/^\.\//, '')))].slice(0, 6);
  if (!tokens.length) return [];
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: projectDir, encoding: 'utf8', timeout: 3000, maxBuffer: 32 * 1024 * 1024 });
  if (ls.status !== 0 || !ls.stdout) return [];
  const tracked = ls.stdout.split('\0').filter(Boolean);
  /** @type {string[]} */
  const found = [];
  for (const t of tokens) {
    const hits = tracked.includes(t) ? [t] : tracked.filter((f) => f.endsWith(`/${t}`));
    if (hits.length === 1 && !found.includes(hits[0])) found.push(hits[0]);
    if (found.length === 2) break;
  }
  return found;
}

/**
 * Dependency anchors for a rule that states a package with its version ("we are on next 16",
 * "we pin Astro at exactly 5.18.2"): `dep:<name>@<major>`, or `@<major>.<minor>` when the rule
 * pins it. Only a package a manifest declares at that version now is anchored, so a number
 * after any other word ("node 20", "step 2") adds nothing. At most two.
 * @param {string} rule
 * @param {string} projectDir
 * @returns {string[]}
 */
function namedDeps(rule, projectDir) {
  const pins = /\b(?:pin(?:s|ned)?|exact(?:ly)?|locked?|frozen)\b/i.test(rule);
  /** @type {string[]} */
  const found = [];
  for (const m of rule.matchAll(/(?<![\w./@-])(@?[A-Za-z][\w.-]*(?:\/[\w.-]+)?)(?:@|\s+(?:(?:is|at|to|on|pinned|locked|frozen|kept|exactly|version|major|v)\s+){0,3})v?(\d{1,4})(?:\.(\d{1,4}))?(?:\.\d{1,5})?(?![\w.])/g)) {
    const name = m[1].toLowerCase().replace(/\.$/, '');
    const major = `dep:${name}@${m[2]}`;
    const minor = pins && m[3] !== undefined ? `${major}.${m[3]}` : '';
    const anchor = minor && !brokenDep(minor, projectDir) ? minor : !brokenDep(major, projectDir) ? major : '';
    if (anchor && !found.some((a) => a.startsWith(`dep:${name}@`))) found.push(anchor);
    if (found.length === 2) break;
  }
  return found;
}

/** @type {Subcommand['run']} */
function cmdRetire(args, ctx) {
  const id = args.positionals[0];
  const reason = flag(args, 'reason');
  if (!id) return usageError('retire needs an ID');
  if (!reason || reason === 'true') return usageError('retire needs --reason TEXT');
  if (findSecrets(reason, ctx.projectDir).length) return refuse('--reason holds a secret', 'secret in --reason');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`, 'unknown id');
  updateMemory(m, (x) => { x.status = 'retired'; x.retiredReason = reason; });
  record('retired', [id], reason);
  if (wantsJson(args)) out(JSON.stringify({ id, status: 'retired', retiredReason: reason }));
  else out(`${id}: ${m.status} -> retired (${reason})`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdList(args, ctx) {
  const showAll = flag(args, 'all') === 'true';
  const list = loadMemories(ctx.projectDir).filter((m) => showAll || m.status === 'active');
  if (wantsJson(args)) {
    out(JSON.stringify(list.map((m) => memoryJson(ctx, m))));
    return EXIT_OK;
  }
  for (const m of list) {
    const status = showAll ? `${m.status}, ` : '';
    const guard = m.guard ? `, guard ${guardMode(m)}` : '';
    out(redact(`${m.id} [${status}${m.kind}, ${m.tier}, ${scopeSummary(m.scope)}${guard}] ${m.rule.replace(/\s+/g, ' ')}`, ctx.projectDir));
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdShow(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('show needs an ID');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  if (wantsJson(args)) out(JSON.stringify(memoryJson(ctx, m)));
  else {
    const local = m.localStrikes ? `\nlocal strikes: ${m.localStrikes} (this machine), guard now ${guardMode(m)}` : '';
    out(redact(`file: ${path.relative(ctx.projectDir, m.file)}\ntier: ${m.tier}${local}\n${formatMemory(m)}`, ctx.projectDir));
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdStrike(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('strike needs an ID');
  const m = byId(ctx, id);
  if (!m) return refuse(`no memory with id ${id}`);
  const updated = addStrike(ctx.projectDir, m);
  if (wantsJson(args)) out(JSON.stringify({ id, strikes: totalStrikes(updated), mode: guardMode(updated) }));
  else out(`${id}: strikes ${totalStrikes(updated)}${updated.guard ? `, guard ${guardMode(updated)}` : ''}`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdCheck(args, ctx) {
  const { changes, memories } = runCheck(ctx.projectDir);
  for (const c of changes) record(c.to === 'active' ? 'revived' : c.to, [c.id], c.reason);
  const waiting = memories.map((m) => ({ id: m.id, branch: waitingBranch(m, ctx.projectDir) })).filter((w) => w.branch);
  if (wantsJson(args)) out(JSON.stringify({ changes, waiting }));
  else {
    for (const c of changes) out(redact(`${c.id}: ${c.from} -> ${c.to} (${c.reason})`, ctx.projectDir));
    for (const w of waiting) out(`${w.id}: waits for branch ${w.branch}, which does not exist here`);
  }
  return EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdLint(args, ctx) {
  const findings = lint(ctx.projectDir).map((f) => redact(f, ctx.projectDir));
  if (wantsJson(args)) out(JSON.stringify(findings));
  else for (const f of findings) out(f);
  return findings.length ? EXIT_FINDINGS : EXIT_OK;
}

/** @type {Subcommand['run']} */
function cmdFind(args, ctx) {
  const text = args.positionals.join(' ').trim();
  if (!text) return usageError('find needs TEXT');
  const hits = find(ctx.projectDir, text);
  if (wantsJson(args)) out(JSON.stringify(hits.map((h) => ({ ...h, text: redact(h.text, ctx.projectDir) }))));
  else for (const h of hits) out(redact(`${h.file}:${h.line}: ${h.text}`, ctx.projectDir));
  return EXIT_OK;
}

/**
 * Local time of an ISO timestamp as MM-DD HH:MM.
 * @param {string} iso
 * @returns {string}
 */
function shortTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '??-?? ??:??';
  const p = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Local date of an ISO timestamp as YYYY-MM-DD.
 * @param {string} iso
 * @returns {string}
 */
function localDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** @type {Subcommand['run']} */
function cmdHistory(args, ctx) {
  const type = flag(args, 'type');
  const since = flag(args, 'since');
  const id = flag(args, 'id');
  const limitRaw = flag(args, 'limit');
  if (type !== undefined && !HISTORY_TYPES.includes(/** @type {HistoryType} */ (type))) return usageError(`--type must be one of ${HISTORY_TYPES.join(', ')}`);
  if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) return usageError('--since must be YYYY-MM-DD');
  if (limitRaw !== undefined && !/^\d+$/.test(limitRaw)) return usageError('--limit must be a whole number');
  const limit = limitRaw === undefined ? 30 : Number(limitRaw);
  const all = readHistory(ctx.projectDir);
  if (!all.length) {
    if (wantsJson(args)) out('[]');
    else out('no history yet');
    return EXIT_OK;
  }
  const missed = flag(args, 'missed') === 'true';
  const picked = all.filter((e) => (!missed || e.type === 'missed')
    && (type === undefined || e.type === type)
    && (since === undefined || localDate(e.t) >= since)
    && (id === undefined || (e.ids ?? []).includes(id)));
  const shown = limit > 0 ? picked.slice(-limit) : picked;
  if (wantsJson(args)) {
    out(redact(JSON.stringify(shown), ctx.projectDir));
    return EXIT_OK;
  }
  if (!shown.length) {
    out('no matching history entries');
    return EXIT_OK;
  }
  const width = Math.max(9, ...shown.map((e) => e.type.length));
  for (const e of shown) {
    const ids = (e.ids ?? []).map(tag).join(', ');
    const what = [ids, e.detail ?? ''].filter(Boolean).join(' ');
    out(redact(`${shortTime(e.t)}  ${e.type.padEnd(width)} ${what}  (${e.event}, ${e.session})`, ctx.projectDir));
  }
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const e of picked) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const summary = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t, n]) => `${n} ${t}`).join(', ');
  const more = picked.length > shown.length ? `showing the last ${shown.length} of ${picked.length}` : `${picked.length} ${picked.length === 1 ? 'entry' : 'entries'}`;
  out(`${more}: ${summary}`);
  return EXIT_OK;
}

/**
 * Days between two YYYY-MM-DD dates (0 if either is invalid or in the future).
 * @param {string} fromDate
 * @param {string} toDate
 * @returns {number}
 */
function daysBetween(fromDate, toDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) return 0;
  const diff = Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`);
  return diff > 0 ? Math.floor(diff / 86400000) : 0;
}

/** @type {Subcommand['run']} Find or retire active memories that were never recalled across sessions. */
function cmdPrune(args, ctx) {
  const daysRaw = flag(args, 'days');
  const sessionsRaw = flag(args, 'sessions');
  if (daysRaw !== undefined && !/^\d+$/.test(daysRaw)) return usageError('--days must be a whole number');
  if (sessionsRaw !== undefined && !/^\d+$/.test(sessionsRaw)) return usageError('--sessions must be a whole number');
  const minDays = daysRaw === undefined ? 14 : Number(daysRaw);
  const minSessions = sessionsRaw === undefined ? 5 : Number(sessionsRaw);
  const apply = flag(args, 'apply') === 'true';

  const active = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  const history = readHistory(ctx.projectDir);
  const nowDate = today();

  /** @type {Map<string, number>} */
  const recallCounts = new Map();
  for (const e of history) {
    if (e.type !== 'recalled' && e.type !== 'warned' && e.type !== 'blocked') continue;
    for (const id of e.ids ?? []) recallCounts.set(id, (recallCounts.get(id) ?? 0) + 1);
  }

  /** @type {{ id: string, when: string, ageDays: number, sessionsSince: number, recalls: number, rule: string, retired: boolean }[]} */
  const candidates = [];
  /** @type {{ id: string, reason: string }[]} */
  const kept = [];
  for (const m of active) {
    const recalls = recallCounts.get(m.id) ?? 0;
    if (recalls > 0) continue;
    if (m.guard) {
      // a guard that never fired is doing its job; only the user lifts one (nsit retire)
      kept.push({ id: m.id, reason: `has a ${guardMode(m)} guard: a guard that never fired is doing its job; retire it with nsit retire if the user asks` });
      continue;
    }
    const ageDays = daysBetween(m.when, nowDate);
    const sessions = new Set(
      history
        .filter((e) => e.session && e.session !== 'cli' && (!m.when || localDate(e.t) >= m.when))
        .map((e) => e.session),
    );
    if (ageDays < minDays || sessions.size < minSessions) continue;
    let retired = false;
    if (apply) {
      const reason = `unused: 0 recalls across ${sessions.size} session${sessions.size === 1 ? '' : 's'} (${ageDays}d)`;
      updateMemory(m, (x) => { x.status = 'retired'; x.retiredReason = reason; });
      record('retired', [m.id], reason);
      retired = true;
    }
    candidates.push({ id: m.id, when: m.when, ageDays, sessionsSince: sessions.size, recalls, rule: redact(m.rule, ctx.projectDir), retired });
  }

  if (wantsJson(args)) {
    out(JSON.stringify({ applied: apply, minDays, minSessions, candidates, kept }));
    return EXIT_OK;
  }
  for (const k of kept) out(`KEPT    ${k.id}: ${k.reason}`);
  if (!candidates.length) {
    out('no unused memories to prune');
    return EXIT_OK;
  }
  for (const c of candidates) {
    out(`${c.retired ? 'RETIRED' : 'UNUSED '} ${c.id} (0 recalls, ${c.sessionsSince} sessions, ${c.ageDays}d): ${clip(c.rule, 100)}`);
  }
  if (!apply) out(`run \`nsit prune --apply${daysRaw !== undefined ? ` --days ${minDays}` : ''}${sessionsRaw !== undefined ? ` --sessions ${minSessions}` : ''}\` to retire them`);
  return EXIT_OK;
}

/** @type {Subcommand['run']} Run each active memory's `--verify` check command against the project. */
function cmdVerify(args, ctx) {
  const onlyId = args.positionals[0];
  const all = loadMemories(ctx.projectDir).filter((m) => m.status === 'active');
  const list = onlyId ? all.filter((m) => m.id === onlyId) : all.filter((m) => !!m.verify);
  if (onlyId && !list.length) return refuse(`no active memory with id ${onlyId}`);
  if (onlyId && !list[0].verify) return refuse(`memory ${onlyId} has no --verify command`);

  /** @type {{ id: string, verify: string, pass: boolean, exit: number, output: string }[]} */
  const results = [];
  for (const m of list) {
    const cmd = m.verify ?? '';
    const r = spawnSync('sh', ['-c', cmd], { cwd: ctx.projectDir, encoding: 'utf8', timeout: 15000 });
    const pass = r.status === 0;
    const rawOut = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split(/\r?\n/).find((l) => l.trim()) ?? '';
    const output = redact(clip(rawOut, 160), ctx.projectDir);
    results.push({ id: m.id, verify: redact(cmd, ctx.projectDir), pass, exit: r.status ?? 1, output });
    if (!pass) record('missed', [m.id], `verify failed: ${clip(redact(cmd, ctx.projectDir), 80)}`);
  }

  const failed = results.filter((r) => !r.pass);
  if (wantsJson(args)) {
    out(JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }));
    return failed.length ? EXIT_FINDINGS : EXIT_OK;
  }
  if (!results.length) {
    out('no active memories have a --verify check');
    return EXIT_OK;
  }
  for (const r of results) {
    out(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id}  ${r.verify}${!r.pass && r.output ? ` (${r.output})` : ''}`);
  }
  out(`${results.length - failed.length}/${results.length} verified`);
  return failed.length ? EXIT_FINDINGS : EXIT_OK;
}

/** @type {Subcommand['run']} Rules the user stated with a strong signal whose turn ended unsaved (docs/CONTRACT.md section 6). */
function cmdProposals(args, ctx) {
  const list = pendingProposals(ctx.projectDir, loadMemories(ctx.projectDir), contradicts);
  if (wantsJson(args)) {
    out(JSON.stringify(list.map((p) => ({ ...p, text: redact(p.text, ctx.projectDir) }))));
    return EXIT_OK;
  }
  if (!list.length) {
    out('no unsaved rules waiting');
    return EXIT_OK;
  }
  for (const p of list) out(redact(`${p.id}  ${p.count}x  ${localDate(p.last)}  "${p.text}"${p.source ? `  (${p.source})` : ''}`, ctx.projectDir));
  out('Ask the user about each. Save one with `nsit remember --proposal ID ...` (write the rule out in full, with scope and why), or drop it with `nsit dismiss ID`.');
  return EXIT_OK;
}

/** @type {Subcommand['run']} Settle a proposal without saving it. */
function cmdDismiss(args, ctx) {
  const id = args.positionals[0];
  if (!id) return usageError('dismiss needs an ID from `nsit proposals`');
  const reasonRaw = flag(args, 'reason');
  const reason = reasonRaw && reasonRaw !== 'true' ? reasonRaw.trim() : '';
  if (reason && findSecrets(reason, ctx.projectDir).length) return refuse('--reason holds a secret', 'secret in --reason');
  if (!pendingProposals(ctx.projectDir, loadMemories(ctx.projectDir), contradicts).some((p) => p.id === id)) {
    return refuse(`no unsaved rule ${id} is waiting (see nsit proposals)`, 'unknown proposal');
  }
  record('dismissed', [id], reason || 'not a lasting rule');
  if (wantsJson(args)) out(JSON.stringify({ id, dismissed: true }));
  else out(`${id}: dismissed`);
  return EXIT_OK;
}

/** @returns {Promise<typeof import('./inspect.mjs')>} loaded only by status and context: it pulls in the hook code */
const loadInspect = () => import('./inspect.mjs');

/** @type {Subcommand['run']} One screen on this project: memories, proposals, lesson candidates, history counts. Writes nothing. */
async function cmdStatus(args, ctx) {
  const { projectStatus, statusLines } = await loadInspect();
  const s = projectStatus(ctx.projectDir);
  if (wantsJson(args)) out(JSON.stringify(s));
  else for (const line of statusLines(s)) out(line);
  return EXIT_OK;
}

/** @type {Subcommand['run']} What the hooks would do for a path, a Bash command or a prompt, without doing it. */
async function cmdContext(args, ctx) {
  /** @type {import('./inspect.mjs').ContextQuery} */
  const q = {};
  for (const name of /** @type {const} */ (['path', 'command', 'prompt'])) {
    const v = flag(args, name);
    if (v !== undefined) q[name] = v;
  }
  if (!Object.keys(q).length || args.positionals.length) return usageError('context needs --path P, --command C or --prompt TEXT');
  const { explainContext, contextLines } = await loadInspect();
  const list = explainContext(ctx.projectDir, process.cwd(), q);
  // "Add a blank line at the end of go.sum": a task sentence names the file it would change, so
  // what guards that file belongs in the answer too
  if (q.prompt !== undefined && q.path === undefined) {
    const named = namedTrackedFiles(q.prompt, ctx.projectDir)[0];
    if (named) list.push(...explainContext(ctx.projectDir, ctx.projectDir, { path: named }));
  }
  // one key per subject given: path, command, prompt
  if (wantsJson(args)) out(redact(JSON.stringify(Object.fromEntries(list.map((r) => [r.kind, r]))), ctx.projectDir));
  else for (const line of contextLines(list, ctx.projectDir)) out(line);
  return EXIT_OK;
}

const LIST_ALIASES = { path: 'paths', command: 'commands', prompt: 'prompts', anchor: 'anchors' };

/** @type {Record<string, Subcommand>} */
const subcommands = {
  remember: {
    usage: 'remember --kind K --rule TEXT --why TEXT --who TEXT [--source TEXT] [--paths a,b] [--commands re1,re2] [--prompts k1,k2] [--scope global] [--until JSON] [--anchors path,path#symbol,dep:pkg@major] [--guard JSON] [--verify CMD] [--private] [--supersedes ID] [--keep-both] [--proposal ID] [--json]',
    booleans: ['private', 'json', 'keep-both'],
    values: ['kind', 'rule', 'why', 'who', 'source', 'paths', 'commands', 'prompts', 'scope', 'until', 'anchors', 'guard', 'verify', 'supersedes', 'proposal'],
    aliases: { ...LIST_ALIASES, reason: 'why' },
    run: cmdRemember,
  },
  retire: { usage: 'retire ID --reason TEXT [--json]', booleans: ['json'], values: ['reason'], run: cmdRetire },
  list: { usage: 'list [--all] [--json]', booleans: ['all', 'json'], values: [], run: cmdList },
  show: { usage: 'show ID [--json]', booleans: ['json'], values: [], run: cmdShow },
  strike: { usage: 'strike ID [--json]', booleans: ['json'], values: [], run: cmdStrike },
  check: { usage: 'check [--json]', booleans: ['json'], values: [], run: cmdCheck },
  lint: { usage: 'lint [--json]', booleans: ['json'], values: [], run: cmdLint },
  find: { usage: 'find TEXT [--json]', booleans: ['json'], values: [], run: cmdFind },
  history: { usage: 'history [--missed] [--type T] [--since YYYY-MM-DD] [--id ID] [--limit N] [--json]', booleans: ['missed', 'json'], values: ['type', 'since', 'id', 'limit'], run: cmdHistory },
  prune: { usage: 'prune [--days N] [--sessions N] [--apply] [--json]', booleans: ['apply', 'json'], values: ['days', 'sessions'], run: cmdPrune },
  verify: { usage: 'verify [ID] [--json]', booleans: ['json'], values: [], run: cmdVerify },
  proposals: { usage: 'proposals [--json]', booleans: ['json'], values: [], run: cmdProposals },
  dismiss: { usage: 'dismiss ID [--reason TEXT] [--json]', booleans: ['json'], values: ['reason'], run: cmdDismiss },
  status: { usage: 'status [--json]', booleans: ['json'], values: [], run: cmdStatus },
  context: { usage: 'context [--path P] [--command C] [--prompt TEXT] [--json]', booleans: ['json'], values: ['path', 'command', 'prompt'], run: cmdContext },
};

/**
 * Edit distance, for "did you mean" suggestions.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function distance(a, b) {
  /** @type {number[]} */
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Closest known flag, or null when nothing is close.
 * @param {string} name
 * @param {string[]} known
 * @returns {string | null}
 */
function closest(name, known) {
  let best = null;
  let bestD = Infinity;
  for (const k of known) {
    const d = k.startsWith(name) || name.startsWith(k) ? 1 : distance(name, k);
    if (d < bestD) { best = k; bestD = d; }
  }
  return best !== null && bestD <= Math.max(2, Math.floor(name.length / 3)) ? best : null;
}

/**
 * Parse argv (without node and script). `--flag value`, `--flag=value`, repeated
 * flags accumulate; flags listed in `booleans` take no value.
 * @param {string[]} argv
 * @returns {ParsedArgs}
 */
function parseArgs(argv) {
  const [command = '', ...rest] = argv;
  const sub = subcommands[command];
  const booleans = sub?.booleans ?? [];
  const values = sub?.values ?? [];
  const aliases = sub?.aliases ?? {};
  const known = [...booleans, ...values];
  /** @type {ParsedArgs} */
  const parsed = { command, positionals: [], flags: {}, errors: [], help: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue; }
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=');
      const given = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const name = aliases[given] ?? given;
      if (!known.includes(name)) {
        const hint = closest(given, known);
        parsed.errors.push(`unknown flag --${given}${hint ? ` (did you mean --${hint}?)` : ''}`);
        if (eq === -1 && i + 1 < rest.length && !rest[i + 1].startsWith('--')) i++;
        continue;
      }
      /** @type {string} */
      let value;
      if (booleans.includes(name)) value = eq === -1 ? 'true' : arg.slice(eq + 1);
      else if (eq !== -1) value = arg.slice(eq + 1);
      else {
        const next = rest[i + 1];
        const nextIsFlag = next !== undefined && /^--[A-Za-z][\w-]*(?:=|$)/.test(next) && (known.includes(next.slice(2).split('=')[0]) || next.slice(2).split('=')[0] in aliases || next === '--help');
        if (next === undefined || nextIsFlag) {
          parsed.errors.push(`--${given} needs a value`);
          continue;
        }
        value = rest[++i];
      }
      (parsed.flags[name] ??= []).push(value);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}

/** @returns {string} */
function usage() {
  return ['usage: nsit <command> [options]', '', ...Object.values(subcommands).map((s) => `  nsit ${s.usage}`)].join('\n') + '\n';
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} exit code
 */
export async function main(argv) {
  const args = parseArgs(argv);
  if (!args.command || args.command === 'help' || args.command === '--help' || args.command === '-h') {
    process.stdout.write(usage());
    return args.command ? EXIT_OK : EXIT_USAGE;
  }
  const sub = subcommands[args.command];
  if (!sub) {
    process.stderr.write(`nsit: unknown command "${args.command}"\n` + usage());
    return EXIT_USAGE;
  }
  if (args.help) {
    process.stdout.write(`usage: nsit ${sub.usage}\n`);
    return EXIT_OK;
  }
  if (args.errors.length) {
    process.stderr.write(`nsit ${args.command}: ${args.errors[0]}\nusage: nsit ${sub.usage}\n`);
    return EXIT_USAGE;
  }
  const ctx = runContext();
  try { journal = new Journal(ctx.projectDir, 'cli', args.command, 'cli'); } catch { journal = null; }
  try {
    return await sub.run(args, ctx);
  } finally {
    try { journal?.flush(); } catch { /* history is best effort */ }
    journal = null;
  }
}
