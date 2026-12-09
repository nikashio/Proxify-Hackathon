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
 * Escape a literal string for RegExp.
 * @param {string} s
 * @returns {string}
 */
export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 32-bit FNV-1a hash (unsigned): fast, stable, zero-dependency key helper.
 * @param {string} text
 * @returns {number}
 */
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Collapse whitespace and ensure trailing sentence punctuation (empty stays empty).
 * @param {string} s
 * @returns {string}
 */
export function sentence(s) {
  const t = (s || '').replace(/\s+/g, ' ').trim();
  return !t || /[.!?]$/.test(t) ? t : t + '.';
}

/**
 * Light stemmer: enough that "tests" ~ "test", "running" ~ "run", "deployed" ~ "deploy".
 * @param {string} word lowercase
 * @returns {string}
 */
function stem(word) {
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
function tokens(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOPWORDS.has(t) && (t.length > 1 || /\d/.test(t))).map(stem);
}

/**
 * The numbers in a text, sorted and joined: two lines that differ only in a
 * number ("module 2" vs "module 3") are not duplicates.
 * @param {string} text
 * @returns {string}
 */
function numberKey(text) {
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
function codeTokens(text) {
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

/**
 * The names a rule is about: paths, file names and code names (`src/lib-calc.js`, `crates/core`,
 * `lib/sinatra`, `rateFor`), lower-case, without quotes, a possessive or a trailing slash.
 * @param {string} text
 * @returns {string[]}
 */
function topicNames(text) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of (text || '').matchAll(/[A-Za-z0-9_@][\w@./-]*[A-Za-z0-9_]/g)) {
    const w = m[0].replace(/'s$/i, '').replace(/[./-]+$/, '');
    if (w.length < 4 || /^v?\d+(?:\.\d+)*$/.test(w)) continue; // a version number is not a name
    // a path, a file name, a snake_case or camelCase name; a hyphenated word or a product name is not one
    if (/[/_]|\.[a-z]{1,5}$|^[a-z]+(?:[A-Z][a-z0-9]+)+$/.test(w) && !/^(?:e\.g|i\.e)$/i.test(w)) out.add(w.toLowerCase());
  }
  return [...out];
}

/**
 * Two rules are about the same thing without saying it the same way (a rule restated in other
 * words, or reversed): they share two names, or one name and two more content words.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function sameTopic(a, b) {
  const na = topicNames(a);
  const nb = new Set(topicNames(b));
  const names = na.filter((n) => nb.has(n));
  if (!names.length) return false;
  if (names.length >= 2) return true;
  const inNames = new Set(names.flatMap((n) => tokens(n)));
  const sb = tokenSet(b);
  let more = 0;
  for (const t of tokenSet(a)) if (sb.has(t) && !inNames.has(t) && t.length > 2) more++;
  return more >= 2;
}

/**
 * How closely two rules share a subject, looser than sameTopic: 0 when unrelated, else the number
 * of content words they share. Two shared words count, or one when it is the first content word of
 * both (the thing both rules are about: "Dates are ISO 8601 strings" and "Dates are unix
 * timestamps"). It only picks rules to show Claude, who judges whether they can both be true.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function relatedScore(a, b) {
  const ta = tokens(a).filter((t) => !NEGATION_TOKENS.has(t));
  const tb = tokens(b).filter((t) => !NEGATION_TOKENS.has(t));
  const n = shared(new Set(ta), new Set(tb));
  if (n >= 2) return n;
  return n === 1 && ta[0] && ta[0] === tb[0] ? 1 : 0;
}

/**
 * The same words with the negation flipped: "Use snake_case for JSON keys" against "Never use
 * snake_case for JSON keys". The opposite rule, not a duplicate.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function negatedRestatement(a, b) {
  const na = NEGATION.test(a.replace(CHATTER, ' '));
  if (na === NEGATION.test(b.replace(CHATTER, ' '))) return false;
  return jaccard(contentSet(a), contentSet(b)) >= 0.8;
}

/** A negation word: a rule and a restatement of it agree on whether something is ruled out. */
const NEGATION = /\b(?:never|not|no|don'?t|doesn'?t|shouldn'?t|mustn'?t|won'?t|can'?t|cannot|isn'?t|avoid|stop|without|instead of)\b/i;
/** Negation words as tokens: compared through NEGATION, not counted as content. */
const NEGATION_TOKENS = new Set(['never', 'avoid', 'stop', 'without', 'instead', 'don', 'doesn', 'dont', 'doesnt', 'shouldn', 'mustn', 'won', 'cannot', 'isn']);
/** Negations that are conversation, not part of the rule: "No, ...", "don't forget", "don't worry". */
const CHATTER = /^\s*(?:no|nope|nah)\s*[,.!:]\s*|\b(?:don'?t|do not)\s+(?:worry|forget)\b|\bno (?:problem|worries)\b|\bnot sure\b/gi;
/** An example in brackets ("(e.g. `uv pip install -r requirements.txt`)") illustrates a rule and is not part of it. */
const EXAMPLE = /\s*\((?:e\.?g\.?|for example|for instance|such as)[,:]?\s[^)]*\)/gi;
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
  return typedCodeTokens(rule).every((c) => new RegExp(`(?<![\\w@./-])${escapeRegExp(c)}(?![\\w@-]|\\.\\w)`).test(typed.lower));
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
  rule = rule.replace(EXAMPLE, '');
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

// "we agreed", "we've decided.", "Dana and I agreed"; not "the features we agreed on." or "we agreed on: ..."
const WE_AGREED = /\b(?:we|\w+ and I)(?:'ve| have)?\s+(?:all\s+)?(?:decided|agreed|chose|settled on|standardi[sz]ed on)\b(?!\s*(?:on|upon)\s*(?:[.,;:!?)]|$))/i;
const DECIDED_THAT = /\b(?:decided|agreed)\s+(?:to|that|on)\b(?!\s*(?:[.,;:!?)]|$))/i;
const FROM_NOW_ON = /\b(?:from now on|going forward|from here on|henceforth)\b/i;

/** Explicit agreement, decision or standing-rule language: strong evidence. */
const STRONG = [
  WE_AGREED,
  /\b(?:team|we)\s+(?:decision|agreement|convention|policy)\b/i,
  DECIDED_THAT,
  FROM_NOW_ON,
  /\bthe (?:rule|convention|policy) (?:is|here is)\b/i,
  /\b(?:our|the project's|this repo's|the team's) (?:convention|policy|rule)\b/i,
];

/** The STRONG forms that are a decision even inside a request ("can you ... from now on", "let's ..., we agreed"). */
const DECISION_WORDS = [WE_AGREED, DECIDED_THAT, FROM_NOW_ON];

const KEEP_VERB = String.raw`(?:add|write|put|save|record|create|define|establish|make|turn)`;
const FILLER = String.raw`(?:it|this|that|these|those|them|a|an|the|one|new|proper|hard|clear|standing|global|permanent|as|into|in|to)`;

/**
 * A request to keep a rule for later. "rule(s)"/"convention(s)" after a keep verb counts only when
 * what follows says what the rule is (that, ":", saying, about, for you/claude/this repo/the project,
 * "for X Y:", so, to make sure/ensure/prevent ...) or the sentence ends there, so "add a rule to the
 * CSS", "turn the rules off", "the rules of poker" and "create a convention booth" are not requests.
 */
const RULE_FORMS = [
  new RegExp(String.raw`\b${KEEP_VERB}\b(?:\s+${FILLER}){0,4}\s+(?:rules?|conventions?)\b(?!\s+(?:off|on|page|table|type|parser|engine|violation|of thumb|file|set|id|list|name)s?\b)(?=\s*(?::|$|[.!?]|that\b|saying\b|about\b|for\s+(?:you|claude|this repo|the project)\b|for(?:\s+[\w-]+){1,3}\s*:|so\b|to\s+(?:make sure|ensure|prevent|avoid|stop|always|never)\b))`, 'i'),
  // "add this as a rule", "keep it as a hard rule" (not "As a rule, ..." opening a sentence)
  /\b(?:it|this|that|these|those|them)\s+as an? (?:hard |new |standing |permanent |global )?rule\b/i,
  // "put that in CLAUDE.md", "remove that from all agent and claude md files"
  /\b(?:add|write|put|save|record|remove|delete|drop|update|change)\b[^.!?\n]{0,40}\b(?:in|to|into|from)\s+(?:the |your |main |our |all |every |both )?(?:\w+ and )?(?:claude|agents?)(?:\.| )?md\b/i,
  // "i want a proper CLAUDE.md rule for this"
  /\b(?:want|need|add|write|create|make)\b[^.!?\n]{0,40}\b(?:claude|agents?)(?:\.| )?md\s+(?:rules?|conventions?)\b/i,
];
/** A request to keep something in the assistant's memory; not when the memory is RAM (MACHINE_MEMORY). */
const MEMORY_FORMS = [
  // "save this in your memory", "add a rule to the project's memory"
  /\b(?:add|write|put|save|record|store|keep)\b(?:\s+[\w']+){0,4}?\s+(?:in|to|into)\s+(?:your|claude's|the project's|project)\s+memory\b/i,
  // "put this in memory.", "add a rule in memory so that ..."
  /\b(?:add|write|put|save|record|store|keep)\s+(?:it|this|that|these|those|them|(?:a|this|that) (?:rule|note|reminder))\s+(?:in|to|into)\s+(?:(?:the|your|main|project)\s+)?memory\b(?=\s*(?::|$|[.!?]|that\b|so\b))/i,
];

/** "memory" that is RAM or storage, not a memory of rules. */
const MACHINE_MEMORY = /\b\d+\s*(?:[kmgt]i?b|gigs?|megs?)\b|\b(?:buffer|heap|cache|disk|ram|snapshot|results?|rows)\b/i;
/** "don't add this to memory", "no need to save this as a rule". */
const NEGATED_KEEP = /\b(?:don't|dont|do not|no need to|never|not)\s+(?:(?:ever|really|bother to|need to)\s+)?(?:add|write|put|save|record|make|create|define|establish|turn|store|keep)\b/i;
/** A question about what was done, not a request: "what did you add to memory?", "did you add the rule?". */
const ASK_START = /^\s*(?:(?:ok(?:ay)?|so|and|but|wait)[, ]+)?(?:what|why|did|do|does|should (?:i|we)|where|which|how|who|when|whose|is|are|was|were|have|has)\b/i;

/**
 * Does this sentence ask to keep a rule? Not when negated or when it asks about one.
 * @param {string} s
 * @returns {boolean}
 */
function ruleRequest(s) {
  const x = s.replace(/\bnever ?mind\b/gi, ' ');
  const rule = RULE_FORMS.some((re) => re.test(x));
  const memory = !MACHINE_MEMORY.test(x) && MEMORY_FORMS.some((re) => re.test(x));
  return (rule || memory) && !NEGATED_KEEP.test(x) && !ASK_START.test(x);
}

/**
 * The user says not to keep something: "don't add this to memory", "no need to save this as a rule".
 * @param {string} s
 * @returns {boolean}
 */
function keepDeclined(s) {
  return NEGATED_KEEP.test(s) && /\b(?:memory|rules?|conventions?|claude(?:\.| )?md|agents?(?:\.| )?md)\b/i.test(s);
}

/** "always" and "never", and the misspellings docs/CONTRACT.md lists. */
const STANDING_WORD = /\b(?:always|alway|alwy|alwys|allways|alwasy|alwyas|never)\b(?!-)/gi; // not "always-on"

/** "Whenever you X, do Y" reads like "always"; "whenever you're ready" and "every time I run it" do not. */
const WHENEVER = /\b(?:whenever|every ?time|each time)\s+(?:you|we)\b(?!'re ready|\s+are ready|\s+can\b|\s+get a (?:chance|minute|moment)|\s+have (?:a )?(?:time|minute|moment|second)|\s+(?:want|like)\b)/i;

/** How far around "always"/"never" the detector looks. A fixed window keeps it linear in the prompt. */
const WINDOW = 48;

/** Right before the word: an order whatever follows ("should always", "make sure to never", "can you always"). */
const ORDER_BEFORE = /(?:\b(?:should|must|shall|please|let's|let us)\s+(?:be\s+)?|\b(?:make sure|remember|need|have|want you|like you|be sure)\s+to\s+|\b(?:can|could|would|will) you\s+(?:please\s+)?)$/i;
/** Right before the word: the start of an order ("Always tabs, never spaces", "..., and never put"). */
const CONNECTOR_BEFORE = /(?:^[\s*•\-–\d.)]*|[,;:]\s*|\b(?:and|but|so|please|ok|okay|also|then)\s+)$/i;
/** Right before the word: a past or perfect form, or a negation ("was always", "has never", "did not", "not always"). */
const PAST_BEFORE = /\b(?:was|were|been|has|have|had|did|could|would|used to|was not|did not|cannot|can't|wasn't|weren't|hasn't|haven't|hadn't|didn't|couldn't|wouldn't|not|isn't|aren't|doesn't|don't|won't)\s+(?:also\s+|still\s+|just\s+|really\s+|ever\s+)?$|\bso (?:that )?(?:we|you|it|they) $/i;
/** Right before the word: a present-tense statement ("prices are always stored in cents"). */
const PRESENT_BEFORE = /\b(?:is|are|am|can|may|might|will|'ll|does|do)\s+(?:also\s+|still\s+|just\s+|really\s+)?$/i;
/** Right after the word: a past-tense verb ("it never came back", "we never deployed it"). */
const PAST_AFTER = /^\s+(?:came|went|got|gave|took|made|knew|saw|ran|sent|left|told|found|became|kept|held|paid|built|been|seen|done|gone|said|thought|felt|heard|meant|brought|bought|caught|taught|wrote|spoke|broke|chose|fell|led|fed|did|had|was|were|(?!(?:em|im)bed\b)[a-z]{2,}[^e\W]ed|[a-z]+ied)\b/i;
/** Right after the word: a third-person present verb ("the API always returns ...", "the frontend never talks ..."). */
const PRESENT_AFTER = /^\s+[a-z]+[^su\W']s\b/i;
/** Right after the word: the end of the clause, so it modifies an order before it ("use the lint skill always when ..."). */
const TRAILING_AFTER = /^\s*(?:$|[.,;:!?)]|(?:when|whenever|before|after|if|unless|for|in|on|with|while|from|first)\b)/i;
/** A predicate that describes a fault: a symptom, not a rule ("the page always 404s", "it's always empty"). */
const SYMPTOM = /\b(?:broken|breaks|failing|fails?|failed|crash(?:es|ed|ing)?|empty|null|undefined|slow|stuck|wrong|flaky|an issue|a problem|errors?|404s?|500s?|times? out|hangs?|loops?)\b/i;
/**
 * A clause that opens with a preposition or a common imperative verb has no subject of its own: an
 * "always"/"never" in it belongs to an order ("use pnpm always", "for this project never add it").
 */
const NO_SUBJECT = /^(?:for|in|on|at|with|from|across|throughout|inside|within|during|use|run|add|keep|make|write|put|check|test|commit|push|deploy|ask|call|name|format|follow|send|update|create|remove|delete|include|set|start|stop|read|try|give|take|tell|open|close|save|build|install|review|apply|wrap|mark|log|print|merge|rebase|squash|sign|tag|link|reply|respond|answer|double-check|verify|validate|confirm|load|pick|choose|treat|default|prefix|end|begin|show|hide|go)$/i;
/** A subject whose sentence reports how something behaves. */
const REPORT_SUBJECT = /^(?:it|it's|its|this|that|that's|these|those|there|there's|which|what|he|she|he's|she's)$/i;
/** The word before "always"/"never", past any auxiliary or adverb: "it will never", "make sure that it always". */
const REPORT_PRONOUN_BEFORE = /\b(?:it|this|that|there|he|she)(?:'s)?\s+(?:(?:will|can|could|would|may|might|does|do|is|seems to|tends to|just|still|also|really)\s+)*$/i;
/** Words that open a clause: the subject is the first word after the last of them. */
const CLAUSE_BREAK = /[,;:()]|\b(?:and|but|so|because|when|whenever|if|which|while|since|though|although|why|where|how|until|unless)\b/gi;

/** A clause that opens with a thing as its subject reports how that thing behaves ("the db locks up", "it crashes"). */
const THING_SUBJECT = /^(?:the|a|an|it|it's|its|this|that|that's|these|those|there|there's|my|our|their|everything|nothing|something)\b/i;
/** A clause that asks for a diagnosis: a task about a fault, not a rule ("..., investigate", "..., look into it"). */
const DIAGNOSE = /^(?:please\s+)?(?:investigate|debug|diagnose|look (?:into|at)|figure out|find out|(?:check|see) why|fix (?:it|this|that))\b/i;
/** Words that only join a clause to the one before it. */
const LEAD_IN = /^(?:(?:and|but|so|also|then|ok|okay|well|please)[,\s]+)+/i;

/**
 * Is "whenever you X" (or "every time we X") an order? It is when the clause it hangs on tells
 * someone what to do ("run the linter whenever you touch src/", "every time we add an endpoint,
 * document it"). It is not when that clause reports how a thing behaves ("the page crashes
 * whenever you resize it", "every time we deploy, the cache goes stale") or asks for a diagnosis
 * ("whenever we run migrations the db locks up, investigate").
 * @param {string} s
 * @returns {boolean}
 */
function wheneverOrder(s) {
  s = s.replace(/\([^()]*\)/g, ' '); // a list in brackets holds commas of its own
  const m = WHENEVER.exec(s);
  if (!m) return false;
  const before = s.slice(0, m.index).replace(/^[\s*•\-–\d.)]*/, '');
  if (before.trim() && !/[,;:]\s*$/.test(before)) {
    // the clause stands before it: "<clause> whenever you X"
    const clause = (before.split(/[,;:]/).pop() ?? '').trim().replace(LEAD_IN, '');
    return !THING_SUBJECT.test(clause);
  }
  // the clause follows it: "whenever you X, <clause>"
  const comma = s.indexOf(',', m.index + m[0].length);
  if (comma === -1) return true;
  const clause = s.slice(comma + 1).trim().replace(LEAD_IN, '');
  return !THING_SUBJECT.test(clause) && !DIAGNOSE.test(clause);
}

/**
 * Is there a standing "always"/"never"/"whenever you" in this sentence, and is it an order
 * ("Always tabs, never spaces", "you should never ...") or a statement of how the project is
 * ("prices are always stored in cents", "the API always returns ISO dates")? A report of what
 * happened or of a fault ("it never came back", "this was always flaky", "it's always broken")
 * is neither. With `orderOnly`, only the forms that are an order whatever surrounds them count.
 * @param {string} s
 * @param {boolean} [orderOnly]
 * @returns {'order' | 'statement' | null}
 */
function standing(s, orderOnly = false) {
  if (!orderOnly && wheneverOrder(s)) return 'order';
  /** @type {'statement' | null} */
  let found = null;
  for (const m of s.matchAll(STANDING_WORD)) {
    const i = m.index ?? 0;
    const end = i + m[0].length;
    const before = s.slice(Math.max(0, i - WINDOW), i);
    const after = s.slice(end, end + WINDOW);
    const atStart = i <= WINDOW && /^[\s*•\-–\d.)]*$/.test(before);
    // a misspelling used as a noun: "fix the alwys typo", "the alway route"
    if (!/^(?:always|never)$/i.test(m[0]) && /\b(?:the|a|an|this|that|your|my|our)\s+$/i.test(before)) continue;
    if (ORDER_BEFORE.test(before)) return 'order';
    // "Never exceed three attempts" and "..., never exceed" are orders; a past form after it ("never seen this",
    // "..., never triaged because ...") or a fault ("..., but always fails on CI") reports what happened
    const reported = PAST_AFTER.test(after) || (!atStart && SYMPTOM.test(after.split(/[,;.!?]/)[0]));
    if (!reported && (atStart || (!PAST_BEFORE.test(before) && CONNECTOR_BEFORE.test(before) && i > 0))) {
      if (atStart || !orderOnly || /(?:please|[,;:])\s*$/i.test(before)) return 'order';
      continue;
    }
    if (orderOnly) continue;
    if (PAST_BEFORE.test(before)) continue;
    const clause = before.split(CLAUSE_BREAK).pop() ?? '';
    const subject = (clause.trim().match(/^[\w']+/) ?? [''])[0];
    if (REPORT_SUBJECT.test(subject) || REPORT_PRONOUN_BEFORE.test(before)) continue;
    if (SYMPTOM.test(after.split(/[,;.!?]/)[0])) continue;
    if (PRESENT_BEFORE.test(before)) { found = 'statement'; continue; } // "prices are always stored in cents"
    if (PAST_AFTER.test(after)) continue;
    if (PRESENT_AFTER.test(after)) { found = 'statement'; continue; }
    if (/^(?:we|you)$/i.test(subject)) return 'order'; // "we always squash merge"
    if (NO_SUBJECT.test(subject)) return 'order'; // "use pnpm always", "for this project never add it"
    if (TRAILING_AFTER.test(after) && !/\b[a-z]+(?:[^su\W]s|ed)\s+$/i.test(before)) return 'order'; // "use the lint skill alway when ..."
    found = 'statement';
  }
  return found;
}

/** Sentences that open with a one-off UI or code change: "instead of" there is part of the change. */
const CHANGE_START = /^\s*(?:(?:please|ok(?:ay)?|so|and|also|now)[, ]+)?(?:show|fix|add|change|make|move|put|set|display|replace|render|swap|use the \w+ (?:icon|image|text|label))\b/i;

/** Softer signals: worth a nudge, never a Stop block. */
const WEAK = [
  /\b(?:mustn't|shouldn't|should not|avoid|prefer|only ever|no longer)\b/i,
  /(?:^|[,;:(]\s*|\b(?:and|but|so|also|please|ok|okay|then)\s+)(?:do not|don't)\s+\w/i, // an order: "do not X", not "we don't need that"
  /(?<!\bso (?:that )?)\b(?:we|you)\s+(?:don't|do not|never)\s+(?!(?:need|want|like|have|know|think|see|get|mind|care|mean|plan|understand|remember|really|even|maybe|actually|necessarily|since|because|so|and|but|if|yet|just|always|usually|currently|wanna|feel|believe|agree|recall|hear|got)\b)(?![a-z]+ed\b)[a-z]{3,}\b(?!\s*(?:[,!?]|\.(?:\s|$)|$))/i, // a team habit: "we don't use default exports"
  /\bI\s+(?:don't|do not)\s+want\s+(?:you|any|to see)\b/i,
  /\b(?:instead of|rather than)\b/i, // a preference (not in a sentence that opens with a one-off change, see below)
  /\b(?:in|across|for|throughout) (?:this|our) (?:repo|repository|project|codebase|code base|monorepo)\b|\bfor everything\b/i, // project-wide scope (see below)
  /\b(?:make sure|ensure)\b[^.!?]{0,60}\b(?:stays?|remains?)\b|\bmust(?:n't| not)?\s+(?:keep|stay|remain)\b/i, // an invariant
  /^(?:all|every|each|any|no)\b[^.!?]*\bmust\b|\b(?:you|we|[\w-]+s)\s+must\s+(?:not|always|never|be|use|stay|have|run|pass|include|go|live|get)\b/i, // an invariant with must
  /\b(?:make sure|ensure)\s+(?:that\s+)?(?:every|all|any|each)\b(?!\s+(?:of|the|three|two|four|five)\b)/i, // "make sure every route checks the session"
  // a habit for output written again and again: "write commit messages in ...", "name branches as ..."
  /^(?:please\s+)?(?:write|name|format|prefix|title|phrase|word|spell)\s+(?:(?:all|our|your|every)\s+)?(?:[a-z-]+\s+)?(?!this\b|its\b|his\b|us\b|is\b|was\b|has\b|does\b)[a-z-]+s\s+(?:in|with|without|as|using|like)\b/i,
  /^(?:please\s+)?(?:keep|put|store|end|start|sign)\s+(?:(?:all|our|every)\s+(?:[a-z-]+\s+)?[a-z-]+s|(?:commit messages|commits|messages|branches|names|titles|comments|docs|prs|pull requests))\s+(?:in|with|without|as|using|like)\b/i,
  /\blet'?s (?:go with|stick with|switch to|standardi[sz]e on)\b|\bmake\b[^.!?]{1,40}\bthe (?:standard|default|convention)\b/i,
  /\b(?:remember|note)\s+(?:that|this)\b/i,
  /^\s*(?:no|nope|wrong|actually)\s*[,.!:]/i,
  /\bthat(?:'s| is) (?:wrong|not right|not how)\b/i,
  /\b(?:stop|stopped|quit) (?:using|doing|adding|calling)\b/i,
  /\b(?:switched|moved|migrated) (?:to|from|off|away from)\b/i,
  /\bleave\b[^.!?]{0,60}\b(?:alone|untouched|as[- ]is)\b|\bhands off\b/i,
  /\b(?:not|never) directly in\b/i,
  /\bshould (?:always|never|stay|only|keep|remain)\b/i, // a principle said in passing
  /\b(?:keep(?:ing)? in mind|do not forget|don't forget)\b/i,
  /\bonly (?:the|use)\b/i, // an allow-list
  /\b(?:do not|don't)\s+\w+[^.!?]*?\buntil (?:i|we)\b/i, // an approval gate
  /\b(?:treat|take|keep|consider)\s+(?:this|that|it|these|those)\s+as\s+(?:binding|law|a (?:requirement|given|standard))\b/i, // "treat this as binding: ..."
];
const WEAK_PREFERENCE = WEAK[4];
const WEAK_SCOPE = WEAK[5];

/**
 * @param {string} x a sentence
 * @returns {boolean}
 */
function weakSignal(x) {
  return WEAK.some((re) => {
    if (!re.test(x)) return false;
    if (re === WEAK_PREFERENCE) return !CHANGE_START.test(x);
    if (re === WEAK_SCOPE) return /\b(?:use|uses|is|are|stored|lives?|goes|go|we)\b/i.test(x) && !/^\s*(?:(?:please|ok(?:ay)?|so|and|can you|could you)[, ]+)?(?:find|search|fix|grep|look|check|list|count|show)\b/i.test(x);
    return true;
  });
}

/** Said on the side of something else: "btw ...", "fyi ...", "heads up, ...". */
const ASIDE = /^\s*(?:(?:oh|and|also|ok(?:ay)?|anyway)[, ]+)*(?:btw|by the way|fyi|heads[- ]up|quick reminder|reminder|for the record|just so you know)\b[,:]?\s+/i;
/** A hold on something: "don't touch X", "nobody merges", "nothing under X may ...". */
const HOLD = /(?:^|[,;:(]\s*|\b(?:and|but|so|also|please|btw|fyi|then)\s+)(?:(?:do not|don't|never)\s+(?:touch|edit|change|modify|use|merge|push|deploy|run|commit|bump|upgrade|delete|rename|move|add|import|require)\b|(?:nobody|no one|no-one|none of us)\s+(?:ever\s+)?(?:touch|edit|chang|modif|use|merg|push|deploy|run|commit|bump|upgrad|delet|renam|mov)\w*\b|nothing\b[^.!?]{0,60}\b(?:may|must|should|can)\s+(?:ever\s+)?\w+)/i;
/** What bounds a hold: an end condition, or a named file or folder. */
const HOLD_BOUND = /\b(?:until|till|while|as long as|before|once)\b(?! you(?:'re| are)\b)|(?<![\w.])[\w-]+\/[\w./-]*|\b[\w-]+\.(?:md|mdx|js|mjs|cjs|ts|tsx|jsx|json|ya?ml|toml|rb|py|go|rs|php|sql|sh|css|scss|html|lock|txt)\b/i;
/** A limit said as a fact: "max 46 chars", "at most 3 retries". */
const LIMIT = /\b(?:max|maximum|at most|at least|min|minimum|no more than|no less than|capped at|limited to)\b/i;

/**
 * A hold with what bounds it ("don't touch DESIGN.md until the branch is merged", "nobody
 * touches lib/base.rb until v4 is tagged"): a rule for later sessions, not for this task.
 * @param {string} x a sentence
 * @returns {boolean}
 */
function boundedHold(x) {
  return HOLD.test(x) && HOLD_BOUND.test(x) && !taskScoped(x);
}

/**
 * A rule said on the side of something else ("btw we only ever ...", "fyi seoTitle is max 46 chars").
 * @param {string} x a sentence
 * @returns {boolean}
 */
function asideRule(x) {
  if (!ASIDE.test(x) || taskScoped(x)) return false;
  const body = x.replace(ASIDE, '');
  return standing(body) !== null || weakSignal(body) || HOLD.test(body) || LIMIT.test(body);
}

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
const MACHINE_SENT = /^\s*(?:\[[^\]\n]{0,160}\bnot (?:from )?the user\b[^\]\n]{0,160}\]|\[T3 Code:[^\n\]]{0,240}\]|\[User attached one or more files without additional text\.[^\n\]]{0,200}\]|\[SYSTEM NOTIFICATION\b|<(?:scheduled-task|task-notification|ci-monitor-event|side-sessions-event|cross-session-message|wake)\b|Delegated task node:|Update on pull request #\d+\b[^\n]{0,200}\bwatching\b|Context handoff\b|(?:Background|Task) \(from the session that started this one\)|Continue where you left off\.\s*(?:$|Your last turn was cut short\b)|(?:This is|From) the orchestrator\b|Act as (?:the|an?) [\w -]{0,40}(?:agent|reviewer|implementer)\b|You are (?:now )?[a-z]+ing )/i;

/** T3 Code / harness attachment or thread reference header lines prepended ahead of the user's text. */
const LEADING_REF_LINE = /^\s*\[(?:File|Thread|Image|Terminal):[^\n\]]{1,260}\]\s*(?:\n+|$)/i;

/** Text the user pasted from somewhere else (the closing tag may carry the id, or be cut off): someone else's words, not the user's rule. */
const PASTED = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)/gi;
/** A fenced code block (closed, or cut off at the end of the prompt): code or config, not the user's words. */
const FENCED = /```[\s\S]*?(?:```|$)/g;

/**
 * Words the user quoted: a run of three or more lines quoted with ">", a passage of 40 or more
 * characters inside a pair of double quotes (pairs are matched left to right, so the text between
 * two short literals stays), and a prompt that opens with a double quote that is never closed and
 * runs 40 or more characters. Someone else's words too.
 */
const QUOTE_LINES = /(?:^[ \t]*>.*(?:\n|$)){3,}/gm;
const QUOTE_PAIR = /"[^"\n]*"|“[^”\n]*”/g;
const LONG_QUOTE = 42; // 40 characters plus the two quote marks
const OPEN_QUOTE = /^\s*["“][^"”]{40,}$/;

/** A note the app adds to the prompt (a forked side chat's notice, for one): never the user's words. */
const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;

/** Above this many characters a prompt is a brief or a paste: at most a weak signal, never a Stop hold. */
const LONG_PROMPT = 2000;

/**
 * Above this many characters (about 80 words) a prompt is a long dictation or a task spec, where "always" and "never"
 * mostly describe the task: only explicit decision language (STRONG, a rule request) is strong there.
 */
const SPEC_PROMPT = 500;

/**
 * A long prompt with the structure of a task brief: two or more backtick spans and a file path, a
 * Markdown heading at the start of a line, a "Repo:"/"Branch:"-style field line, or a fenced block.
 * Its "always", "never" and "do not" are orders for that task.
 * @param {string} p quote-stripped text
 * @param {boolean} fenced the typed text had a fenced block
 * @returns {boolean}
 */
function briefShape(p, fenced) {
  if (fenced) return true;
  if (/^#{1,6}\s+\S/m.test(p)) return true;
  if (/^\s*(?:repo|repository|branch|base|task|goal|context|scope|files?|ticket|issue|pr|acceptance(?: criteria)?|steps|deliverables?|constraints)\s*:/im.test(p)) return true;
  const spans = (p.match(/`[^`\n]+`/g) ?? []).length;
  const path = /(?:^|[\s(`])~?\.{0,2}\/?[\w.-]+\/[\w.-]+/.test(p);
  return spans >= 2 && path;
}

/** One-off requests, retractions and loop bounds: never a rule. */
const ONE_OFF = /^\s*(?:(?:ok(?:ay)?|so|and|alright)[, ]+)?(?:can we|can you|could you|give me|show me|write me|explain|teach me|let'?s(?! (?:go with|stick with|switch to|standardi[sz]e on|always|never|make\b[^.!?]{1,40}\bthe (?:standard|default|convention)\b)))\b/i;
/** A polite request that may end in "?" and still carry a standing order: "can you always use pnpm here?". */
const POLITE = /^\s*(?:(?:ok(?:ay)?|so|and|alright|also|please)[, ]+)?(?:(?:can|could|would|will) you|can we|could we)\b/i;
const RETRACTION = /\b(?:never ?mind|wrong chat|another chat|start (?:again|over))\b/i;
const LOOP_BOUND = /\b(?:iterate|run|keep going|loop|continue|repeat)\s+until\b/i;

/** Sentences about the current task or the shape of the answer. */
const TASK_SCOPED = /\b(?:for this (?:change|task|pr|file|fix|ticket|commit)|in this (?:file|change|pr|commit|function)|this time|anything else|answer in|reply in|respond in|in (?:one|two|three|four|five|a few|\d+) (?:sentence|line|word|paragraph|bullet)s?|(?:write|show|add) (?:any |the )?code|never mind|nevermind|for now|right now|keep it short|be brief)\b/i;
/** "just" as in "just get the build green" is about this task; "just like", "just as" and "just so you know" are not. */
const JUST = /\bjust\b(?! so you know\b| like\b| as\b)/i;

/**
 * Is this sentence about the task at hand only? A "just" scopes its own clause: "just never touch
 * that file" is about this task, but "Never use any, just write a real interface" still states
 * its rule in the first clause.
 * @param {string} x
 * @returns {boolean}
 */
function taskScoped(x) {
  if (TASK_SCOPED.test(x)) return true;
  if (!JUST.test(x)) return false;
  return !x.split(/[,;:]/).some((c) => !JUST.test(c) && standing(c.trim(), true) === 'order');
}

const QUESTION_START = /^\s*(?:what|why|how|where|when|who|whom|which|whose|does|do|did|is|are|was|were|can|could|should|would|will|shall|may|might|have|has)\b(?!\s*not\b|n't)/i;

/**
 * @param {string} sentence
 * @returns {boolean}
 */
function isQuestion(sentence) {
  return /\?\s*$/.test(sentence) || QUESTION_START.test(sentence);
}

/**
 * The text the user typed: curly apostrophes made straight, pasted blocks, fenced code and quoted
 * passages removed.
 * @param {string} raw
 * @returns {{ typed: string, p: string, fenced: boolean }}
 */
function typedText(raw) {
  // negations typed without their apostrophe ("dont", "doesnt": dictated or fast-typed) read like the spelled form
  const typed = raw.replace(/[’‘]/g, "'").replace(/\b(do|does|did|should|must|is|are|was|ca)nt\b/gi, "$1n't")
    .replace(/\b(?:don't|do not)\s+ever\b/gi, 'never').replace(PASTED, ' ').trim(); // "don't ever" reads like "never"
  const fenced = /```/.test(typed);
  const p = typed
    .replace(FENCED, ' ')
    .replace(QUOTE_LINES, ' ')
    .replace(QUOTE_PAIR, (q) => (q.length >= LONG_QUOTE ? ' ' : q))
    .replace(OPEN_QUOTE, ' ')
    .trim();
  return { typed, p, fenced };
}

/**
 * The prompt without the app's system reminders.
 * @param {string} prompt
 * @returns {string}
 */
function withoutReminders(prompt) {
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
  const { typed, p, fenced } = typedText(raw);
  if (!p || MACHINE_SENT.test(p)) return null;
  const spec = typed.length > SPEC_PROMPT;
  const signal = signalOf(p, spec, spec && briefShape(p, fenced));
  return signal === 'strong' && typed.length > LONG_PROMPT ? 'weak' : signal;
}

/** What a freeze or a hold may name as its end: a release event, a version, a day or a date. */
const DURABLE_END = String.raw`(?:tag(?:ged)?|releas(?:e|ed|es)|ship(?:s|ped)?|merg(?:e|ed|es)|lands?|landed|launch(?:es|ed)?|upgrad(?:e|ed|es)|migrat(?:e|ed|es|ion)|audit|sign[- ]?off|go(?:es)? live|cutover|v?\d+\.\d+(?:\.\d+)?|v\d+|(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|january|february|march|april|june|july|august|september|october|november|december|\d{4}-\d\d-\d\d|next (?:week|month|sprint|release|quarter)|end of (?:the )?(?:day|week|month|sprint|quarter|year))`;
const FREEZE_UNTIL = /(?:^|[,;:]\s*|\b(?:code|feature|merge|deploy|release|change|a|the)\s+)freeze\b(?:[^.!?\n]|\.(?=\S)){0,140}?\b(?:until|till)\b/i;
const HOLD_UNTIL = new RegExp(String.raw`\b(?:hold off|do not|don['’]?t|never|no (?:edits?|changes?|commits?|merges?|deploys?|pushes|releases?))\b(?:[^.!?\n]|\.(?=\S)){0,140}?\b(?:until|till)\b(?:[^.!?\n]|\.(?=\S)){0,80}?\b${DURABLE_END}\b`, 'i');
const VERSION_BOUND = /\b(?:we(?:'re|’re| are)|this (?:repo|project|app|service) is)\s+(?:still\s+|currently\s+)?on\s+(?!the\b|a\b|an\b|my\b|it\b|call\b|track\b|top\b|time\b)[A-Za-z][\w@./-]*\s+v?\d+(?:\.\d+)*\b(?!\s+(?:nights?|days?|weeks?|hours?|times?|people|of)\b)/i;
const ORDER_WORD = /\b(?:always|never|keep|use|don['’]?t|do not|must|only)\b/i;

/**
 * A freeze or a hold that names when it ends ("freeze on src/x until the v2 tag is out", "hold
 * off on sitemaps until friday"), or a rule bound to a dependency version ("as long as we're on
 * Next 16, keep ..."): a rule for every session until then, not for this task.
 * @param {string} x one sentence
 * @returns {boolean}
 */
function namedEnd(x) {
  return FREEZE_UNTIL.test(x) || HOLD_UNTIL.test(x) || (VERSION_BOUND.test(x) && ORDER_WORD.test(x));
}

/**
 * @param {string} p a prompt the user typed, pasted, fenced and quoted text removed
 * @param {boolean} spec the prompt is long enough to be a dictation or a task spec
 * @param {boolean} brief it is long and shaped like a task brief
 * @returns {'strong' | 'weak' | null}
 */
function signalOf(p, spec, brief) {
  const all = p.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const strongWords = (/** @type {string} */ x) => STRONG.some((re) => re.test(x));
  if (RETRACTION.test(p) && !all.some((x) => strongWords(x) || ruleRequest(x))) return null;
  if (all.some(ruleRequest)) return 'strong'; // asked to keep a rule, even as "can you add a rule ...?"; over 2,000 characters it is weak
  const tagged = all.filter((x) => CONFIRMATION_TAG.test(x));
  const sentences = all.filter((x) => !CONFIRMATION_TAG.test(x) && !LOOP_BOUND.test(x));
  if (!sentences.length) return tagged.length ? 'weak' : null;
  // explicit decision language wins over everything below, also inside a "can you ..." request
  const decisive = (/** @type {string} */ x) => (ONE_OFF.test(x) || POLITE.test(x) ? DECISION_WORDS.some((re) => re.test(x)) : strongWords(x));
  if (sentences.some((x) => !/\?\s*$/.test(x) && !ASK_START.test(x) && decisive(x))) return brief ? 'weak' : 'strong';
  // a freeze or a hold that names its end, or a rule bound to a version, also beside a question
  if (!brief && sentences.some((x) => !/\?\s*$/.test(x) && !ASK_START.test(x) && namedEnd(x))) return spec ? 'weak' : 'strong';
  // a request that carries a standing order: "can you make sure to always use the skill", "can you always use pnpm here?"
  const request = (/** @type {string} */ x) => POLITE.test(x) || (!/\?\s*$/.test(x) && (QUESTION_START.test(x) || ONE_OFF.test(x)));
  if (!brief && sentences.some((x) => request(x) && !taskScoped(x) && standing(x, true) === 'order')) return spec ? 'weak' : 'strong';
  if (sentences.every((x) => ONE_OFF.test(x) || /^\s*should (?:we|i)\b/i.test(x))) return tagged.length ? 'weak' : null;
  const statements = sentences.filter((x) => !isQuestion(x) && !ONE_OFF.test(x));
  const hedgeless = (/** @type {string} */ x) =>
    x.replace(/\b(?:i|we)\s+(?:don't|do not)\s+(?:know|understand|see|get|think|remember|care)\b/gi, '').replace(/\bnever ?mind\b/gi, '');
  if (brief) {
    // a task brief: its orders are for the task, but a sentence that opens with Always/Never may be a standing rule
    if (tagged.length || statements.some((x) => /^[\s*•\-–\d.)]*(?:always|never)\b/i.test(x))) return 'weak';
    return null;
  }
  let order = false;
  let statement = false;
  for (const x of statements) {
    if (taskScoped(x)) continue;
    const kind = standing(hedgeless(x));
    if (kind === 'order') order = true;
    else if (kind === 'statement') statement = true;
  }
  if (order) return spec ? 'weak' : 'strong';
  if (statements.length < sentences.length) {
    // a question, and the rest shapes its answer: unless it is plainly a rule said on the side
    // ("btw we never ...") or a hold with its bound ("don't touch X until Y")
    const besides = statements.some((x) => !keepDeclined(x) && (boundedHold(hedgeless(x)) || asideRule(hedgeless(x))));
    return tagged.length || besides ? 'weak' : null;
  }
  if (tagged.length || statement) return 'weak';
  for (const x of statements) {
    if (taskScoped(x) || keepDeclined(x)) continue;
    if (weakSignal(hedgeless(x)) || boundedHold(hedgeless(x))) return 'weak';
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
 * The words without their redirections (`2>&1`, `> $LOG`, `>>out.txt`, `< in`): where the output
 * goes says nothing about the work, so `pnpm test > $L 2>&1` is still `pnpm test`.
 * @param {string[]} words
 * @returns {string[]}
 */
function dropRedirects(words) {
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^(?:\d*|&)(?:>>?|<)$/.test(w)) { i++; continue; } // `>` then its target
    if (/^(?:\d*|&)(?:>>?|<)/.test(w)) continue; // `2>&1`, `>out.txt`, `&>log`
    out.push(w);
  }
  return out;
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
  // a separator inside quotes is text (`grep "a\|b"`), not the end of a part
  const plain = stripHeredocs(command).replace(/"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g, (q) => q.replace(/[|;&\n]/g, ' '));
  for (const segment of plain.split(/&&|\|\||;|\n/)) {
    segment.split('|').forEach((stage, i) => {
      const words = dropRedirects(commandParts(stage)[0] ?? []);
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
  // `git diff --quiet` and `git diff --exit-code` answer with 1 too
  return mainParts(command).some((words) => COMPARERS.has(words[0]) || (words[0] === 'git' && words[1] === 'diff' && words.some((w) => w === '--quiet' || w === '--exit-code')));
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

/** Parts that only look, print, make a folder or patch a file in place: a rerun may gain or lose them. */
const RERUN_ASIDE = new Set(['ls', 'echo', 'printf', 'pwd', 'cat', 'true', 'date', 'wc', 'head', 'tail', 'mkdir', 'sed', 'sleep', ':']);

/**
 * Is the second command the first one's work run again (`node x.mjs` then `node x.mjs && ls -la`,
 * `mkdir -p tmp && node x.mjs` then `sed -i ... && node x.mjs`)? The parts that do the work are
 * the same, in the same order; only asides differ. A rerun that needed a real extra step
 * (`npm install && npm test`, `cd web && npm test`) is not one.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function sameWorkRerun(a, b) {
  // the parts as written, so a dropped wrapper (`timeout 30 npm test` then `npm test`) is still a change
  const core = (/** @type {string} */ c) => (c || '').split(/&&|\|\||;|\n/).map((x) => x.trim().replace(/\s+/g, ' ')).filter((x) => x && !RERUN_ASIDE.has(x.split(' ')[0]));
  const ca = core(a);
  const cb = core(b);
  return ca.length > 0 && ca.length === cb.length && ca.every((x, i) => x === cb[i]);
}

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
      // the same work behind another launcher: `python -m pytest FILE` then `uv run pytest FILE`,
      // `black FILE` then `uvx --from 'black>=26' black FILE`. The shared tail is at least two words,
      // at least half of the shorter command, and not only options.
      let tail = 0;
      while (tail < short.length && long[long.length - 1 - tail] === short[short.length - 1 - tail]) tail++;
      if (tail >= 2 && tail * 2 >= short.length && long.length - tail <= 4 && long.slice(long.length - tail).some((w) => !w.startsWith('-'))) return true;
      if (long.length === short.length + 1) {
        const extra = long.findIndex((w, i) => w !== short[i]);
        const at = extra === -1 ? long.length - 1 : extra;
        if (long[at].startsWith('-') && [...long.slice(0, at), ...long.slice(at + 1)].join(' ') === short.join(' ')) return true;
      }
    }
  }
  return false;
}

/** An error that says the name was wrong: a script, subcommand, task or target that does not exist. */
const WRONG_NAME = /\bMissing script\b|ERR_PNPM_NO_SCRIPT|\bNo rule to make target\b|\bno such (?:command|subcommand|task|target|script)\b|\bunknown (?:command|subcommand|script|task|target)\b|\bunrecognized (?:command|subcommand)\b|\bis not a (?:\w+ )?command\b|\bCommand "[^"\n]+" (?:is not defined|not found)|\bCould(?: not|n't) find (?:a )?(?:task|script|command)\b|\bTask '[^'\n]+' not found\b|\bscript not found\b/i;

/**
 * Does an error (or the output of a command whose failure was piped away) say a name was wrong?
 * @param {string} text
 * @returns {boolean}
 */
export function wrongName(text) {
  return WRONG_NAME.test((text || '').slice(0, 4000));
}

/** Is the failing program's exit code hidden behind an output filter (`... 2>&1 | tail -40`)? */
const EXIT_HIDDEN = /\|\s*(?:head|tail|cut|wc|sort|uniq|tee|less|more|column|nl|tr|fold|cat|grep|sed|awk)\b|\|\|\s*true\b/;

/**
 * A command that "worked" only because its exit code was piped away, with output that names
 * a wrong script, subcommand or target: a failure all the same.
 * @param {string} command
 * @param {string} output
 * @returns {boolean}
 */
export function hiddenFailure(command, output) {
  return EXIT_HIDDEN.test(command || '') && wrongName(output);
}

/** The command prints its own exit code as its last act (`node x.mjs; echo "exit: $?"`), so the call itself always exits 0. */
const ECHOES_EXIT = /(?:;|\|\||\n)\s*echo\b[^;&|\n]*\$\?[^;&|\n]*$/;

/**
 * A command that ends by printing its own exit code, and printed one that is not 0: the
 * command without that echo, and the code. Null when it printed 0 or does not end that way.
 * @param {string} command
 * @param {string} stdout
 * @returns {{ command: string, code: number } | null}
 */
export function echoedFailure(command, stdout) {
  const cmd = (command || '').trimEnd();
  if (cmd.length > 4000) return null;
  const m = ECHOES_EXIT.exec(cmd);
  if (!m) return null;
  const last = (stdout || '').trimEnd().split(/\r?\n/).pop() ?? '';
  const n = /(?:^|[^\d.])(\d{1,3})\W*$/.exec(last.slice(-80));
  if (!n || Number(n[1]) === 0) return null;
  return { command: cmd.slice(0, m.index).trim(), code: Number(n[1]) };
}

/** Programs that only look: what they print is never the fix. */
const LOOKERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'ls', 'find', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'jq', 'which', 'type', 'file', 'stat', 'wc', 'tree', 'bat']);

/** Output that says the program never started: the shell or the program could not find what it was told to run. */
const CANNOT_RUN = /\bcommand not found\b|: not found$|\bno such file or directory\b|\bNo module named\b|\bCannot find module\b|\bexecutable file not found\b/i;

/**
 * A command that "worked" only because its exit code was piped away or printed by a closing
 * echo (`ruff check src 2>&1 | tail -20` saying "command not found: ruff"), and whose whole
 * output, a few lines at most, says on one of its lines that it could not run: a failure all the same.
 * A looker (grep, cat, ls) that prints such words found them; it did not fail.
 * @param {string} command
 * @param {string} output
 * @returns {boolean}
 */
export function hiddenCannotRun(command, output) {
  const cmd = (command || '').trimEnd();
  if (cmd.length > 4000 || (!EXIT_HIDDEN.test(cmd) && !ECHOES_EXIT.test(cmd))) return false;
  const lines = (output || '').slice(0, 4000).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // any line: a script run with `set -x` prints `+ mypy app` before `line 6: mypy: command not found`
  if (!lines.length || lines.length > 6 || !lines.some((l) => CANNOT_RUN.test(l))) return false;
  const first = (/^\s*(?:[A-Za-z_]\w*=\S*\s+)*\(?\s*([^\s|;&()]+)/.exec(cmd)?.[1] ?? '').replace(/^.*\//, '');
  return !LOOKERS.has(first);
}

/** A test runner's own summary saying tests failed: vitest/jest, pytest, mocha, cargo, go, and the package manager's closing line. */
const TESTS_FAILED = [
  /^\s*(?:Tests?|Test Files|Test Suites|Suites)\b:?\s+(?:\d+ \w+\s*[,|]\s*)*[1-9]\d* failed\b/,
  /^=+ .*\b[1-9]\d* (?:failed|errors?)\b.* in [\d.]+m?s\b.*=+$/,
  /^[1-9]\d* failed\b.* in [\d.]+m?s\b/,
  /^\s*[1-9]\d* failing\s*$/,
  /^test result: FAILED\b/,
  /^(?:--- FAIL: |FAIL\t|FAIL$)/,
  /\bELIFECYCLE\b.*\bTest failed\b|\bERR_PNPM_RECURSIVE_RUN_FIRST_FAIL\b|\bnpm (?:ERR!|error) Test failed\b/,
];

/** A test runner's own summary saying the run passed: vitest/jest, pytest, mocha, cargo, go. */
const TESTS_PASSED = [
  /^\s*(?:Tests?|Test Files|Test Suites|Suites)\b:?\s+(?:\d+ (?:passed|skipped|todo|total)\s*[,|(]?\s*)*\d+ passed\b/,
  /^=*\s*\d+ passed\b(?!.*\bfailed\b).* in [\d.]+m?s\b/,
  /^\s*\d+ passing\b/,
  /^test result: ok\b/,
  /^ok\s+\S+/,
];

/**
 * Does a test run's output end in a passing summary, with no failure summary anywhere?
 * @param {string} output
 * @returns {boolean}
 */
export function testsPassed(output) {
  const lines = (output || '').slice(-8000).split(/\r?\n/);
  return testsFailedLine(output) === null && lines.some((l) => TESTS_PASSED.some((re) => re.test(l)));
}

/**
 * The line of a test run's output that says tests failed (`Tests  152 failed | 3 passed (155)`), or null.
 * @param {string} output
 * @returns {string | null}
 */
export function testsFailedLine(output) {
  const lines = (output || '').slice(-8000).split(/\r?\n/);
  return lines.find((l) => TESTS_FAILED.some((re) => re.test(l)))?.trim() ?? null;
}

/**
 * A test run that "worked" only because its exit code was piped away or printed by a closing
 * echo (`pnpm test 2>&1 | tail -40` ending in "Tests  152 failed"): a failure all the same, so
 * the changed command that makes the tests pass can become a lesson. A looker (grep, cat, tail)
 * that prints such a summary from a log found it; it did not fail.
 * @param {string} command
 * @param {string} output
 * @returns {boolean}
 */
export function hiddenTestFailure(command, output) {
  const cmd = (command || '').trimEnd();
  if (cmd.length > 4000 || (!EXIT_HIDDEN.test(cmd) && !ECHOES_EXIT.test(cmd))) return false;
  const first = (/^\s*(?:[A-Za-z_]\w*=\S*\s+)*\(?\s*([^\s|;&()]+)/.exec(cmd)?.[1] ?? '').replace(/^.*\//, '');
  return !LOOKERS.has(first) && testsFailedLine(output) !== null;
}

/**
 * A command that worked only through its fallback (`python x.py --help 2>&1 || python3 x.py --help`):
 * one `A || B`, and the first line A could print (of stdout or of stderr) says A could not run and
 * names A's program or one of its words. That is "A failed, then B worked". Null otherwise, and
 * when B only looks or prints (`|| cat x`, `|| echo missing`), which is not a working command.
 * @param {string} command
 * @param {string} stdout
 * @param {string} stderr
 * @returns {{ failed: string, worked: string, error: string } | null}
 */
export function fallbackCannotRun(command, stdout, stderr) {
  const cmd = stripHeredocs(command || '').trim();
  if (cmd.length > 4000 || EXIT_HIDDEN.test(cmd) || ECHOES_EXIT.test(cmd)) return null;
  // separators inside quotes are text; the masked copy keeps every position
  const plain = cmd.replace(/"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g, (q) => q.replace(/[|;&\n]/g, ' '));
  const at = plain.indexOf('||');
  if (at < 0 || plain.indexOf('||', at + 2) >= 0 || /&&|;|\n/.test(plain)) return null;
  const failed = cmd.slice(0, at).trim();
  const worked = cmd.slice(at + 2).trim();
  const a = mainParts(failed)[0];
  const b = mainParts(worked)[0];
  if (!a || !b || LOOKERS.has(a[0]) || LOOKERS.has(b[0]) || NOT_THE_WORK.has(b[0])) return null;
  const names = a.filter((w, i) => i === 0 || !/^-|^\d*[<>]/.test(w)).map((w) => w.replace(/^['"]|['"]$/g, '').replace(/^.*\//, '')).filter((w) => w.length >= 2);
  for (const out of [stdout, stderr]) {
    const first = (out || '').slice(0, 4000).split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
    if (CANNOT_RUN.test(first) && names.some((n) => first.includes(n))) return { failed, worked, error: first };
  }
  return null;
}

/**
 * Is the second command the failed one cut short (`npm run` after `npm run check`, `make` after
 * `make chekc`)? That lists what exists; it is not what the user wanted to run.
 * @param {string} failed
 * @param {string} worked
 * @returns {boolean}
 */
export function asksWhatExists(failed, worked) {
  const work = (/** @type {string[][]} */ parts) => parts.map((w) => w.filter((x) => !/^\d*[<>]/.test(x))).filter((w) => w.length && !NOT_THE_WORK.has(w[0]));
  const xs = work(mainParts(failed));
  const all = work(mainParts(worked));
  // a program that only prints (ls, cat, grep) beside it changes nothing: it is still a look around
  const ys = all.filter((y) => !LOOKERS.has(y[0]));
  return all.length > 0 && ys.every((y) => xs.some((x) => y.length < x.length && y.every((w, i) => w === x[i])));
}

/**
 * After a wrong name, is this the command that did the job instead? Yes when it runs the same
 * program with other words (`npm run check` then `npm test`), or another program on a word of
 * the failed command (`node scripts/check-calc.mjs`). Never when it only looks around: a
 * program that prints (cat, ls, grep), or the failed command cut short to list what exists (`npm run`).
 * @param {string} failed
 * @param {string} worked
 * @returns {boolean}
 */
export function fixesWrongName(failed, worked) {
  if (asksWhatExists(failed, worked)) return false;
  const work = (/** @type {string[][]} */ parts) => parts.filter((w) => !NOT_THE_WORK.has(w[0]));
  /** @param {string[]} words */
  const names = (words) => words.slice(1).flatMap((w) => w.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length >= 4);
  for (const x of work(mainParts(failed))) {
    for (const y of work(mainParts(worked))) {
      if (LOOKERS.has(y[0]) || y.join(' ') === x.join(' ')) continue;
      if (y[0] === x[0] && y.length > 1) return true;
      const said = new Set(names(x));
      if (y[0] !== x[0] && names(y).some((w) => said.has(w))) return true;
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
