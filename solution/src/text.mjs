// @ts-check
// Plain-text heuristics: tokenizing with light stemming, topic similarity,
// the "durable decision" prompt detector, the progress-note detector and the
// "similar command" rule from docs/CONTRACT.md section 3.

const STOPWORDS = new Set(
  ('a an the and or but if then else of to in on at by for with without from into onto as is are was were be been being ' +
    'it its this that these those there here we us our you your i me my he she they them their his her ' +
    'do does did done doing have has had having will would should could can may might must shall ' +
    'not no nor so than too very just only also all any some each every both either neither ' +
    'what which who whom whose when where why how about over under up down out off again once ' +
    'please use using used via per etc e g ie eg one').split(/\s+/),
);

/**
 * Light stemmer: enough that "tests" ~ "test", "running" ~ "run", "deployed" ~ "deploy".
 * @param {string} word lowercase
 * @returns {string}
 */
export function stem(word) {
  let w = word;
  if (w.length > 5 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && /(?:ss|sh|ch|x)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  if (w.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(w) && !/(?:ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  return w;
}

/**
 * Content tokens of a text, stemmed, stopwords dropped.
 * @param {string} text
 * @returns {string[]}
 */
export function tokens(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOPWORDS.has(t) && (t.length > 1 || /\d/.test(t))).map(stem);
}

/**
 * The numbers in a text, sorted and joined: two lines that differ only in a
 * number ("module 2" vs "module 3") are not duplicates.
 * @param {string} text
 * @returns {string}
 */
export function numberKey(text) {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).sort().join(',');
}

/**
 * @param {string} text
 * @returns {Set<string>}
 */
export function tokenSet(text) {
  return new Set(tokens(text));
}

/**
 * Jaccard similarity of two token sets.
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {number}
 */
export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Number of shared tokens.
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {number}
 */
export function shared(a, b) {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

/**
 * Code tokens of a rule, in order: text inside backticks, and words outside
 * backticks (trailing punctuation removed) that contain `/`, `.`, `_` or `--`.
 * @param {string} text
 * @returns {string[]}
 */
export function codeTokens(text) {
  /** @type {string[]} */
  const out = [];
  const re = /`([^`]+)`|[^\s`]+/g;
  for (const m of (text || '').matchAll(re)) {
    if (m[1] !== undefined) { out.push(m[1].trim().toLowerCase()); continue; }
    const w = m[0].replace(/[.,;:!?)\]}'"]+$/, '').replace(/^[('"[{]+/, '');
    if (/[/._]|--/.test(w)) out.push(w.toLowerCase());
  }
  return out;
}

/** A rule this long whose words mostly appear in another rule restates it (nearDuplicate (c)). */
const CONTAINED_MIN_WORDS = 10;
const CONTAINED_SHARE = 0.65;

