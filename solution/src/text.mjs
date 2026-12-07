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

/**
 * Two rules say nearly the same thing (docs/CONTRACT.md, near-duplicates): the
 * same numbers, no differing code token at a shared position (the same tokens in
 * another order do not differ), and either word
 * overlap >= 0.6, or overlap >= 0.35 with at least one shared code token.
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
  return j >= 0.35 && ca.some((t) => cb.includes(t));
}

// ---- durable decision detector -------------------------------------------------

/** Explicit agreement, decision or standing-rule language: strong evidence. */
const STRONG = [
  /\b(?:we|\w+ and I)(?:'ve| have)?\s+(?:all\s+)?(?:decided|agreed|chose|settled on|standardi[sz]ed on)\b(?!\s*(?:on|upon)?\s*(?:[.,;!?)]|$))/i, // not "the features we agreed on."
  /\b(?:team|we)\s+(?:decision|agreement|convention|policy)\b/i,
  /\bteam convention\b/i,
  /\b(?:decided|agreed)\s+(?:to|that|on)\b(?!\s*(?:[.,;:!?)]|$))/i,
  /\b(?:from now on|going forward|from here on|henceforth)\b/i,
  /\bthe (?:rule|convention|policy) (?:is|here is)\b/i,
  /\b(?:our|the project's|this repo's|the team's) (?:convention|policy|rule)\b/i,
];

/**
 * A request to keep a rule for later: "add this as a rule", "add a rule that ...", "put it in
 * CLAUDE.md", "save this in memory". Strong, and it counts even inside a "can you ...?" request.
 */
const RULE_REQUEST = /\b(?:add|write|put|save|record|create|define|establish|make|turn)\b(?:\s+(?:it|this|that|these|those|them|a|an|the|one|new|proper|hard|clear|standing|global|permanent|as|into|in|to)){0,4}\s+(?:rules?|conventions?)\b(?!\s+(?:file|engine|set|id|list|name)s?\b)|\bas an? (?:hard |new |standing |permanent |global )?rule\b|\b(?:add|write|put|save|record)\b[^.!?\n]{0,40}\b(?:in|to|into)\s+(?:the |your |main |our )?(?:memory|claude(?:\.| )?md|agents?(?:\.| )?md)\b/i;

/** "always" as it is typed in a hurry (alway, alwys, allways), and "never". */
const STANDING_WORD = /\b(?:al{1,2}w(?:a?ys?|y|asy|yas)|never)\b/i;

/** "Whenever you X, do Y" reads like "always"; "whenever you're ready" and "every time I run it" do not. */
const WHENEVER = /\b(?:whenever|every ?time|each time)\s+(?:you|we)\b(?!'re ready|\s+are ready|\s+can\b|\s+get a (?:chance|minute|moment)|\s+have (?:a )?(?:time|minute|moment|second)|\s+(?:want|like)\b)/i;

/** Before "always"/"never": a verb that makes it a report of what happened or what something can do. */
const REPORT_BEFORE = /\b(?:is|are|am|was|were|been|being|has|have|had|did|does|can|could|would|may|might|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't|didn't|doesn't|can't|couldn't|wouldn't)\s+(?:also\s+|still\s+|just\s+|really\s+)?$|\bso (?:that )?(?:we|you|it|they) $/i;

/** Before "always"/"never": a word that makes it an instruction whatever follows ("should always", "make sure to never"). */
const ORDER_BEFORE = /\b(?:should|must|shall|will|'ll|to|please|be)\s+$/i;

/** After "always"/"never": a past-tense or third-person verb, so a report of behaviour ("it never resolves", "it never came back"). */
const REPORT_AFTER = /^\s+(?:\w+ed|\w+[^isu\W]s|came|went|got|gave|took|made|knew|saw|ran|sent|left|told|found|became|kept|held|paid|built|been|seen|done|gone|worked)\b/i;

/**
 * Is there a standing "always"/"never"/"whenever you" in this sentence, said as an instruction
 * rather than as a report of how something behaves ("the order never resolves", "this was always
 * an issue", "it can never pass")? With `orderOnly`, only the forms that are an instruction
 * whatever surrounds them count ("can you make sure to always ...").
 * @param {string} s
 * @param {boolean} [orderOnly]
 * @returns {boolean}
 */
function standing(s, orderOnly = false) {
  if (!orderOnly && WHENEVER.test(s)) return true;
  const re = new RegExp(STANDING_WORD.source, 'gi');
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    if (ORDER_BEFORE.test(before)) return true;
    if (orderOnly || REPORT_BEFORE.test(before) || REPORT_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

/** Softer signals: worth a nudge, never a Stop block. */
const WEAK = [
  /\b(?:mustn't|shouldn't|should not|avoid|prefer|only ever|no longer)\b/i,
  /(?:^|[,;:(]\s*|\b(?:and|but|so|also|please|ok|okay|then)\s+)(?:do not|don't)\s+\w/i, // an order: "do not X", not "we don't need that"
  /\b(?:use|using|prefer|pick|choose|go with|keep)\b[^.!?]{0,40}\b(?:instead of|rather than)\b|\binstead of\b[^.!?]{0,60}\b(?:use|prefer)\b/i, // a preference
  /\b(?:in|across|for|throughout) (?:this|our) (?:repo|repository|project|codebase|code base|monorepo)\b|\beverywhere\b|\bfor everything\b/i, // project-wide scope
  /\b(?:make sure|ensure)\b[^.!?]{0,60}\b(?:stays?|remains?)\b|\bmust(?:n't| not)?\s+(?:keep|stay|remain)\b/i, // an invariant
  // a habit for output written again and again: "write commit messages in ...", "name branches as ..."
  /^(?:please\s+)?(?:write|name|format|keep|put|store|prefix|title|phrase|word|spell|end|start|sign)\s+(?:all\s+|our\s+|your\s+)?(?:[a-z-]+\s+)?(?!this\b|its\b|his\b|us\b|is\b|was\b|has\b|does\b)[a-z-]+s\s+(?:in|with|without|as|using|like)\b/i,
  /\blet'?s (?:go with|stick with|switch to|standardi[sz]e on)\b|\bmake\b[^.!?]{1,40}\bthe (?:standard|default|convention)\b/i,
  /\b(?:remember|note|keep in mind)\s+(?:that|this)\b/i,
  /^\s*(?:no|nope|wrong|actually)\s*[,.!:]/i,
  /\bthat(?:'s| is) (?:wrong|not right|not how)\b/i,
  /\b(?:stop|stopped|quit) (?:using|doing|adding|calling)\b/i,
  /\b(?:switched|moved|migrated) (?:to|from|off|away from)\b/i,
  /\bleave\b[^.!?]{0,60}\b(?:alone|untouched|as[- ]is)\b|\bhands off\b/i,
  /\b(?:not|never) directly in\b/i,
  /\bshould (?:not|always|never|stay|only|keep|remain)\b|\bshouldn't\b/i, // a principle said in passing
  /\b(?:keep(?:ing)? in mind|do not forget|don't forget)\b/i,
  /\bonly (?:the|use)\b/i, // an allow-list
  /\b(?:do not|don't)\s+\w+[^.!?]*?\buntil (?:i|we)\b/i, // an approval gate
];

/** A statement closed by a confirmation tag: a rule said in passing, weak even though it ends in "?". */
const CONFIRMATION_TAG = /,\s*(?:right|okay|ok|no|correct|yeah|yes)\s*\?+\s*$|^\s*(?:didn'?t|did not) we (?:agree|decide|say)\b/i;

/**
 * A prompt another tool or agent sent, not one the user typed: an orchestrator's relay marked
 * "not (from) the user", a scheduled task run, a background agent's task notification, an app
 * event or wake-up, a message from another session, an orchestrator's delegated task report or
 * context handoff, the brief a new session starts with, or a brief that casts the session in a
 * role ("You are building ...", "Act as ...", "From the orchestrator."). Its orders are for this run only.
 */
export const MACHINE_SENT = /^\s*(?:\[[^\]\n]{0,160}\bnot (?:from )?the user\b[^\]\n]{0,160}\]|\[SYSTEM NOTIFICATION\b|<(?:scheduled-task|task-notification|ci-monitor-event|side-sessions-event|cross-session-message|wake)\b|Delegated task node:|Context handoff\b|(?:Background|Task) \(from the session that started this one\)|(?:This is|From) the orchestrator\b|Act as (?:the|an?) [\w -]{0,40}(?:agent|reviewer|implementer)\b|You are (?:building|making|implementing|redesigning|reviewing|fixing|doing|running) )/i;

/** Text the user pasted from somewhere else (the closing tag may carry the id, or be cut off): someone else's words, not the user's rule. */
const PASTED = /<pasted_content\b[^>]*>[\s\S]*?(?:<\/pasted_content\b[^>]*>|$)/gi;

/**
 * Words the user quoted: lines quoted with ">", a passage of 40 or more characters inside double
 * quotes, and a prompt that opens with a double quote that is never closed. Someone else's words too.
 */
const QUOTED = /^[ \t]*>.*$|"[^"\n]{40,}"|“[^”\n]{40,}”/gm;
const OPEN_QUOTE = /^\s*["“][^"”]*$/;

/** Above this many characters a prompt is a brief or a paste: at most a weak signal, never a Stop hold. */
const LONG_PROMPT = 2000;

/**
 * Above this many characters (about 80 words) a prompt is a long dictation or a task spec, where "always" and "never"
 * mostly describe the task: only explicit decision language (STRONG, RULE_REQUEST) is strong there.
 */
const SPEC_PROMPT = 500;

/**
 * Code formatting: a backtick span, a file path, a Markdown heading. A long prompt that has it is a
 * task brief: its "always", "never" and "do not" are orders for that task.
 */
const CODE_FORMAT = /`[^`\n]+`|(?:^|[\s(])~?\/[\w.-]+\/[\w.-]+|(?:^|\s)#{1,3} \w/;

/** One-off requests, retractions and loop bounds: never a rule. */
const ONE_OFF = /^\s*(?:(?:ok(?:ay)?|so|and|alright)[, ]+)?(?:can we|can you|could you|give me|show me|write me|explain|teach me|let'?s(?! (?:go with|stick with|switch to|standardi[sz]e on|always|never|make\b[^.!?]{1,40}\bthe (?:standard|default|convention)\b)))\b/i;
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
 * How strongly does this prompt read like a durable decision, rule or agreement?
 * "strong": explicit agreement/decision/standing-rule statement (may block Stop once).
 * "weak": a softer signal (UserPromptSubmit nudge only). null: questions, task requests.
 * @param {string} prompt
 * @returns {'strong' | 'weak' | null}
 */
export function durableSignal(prompt) {
  const raw = (prompt || '').trim();
  if (!raw || MACHINE_SENT.test(raw)) return null;
  const typed = raw.replace(PASTED, ' ').trim();
  const p = typed.replace(QUOTED, ' ').replace(OPEN_QUOTE, ' ').trim();
  if (!p) return null;
  const spec = typed.length > SPEC_PROMPT;
  const signal = signalOf(p, spec, spec && CODE_FORMAT.test(typed));
  return signal === 'strong' && typed.length > LONG_PROMPT ? 'weak' : signal;
}

/**
 * @param {string} p a prompt the user typed, pasted and quoted text removed
 * @param {boolean} spec the prompt is long enough to be a dictation or a task spec
 * @param {boolean} brief it is long and holds code formatting: a task brief
 * @returns {'strong' | 'weak' | null}
 */
function signalOf(p, spec, brief) {
  const explicit = (/** @type {string} */ x) => STRONG.some((re) => re.test(x)) || RULE_REQUEST.test(x);
  if (RETRACTION.test(p) && !STRONG.some((re) => re.test(p))) return null;
  const all = p.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  if (all.some((x) => RULE_REQUEST.test(x))) return brief ? 'weak' : 'strong'; // asked to keep a rule, even as "can you add a rule ...?"
  const tagged = all.filter((x) => CONFIRMATION_TAG.test(x));
  const sentences = all.filter((x) => !CONFIRMATION_TAG.test(x) && !LOOP_BOUND.test(x));
  if (!sentences.length) return tagged.length ? 'weak' : null;
  // a request that carries a standing order: "can you make sure to always use the skill"
  const request = (/** @type {string} */ x) => !/\?\s*$/.test(x) && (QUESTION_START.test(x) || ONE_OFF.test(x));
  if (!brief && sentences.some((x) => request(x) && !TASK_SCOPED.test(x) && standing(x, true))) return spec ? 'weak' : 'strong';
  if (sentences.every((x) => ONE_OFF.test(x) || /^\s*should (?:we|i)\b/i.test(x))) return tagged.length ? 'weak' : null;
  const statements = sentences.filter((x) => !isQuestion(x) && !ONE_OFF.test(x));
  const hedgeless = (/** @type {string} */ x) =>
    x.replace(/\b(?:i|we)\s+(?:don't|do not)\s+(?:know|understand|see|get|think|remember|care)\b/gi, '').replace(/\bnever ?mind\b/gi, '');
  let standingSeen = false;
  for (const x of statements) {
    if (explicit(x)) return brief ? 'weak' : 'strong';
    if (!TASK_SCOPED.test(x) && standing(hedgeless(x))) standingSeen = true;
  }
  if (standingSeen && !brief) return spec ? 'weak' : 'strong';
  if (statements.length < sentences.length) return tagged.length ? 'weak' : null; // a question; the rest shapes the answer
  if (tagged.length) return 'weak';
  if (brief) return null;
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
 * The parts of a command that do the work: `commandParts` without the output
 * filters behind a pipe (`| head -40`), which say nothing about what failed or what fixed it.
 * @param {string} command
 * @returns {string[][]}
 */
function mainParts(command) {
  /** @type {string[][]} */
  const out = [];
  for (const segment of (command || '').split(/&&|\|\||;|\n/)) {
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
 * The tool call never ran: a permission prompt was denied, the user declined, a hook or one of
 * Claude Code's own checks blocked it, or a memory guard did. Not a failure of the command.
 * @param {string} error
 * @returns {boolean}
 */
export function neverRan(error) {
  return /^\s*(?:Permission (?:to use|for)\b|The user doesn't want to (?:proceed|take this action)|<tool_use_error>|Claude Code's [\w ]{0,40}check|(?:PreToolUse:\w+ )?hook error|Hook PreToolUse\b)|\bThis would keep a secret\b|Why: [^\n]*\[[\w-]+\]\s*$/i.test(error || '');
}

/** Parts that move around or print, never the work: two commands that share only these are not similar. */
const NOT_THE_WORK = new Set(['cd', 'pushd', 'popd', 'echo', 'printf', 'pwd', 'sleep', 'export', 'source', '.', 'true', ':', 'set', 'clear', 'date']);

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