/**
 * Two rules say nearly the same thing (docs/CONTRACT.md, near-duplicates): the
 * same numbers, no differing code token at a shared position (the same tokens in
 * another order do not differ), and either word
 * overlap >= 0.6, or overlap >= 0.35 with at least one shared code token, or the
 * shorter rule has at least 10 content words and 0.65 of them are in the longer one
 * (the same rule restated with a clause added).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function nearDuplicate(a, b) {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  if (numberKey(a) !== numberKey(b)) return false;
  const sa = tokenSet(a);
  const sb = tokenSet(b);
  if (sa.size < 2 || sb.size < 2) return false;
  const ca = codeTokens(a);
  const cb = codeTokens(b);
  const sameSet = ca.length === cb.length && [...ca].sort().join('\u0000') === [...cb].sort().join('\u0000');
  if (!sameSet) for (let i = 0; i < Math.min(ca.length, cb.length); i++) if (ca[i] !== cb[i]) return false;
  const j = jaccard(sa, sb);
  if (j >= 0.6) return true;
  if (j >= 0.35 && ca.some((t) => cb.includes(t))) return true;
  const small = Math.min(sa.size, sb.size);
  return small >= CONTAINED_MIN_WORDS && shared(sa, sb) / small >= CONTAINED_SHARE;
}

/** A negation word: a rule and a restatement of it agree on whether something is ruled out. */
const NEGATION = /\b(?:never|not|no|don'?t|doesn'?t|shouldn'?t|mustn'?t|won'?t|can'?t|cannot|isn'?t|avoid|stop|without|instead of)\b/i;
/** Negation words as tokens: compared through NEGATION, not counted as content. */
const NEGATION_TOKENS = new Set(['never', 'avoid', 'stop', 'without', 'instead', 'don', 'doesn', 'dont', 'doesnt', 'shouldn', 'mustn', 'won', 'cannot', 'isn']);
/** Negations that are conversation, not part of the rule: "No, ...", "don't forget", "don't worry". */
const CHATTER = /^\s*(?:no|nope|nah)\s*[,.!:]\s*|\b(?:don'?t|do not)\s+(?:worry|forget)\b|\bno (?:problem|worries)\b|\bnot sure\b/gi;
/** Where a rule's first clause ends: its reason or detail usually follows. */
const CLAUSE_END = /[:;.!?](?:\s|$)|\s(?:because|since|so that|otherwise)\s|\s[-–—]\s/i;

/**
 * Content tokens without negation words.
 * @param {string} text
 * @returns {Set<string>}
 */
function contentSet(text) {
  return new Set(tokens(text).filter((t) => !NEGATION_TOKENS.has(t)));
}

/**
 * The code tokens of a rule as they would be typed: glob characters and a trailing slash dropped.
 * @param {string} rule
 * @returns {string[]}
 */
function typedCodeTokens(rule) {
  return codeTokens(rule).map((c) => c.replace(/[*?]+/g, '').replace(/\/+$/, '')).filter(Boolean);
}

/**
 * One rule text is contained in a typed text (see restates).
 * @param {string} rule
 * @param {{ set: Set<string>, lower: string, numbers: Set<string>, negated: boolean }} typed
 * @returns {boolean}
 */
function contained(rule, typed) {
  if (NEGATION.test(rule) !== typed.negated) return false;
  const r = contentSet(rule);
  if (r.size < 2) return false;
  const n = shared(r, typed.set);
  if (n < Math.min(3, r.size) || n / r.size < 0.6) return false;
  if ((rule.match(/\d+(?:\.\d+)?/g) ?? []).some((x) => !typed.numbers.has(x))) return false;
  // every code token, as a whole token: `.env` is not inside `.env.example`, `src/api` not inside `src/apis`
  return typedCodeTokens(rule).every((c) => new RegExp(`(?<![\\w@./-])${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w@-]|\\.\\w)`).test(typed.lower));
}

/**
 * A text the user wrote says a rule again (docs/CONTRACT.md, restated rules):
 * containment, not Jaccard, since a prompt is longer than a rule. The whole rule or
 * its first clause (before a colon, semicolon, sentence end or "because"; only when that
 * clause has at least 3 content words or a code token, so a label like "Database rule:"
 * never matches alone) passes when it agrees with the text on negation, at least 60% of
 * its content words appear in the text (at least 3, or all of them for a clause of 2 or
 * 3), each of its numbers appears as a whole number, and each of its code tokens appears
 * as a whole token. Negation words are not content words, and conversational negations
 * ("No, ...", "don't forget", "don't worry") do not count. Pasted text and system reminders are removed first;
 * a text longer than a typed prompt (a brief) never restates.
 * @param {string} rule
 * @param {string} text
 * @returns {boolean}
 */
export function restates(rule, text) {
  const raw = userWords(text);
  if (!raw || raw.length > LONG_PROMPT) return false;
  const lower = raw.toLowerCase();
  const typed = { set: contentSet(raw), lower, numbers: new Set(lower.match(/\d+(?:\.\d+)?/g) ?? []), negated: NEGATION.test(raw.replace(CHATTER, ' ')) };
  if (contained(rule, typed)) return true;
  const first = rule.split(CLAUSE_END)[0];
  if (first.length >= rule.trim().length) return false;
  if (contentSet(first).size < 3 && !typedCodeTokens(first).length) return false;
  return contained(first, typed);
}

// ---- durable decision detector -------------------------------------------------

/** Explicit agreement, decision or standing-rule language: strong evidence. */
const STRONG = [
  /\bwe(?:'ve| have)?\s+(?:all\s+)?(?:decided|agreed|chose|settled on|standardi[sz]ed on)\b/i,
  /\b(?:team|we)\s+(?:decision|agreement|convention|policy)\b/i,
  /\bteam convention\b/i,
  /\b(?:decided|agreed)\s+(?:to|that|on)\b/i,
  /\b(?:from now on|going forward|from here on|henceforth)\b/i,
  /\bthe (?:rule|convention|policy) (?:is|here is)\b/i,
  /\b(?:our|the project's|this repo's|the team's) (?:convention|policy|rule)\b/i,
];

/**
 * Standing words that are strong only outside task-scoped sentences. "Whenever you X,
 * do Y" reads like "always"; "whenever you're ready" and "every time I run it" do not.
 */
const STANDING = /\b(?:always|never)\b|\b(?:whenever|every ?time|each time)\s+(?:you|we)\b(?!'re ready|\s+are ready|\s+can\b|\s+get a (?:chance|minute|moment)|\s+have (?:a )?(?:time|minute|moment|second)|\s+(?:want|like)\b)/i;

/** Softer signals: worth a nudge, never a Stop block. */
const WEAK = [
  /\b(?:must|mustn't|don't|do not|shouldn't|should not|avoid|instead of|rather than|prefer|only ever|make sure|no longer)\b/i,
  /\blet'?s (?:go with|stick with|switch to|standardi[sz]e on)\b/i,
  /\b(?:remember|note|keep in mind)\s+(?:that|this)\b/i,
  /^\s*(?:no|nope|wrong|actually)\s*[,.!:]/i,
  /\bthat(?:'s| is) (?:wrong|not right|not how)\b/i,
  /\b(?:stop|stopped|quit) (?:using|doing|adding|calling)\b/i,
  /\b(?:switched|moved|migrated) (?:to|from|off|away from)\b/i,
  /\bleave\b[^.!?]{0,60}\b(?:alone|untouched|as[- ]is)\b|\bhands off\b/i,
  /\b(?:not|never) directly in\b/i,
  /\b(?:because|since|so that)\b/i,
  /\bshould (?:not|always|never|stay|only)\b|\bshouldn't\b/i, // a principle said in passing
  /\b(?:keep(?:ing)? in mind|do not forget|don't forget)\b/i,
  /\bonly (?:the|use)\b/i, // an allow-list
  /\b(?:do not|don't)\s+\w+[^.!?]*?\buntil (?:i|we)\b/i, // an approval gate
];

/** A statement closed by a confirmation tag: a rule said in passing, weak even though it ends in "?". */
const CONFIRMATION_TAG = /,\s*(?:right|okay|ok|no|correct|yeah|yes)\s*\?+\s*$|^\s*(?:didn'?t|did not) we (?:agree|decide|say)\b/i;

/**
 * A prompt another tool or agent sent, not one the user typed: an orchestrator's relay marked
 * "not (from) the user", a T3 Code system/relay/attachment-only notice, a restart continuation,
 * a scheduled task run, a background agent's task notification, an app event or wake-up, a message
 * from another session, an orchestrator's delegated task report or context handoff with no user
 * message, the brief a new session starts with, a brief that casts the session in a role
 * ("You are building ...", "Act as ...", "From the orchestrator."), or a PR watcher's update
 * ("Update on pull request #192 (...), which T3 Code is watching for you"). Its orders are for this run only.
 */
const MACHINE_SENT = /^\s*(?:\[[^\]\n]{0,160}\bnot (?:from )?the user\b[^\]\n]{0,160}\]|\[T3 Code:[^\n\]]{0,240}\]|\[User attached one or more files without additional text\.[^\n\]]{0,200}\]|\[SYSTEM NOTIFICATION\b|<(?:scheduled-task|task-notification|ci-monitor-event|side-sessions-event|cross-session-message|wake)\b|Delegated task node:|Update on pull request #\d+\b[^\n]{0,200}\bwatching\b|Context handoff\b|Background \(from the session that started this one\)|Continue where you left off\.\s*(?:$|Your last turn was cut short\b)|(?:This is|From) the orchestrator\b|Act as (?:the|an?) [\w -]{0,40}(?:agent|reviewer|implementer)\b|You are (?:building|making|implementing|redesigning|reviewing|fixing|doing|running) )/i;

/** T3 Code / harness attachment or thread reference header lines prepended ahead of the user's text. */
const LEADING_REF_LINE = /^\s*\[(?:File|Thread|Image|Terminal):[^\n\]]{1,260}\]\s*(?:\n+|$)/i;

/** Text the user pasted from somewhere else: someone else's words, not the user's rule. */
const PASTED = /<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content>/gi;

/** A note the app adds to the prompt (a forked side chat's notice, for one): never the user's words. */
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;

/** Above this many characters a prompt is a brief or a paste: at most a weak signal, never a Stop hold. */
const LONG_PROMPT = 2000;

/** One-off requests, retractions and loop bounds: never a rule. */
const ONE_OFF = /^\s*(?:(?:ok(?:ay)?|so|and|alright)[, ]+)?(?:can we|can you|could you|give me|show me|write me|explain|teach me|let'?s(?! (?:go with|stick with|switch to|standardi[sz]e on|always|never)))\b/i;
const RETRACTION = /\b(?:never ?mind|wrong chat|another chat|start (?:again|over))\b/i;
const LOOP_BOUND = /\b(?:iterate|run|keep going|loop|continue|repeat)\s+until\b/i;

/** Sentences about the current task or the shape of the answer. */
const TASK_SCOPED = /\b(?:for this (?:change|task|pr|file|fix|ticket|commit)|in this (?:file|change|pr|commit|function)|this time|anything else|answer in|reply in|respond in|in (?:one|two|three|four|five|a few|\d+) (?:sentence|line|word|paragraph|bullet)s?|(?:write|show|add) (?:any |the )?code|never mind|nevermind|for now|right now|just(?! so you know\b)|keep it short|be brief)\b/i;

const QUESTION_START = /^\s*(?:what|why|how|where|when|who|whom|which|whose|does|do|did|is|are|was|were|can|could|should|would|will|shall|may|might|have|has)\b(?!\s*not\b|n't)/i;

/**
 * @param {string} sentence
 * @returns {boolean}
 */
function isQuestion(sentence) {
  return /\?\s*$/.test(sentence) || QUESTION_START.test(sentence);
}

/**
 * The prompt without the app's system reminders.
 * @param {string} prompt
 * @returns {string}
 */
export function withoutReminders(prompt) {
  return (prompt || '').replace(SYSTEM_REMINDER, ' ').trim();
}

/**
 * Unwrap harness prompt envelopes so hooks evaluate only what the user actually typed:
 * - Strips `<system-reminder>...</system-reminder>` blocks
 * - `<user_request>...</user_request>` inside a T3 Code instructions wrapper
 * - `Context handoff (...):\n...\n\nUser message:\n<user text>` (model switch / thread fork)
 * - Leading `[File: ...; ref=...]`, `[Thread: ...]`, `[Image: ...]`, `[Terminal: ...]` reference lines
 * A bare `Context handoff` with no `User message:` tail stays as-is so `MACHINE_SENT` silences it.
 * @param {string} prompt
 * @returns {string}
 */
export function extractUserPrompt(prompt) {
  let s = withoutReminders(prompt);
  if (!s) return '';
  const open = s.indexOf('<user_request>');
  if (open >= 0) {
    const close = s.indexOf('</user_request>', open + 14);
    if (close >= 0) s = s.slice(open + 14, close).trim();
  }
  if (/^Context handoff\b/i.test(s)) {
    const marker = '\n\nUser message:\n';
    const at = s.lastIndexOf(marker);
    if (at >= 0) s = s.slice(at + marker.length).trim();
  }
  while (LEADING_REF_LINE.test(s)) s = s.replace(LEADING_REF_LINE, '');
  return s.trim();
}

/**
 * True when the prompt (after unwrapping any harness envelope) was sent by a tool,
 * orchestrator or continuation rather than typed by the user.
 * @param {string} prompt
 * @returns {boolean}
 */
export function isMachinePrompt(prompt) {
  const raw = extractUserPrompt(prompt);
  return !raw || MACHINE_SENT.test(raw);
}

/**
 * Another tool or agent sent this prompt (MACHINE_SENT): its words are not the user's.
 * @param {string} prompt
 * @returns {boolean}
 */
export function machineSent(prompt) {
  return isMachinePrompt(prompt);
}

/**
 * The words the user typed: the prompt without harness envelopes, system reminders
 * or pasted text.
 * @param {string} prompt
 * @returns {string}
 */
export function userWords(prompt) {
  return extractUserPrompt(prompt).replace(PASTED, ' ').trim();
}

/**
 * How strongly does this prompt read like a durable decision, rule or agreement?
 * "strong": explicit agreement/decision/standing-rule statement (may block Stop once).
 * "weak": a softer signal (UserPromptSubmit nudge only). null: questions, task requests.
 * @param {string} prompt
 * @returns {'strong' | 'weak' | null}
 */
export function durableSignal(prompt) {
  const raw = extractUserPrompt(prompt);
  if (!raw || MACHINE_SENT.test(raw)) return null;
  const p = raw.replace(PASTED, ' ').trim();
  if (!p || MACHINE_SENT.test(p)) return null;
  const signal = signalOf(p);
  return signal === 'strong' && p.length > LONG_PROMPT ? 'weak' : signal;
}

/**
 * @param {string} p a prompt the user typed, pasted text removed
 * @returns {'strong' | 'weak' | null}
 */
function signalOf(p) {
  if (RETRACTION.test(p) && !STRONG.some((re) => re.test(p))) return null;
  const all = p.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const tagged = all.filter((x) => CONFIRMATION_TAG.test(x));
  const sentences = all.filter((x) => !CONFIRMATION_TAG.test(x) && !LOOP_BOUND.test(x));
  if (!sentences.length) return tagged.length ? 'weak' : null;
  if (sentences.every((x) => ONE_OFF.test(x) || /^\s*should (?:we|i)\b/i.test(x))) return tagged.length ? 'weak' : null;
  const statements = sentences.filter((x) => !isQuestion(x) && !ONE_OFF.test(x));
  const hedgeless = (/** @type {string} */ x) =>
    x.replace(/\b(?:i|we)\s+(?:don't|do not)\s+(?:know|understand|see|get|think|remember|care)\b/gi, '').replace(/\bnever ?mind\b/gi, '');
  for (const x of statements) {
    if (STRONG.some((re) => re.test(x))) return 'strong';
    if (!TASK_SCOPED.test(x) && STANDING.test(hedgeless(x))) return 'strong';
  }
  if (statements.length < sentences.length) return tagged.length ? 'weak' : null; // a question; the rest shapes the answer
  if (tagged.length) return 'weak';
  for (const x of statements) {
    if (TASK_SCOPED.test(x)) continue;
    if (WEAK.some((re) => re.test(hedgeless(x)))) return 'weak';
  }
  return null;
}

// ---- progress note detector ----------------------------------------------------

const PROGRESS = [
  /\b(?:not|isn't|is not|hasn't|has not|haven't|have not|aren't|are not)\s+(?:yet\s+|been\s+)*(?:merged|deployed|released|reviewed|done|finished|landed|shipped|fixed|approved)\b/i,
  /\bwaiting (?:on|for)\b/i,
  /\b(?:in progress|work in progress|wip)\b/i,
  /\b(?:is|are) (?:still )?(?:blocked|pending|in review|under review)\b/i,
  /\bpending (?:review|approval|merge|deploy)\b/i,
  /\b(?:for now|right now|at the moment|this week|today|tonight|tomorrow|until further notice)\b/i,
  /\bstill (?:failing|broken|open|running|red)\b/i,
  /\b(?:i'm|i am|we're|we are|currently) (?:working on|fixing|debugging|migrating)\b/i,
];

/**
 * A pure progress or status note ("PR 12 is not merged yet", "waiting on review").
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeProgress(text) {
  return PROGRESS.some((re) => re.test(text || ''));
}

// ---- similar commands ----------------------------------------------------------

const WRAPPERS = new Set(['env', 'sudo', 'npx', 'time', 'nice', 'nohup', 'command', 'exec']);

/**
 * Split a shell command into parts on && || ; |, then normalise each part:
 * drop leading VAR=value assignments and wrappers (timeout N, env, sudo, npx, time).
 * @param {string} command
 * @returns {string[][]} each part as words
 */
export function commandParts(command) {
  return (command || '')
    .split(/&&|\|\||;|\||\n/)
    .map((part) => {
      const words = part.trim().split(/\s+/).filter(Boolean);
      let i = 0;
      for (;;) {
        if (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) { i++; continue; }
        if (i < words.length && words[i] === 'timeout') {
          i++;
          while (i < words.length && words[i].startsWith('-')) i += /^-[sk]$/.test(words[i]) ? 2 : 1;
          if (i < words.length && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i])) i++;
          continue;
        }
        if (i < words.length && WRAPPERS.has(words[i])) {
          i++;
          while (i < words.length && words[i].startsWith('-')) i++;
          continue;
        }
        break;
      }
      return words.slice(i);
    })
    .filter((w) => w.length > 0);
}

/** Programs that only shape the output of the command in front of the pipe. */
const OUTPUT_FILTERS = new Set(['head', 'tail', 'cut', 'wc', 'sort', 'uniq', 'tee', 'less', 'more', 'column', 'nl', 'tr', 'fold']);

/**
 * Strip heredoc bodies (`<<'EOF'\n...\nEOF`) so `commandParts` / `mainParts` never treat embedded
 * Python/SQL/JSON lines or closing delimiters as shell commands when comparing two commands.
 * @param {string} command
 * @returns {string}
 */
export function stripHeredocs(command) {
  const lines = (command || '').split('\n');
  if (lines.length < 2) return command || '';
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const enders = [];
  for (const line of lines) {
    if (enders.length) {
      if (line.replace(/^\t+/, '').trim() === enders[0]) enders.shift();
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(/<<-?\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][A-Za-z0-9_]*))/g)) {
      const tag = m[1] ?? m[2] ?? m[3];
      if (tag) enders.push(tag);
    }
  }
  return out.join('\n');
}

/**
 * The parts of a command that do the work: `commandParts` without heredoc bodies or the output
 * filters behind a pipe (`| head -40`), which say nothing about what failed or what fixed it.
 * @param {string} command
 * @returns {string[][]}
 */
function mainParts(command) {
  /** @type {string[][]} */
  const out = [];
  for (const segment of stripHeredocs(command).split(/&&|\|\||;|\n/)) {
    segment.split('|').forEach((stage, i) => {
      const words = commandParts(stage)[0] ?? [];
      if (words.length && !(i > 0 && OUTPUT_FILTERS.has(words[0]))) out.push(words);
    });
  }
  return out;
}

/** Programs whose exit code 1 only means "the inputs differ", not that something broke. */
const COMPARERS = new Set(['diff', 'cmp']);

/**
 * A failed command that most likely only reported a difference: it runs diff or cmp,
 * and the error does not show an exit code above 1 (2 is diff's own trouble, a missing file).
 * @param {string} command
 * @param {string} error
 * @returns {boolean}
 */
export function comparisonOnly(command, error) {
  if (/^\s*Exit code (?!1\b)\d+/i.test(error || '')) return false;
  return mainParts(command).some((words) => COMPARERS.has(words[0]));
}

/**
 * The tool call never ran or was cut off externally: a permission prompt was denied, the user
 * declined, a hook or one of Claude Code's own checks blocked it, a memory guard denied it, or
 * the process timed out / was killed by a signal (SIGINT 130, SIGKILL 137, SIGALRM 142, SIGTERM
 * 143, SIGURG 144, GNU timeout 124). None of these are project-rule command failures.
 * @param {string} error
 * @returns {boolean}
 */
export function neverRan(error) {
  return /^\s*(?:Permission (?:to use|for)\b|The user doesn't want to (?:proceed|take this action)|<tool_use_error>|Claude Code's [\w ]{0,40}check|(?:PreToolUse:\w+ )?hook error|Hook PreToolUse\b|Exit code (?:124|130|137|142|143|144)\b|Command timed out\b)|\bThis would keep a secret\b|\btimed out after \d|Why: [^\n]*\[[\w-]+\]\s*$/i.test(error || '');
}

/**
 * Parts that move around, print, or are shell syntax/control flow, never the work:
 * two commands that share only these are not similar.
 */
const NOT_THE_WORK = new Set([
  'cd', 'pushd', 'popd', 'echo', 'printf', 'pwd', 'sleep', 'export', 'source', '.', 'true', 'false',
  ':', 'set', 'clear', 'date', 'umask', 'local', 'readonly', 'unset', 'shift', 'trap', 'wait',
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac',
  'exit', 'return', 'break', 'continue', '{', '}', '(', ')', '!',
]);

/** Programs whose exit code 1 only means "found nothing". */
const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ls', 'find', 'which', 'test', '[', '[[']);

/**
 * A failed command that was most likely exploring, not running a wrong command: it exited 1
 * (not 127 "command not found", not 2) and either its last part is a search that found
 * nothing (`grep`, `git grep`, `ls`, `which`) or it is a script (a heredoc, or more than three
 * parts), where exit 1 is the script's own "no" and says nothing about how the project works.
 * @param {string} command
 * @param {string} error
 * @returns {boolean}
 */
export function exploratoryFailure(command, error) {
  if (!/^\s*Exit code 1\b/i.test(error || '')) return false;
  if (/<<-?\s*['"]?\w/.test(command || '')) return true;
  const parts = mainParts(command);
  if (parts.length > 3) return true;
  const last = parts[parts.length - 1] ?? [];
  return SEARCHES.has(last[0]) || (last[0] === 'git' && last[1] === 'grep');
}

/**
 * Two commands are similar when some pair of normalised parts is equal, or has
 * the same arguments with a different program (`npm install` vs `yarn install`).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function similarCommands(a, b) {
  const work = (/** @type {string[][]} */ parts) => parts.filter((w) => !NOT_THE_WORK.has(w[0]));
  const ma = mainParts(a);
  const mb = mainParts(b);
  // two commands that are nothing but `cd`/`echo` parts are still compared on those (a corrected path)
  const [pa, pb] = work(ma).length && work(mb).length ? [work(ma), work(mb)] : [ma, mb];
  for (const x of pa) {
    for (const y of pb) {
      if (x.join(' ') === y.join(' ')) return true;
      if (x.length > 1 && y.length > 1 && x.slice(1).join(' ') === y.slice(1).join(' ')) return true;
      if (x[0] === y[0] && x.length === y.length && x.length > 1 && x.filter((w, i) => w !== y[i]).length === 1) return true;
      const [long, short] = x.length > y.length ? [x, y] : [y, x];
      if ((long.length === short.length + 1 || long.length === short.length + 2) && long.slice(long.length - short.length).join(' ') === short.join(' ')) return true; // a runner put in front
      if (long.length === short.length + 1) {
        const extra = long.findIndex((w, i) => w !== short[i]);
        const at = extra === -1 ? long.length - 1 : extra;
        if (long[at].startsWith('-') && [...long.slice(0, at), ...long.slice(at + 1)].join(' ') === short.join(' ')) return true;
      }
    }
  }
  return false;
}

/**
 * Collapse whitespace and cut to n characters.
 * @param {string} text
 * @param {number} n
 * @returns {string}
 */
export function clip(text, n) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
