# never-say-it-twice: similar tools and ideas to borrow

Research run 2026-12-07: six Sonnet scouts (one per area), one Opus analyst who wrote the ranking against the code, and one Opus reviewer who checked the ranking against the code and the sources. The reviewer's corrections are folded in below; I checked the code citations it relied on by hand.

## Build first

1. **Catch a rule the user had to say twice (idea 2).** This is the exact failure the plugin exists to stop. History already logs `refused duplicate [id]` when Claude tries to save a rule again (cli.mjs:117). Add a prompt-side check using a containment score (share of the rule's tokens found in the prompt), and tell Claude whether the memory was shown this session, so it fixes the wording or the scope. Effort S.
2. **A queue of proposed memories (idea 1), built only from the 90-character redacted clip the contract already allows.** Goes at the main weakness (Claude rarely saves on its own) without holding the turn and without storing more prompt text. Effort M.
3. **`nsit context --path/--command/--prompt` (idea 9).** Shows what would be injected or blocked here and which trigger matched. Reuses the matchers in match.mjs. Makes scoping debuggable for the user and for Claude right after `remember`. Effort S.

Six scouts looked at six areas: Claude Code memory plugins, self-improving rule tools, the skills ecosystem, guardrail hooks, other coding agents and general agent memory systems. I checked every claim below about what nsit has or lacks against `solution/src/*.mjs`, `hooks/hooks.json` and `skills/memory/SKILL.md` on 2026-12-07.

Several ideas the scouts proposed are already built, so they are not in the ranking:

- `--supersedes`, which retires the old memory and keeps a pointer to the new one (cli.mjs:366-424).
- A committed shared tier plus a `--private` local tier (store.mjs, SKILL.md).
- A nudge during the turn on UserPromptSubmit, with gates that skip questions, long prompts and one-off requests (events.mjs:226-236, text.mjs:188-232).
- A reset of the injection ledger after `/compact` or `/clear` (events.mjs:153).
- A required `instead` field on guards (cli.mjs:341).
- Watch guards inferred automatically on `remember` (cli.mjs:415).
- Parsing of redirects, tee and heredocs (shell.mjs:689-705).
- An overflow line at SessionStart (events.mjs:186).
- An eval report broken down by category (evals/results/*.json).

## 1. Landscape

| Tool | Kind | What it does | Mechanism worth noting |
|---|---|---|---|
| [claude-mem](https://github.com/thedotmack/claude-mem) | plugin (~122k stars) | Hooks send every tool call to a local worker. A second "observer" model writes typed observations and session summaries. | Progressive disclosure: SessionStart injects a short index, and details are fetched by id when needed. |
| [claude-supermemory](https://github.com/supermemoryai/claude-supermemory) | plugin, hosted | Recalls memories into the prompt and captures the new part of the conversation at Stop. | Hooks fail open, and a failed capture is reported at the next SessionStart. |
| [claude-remember](https://github.com/Digital-Process-Tools/claude-remember) | plugin (51k installs) | Haiku summarizes each session into a rolling buffer, folded hourly and daily into recent and archive files. | Decay by time-tiered compression. After compaction only the core file is injected again. |
| [claude-jit-context](https://github.com/Digital-Process-Tools/claude-jit-context) | plugin (small) | Entries load only when a prompt keyword, a touched path or a tool command matches. It can block tool calls. | A precompiled TSV index that awk scans in 30-110 ms per call. `require:` guards. |
| [continuous-learning-v2 (ECC)](https://github.com/affaan-m/everything-claude-code) | skill + hooks | Logs all tool calls. A background observer distills "instincts" with confidence scores. | Confidence (0.3 to 0.9) rises when a pattern repeats and nobody corrects it. An instinct is promoted to global once seen in 2+ projects. v1 dropped Stop as unreliable. |
| [claude-memory-compiler](https://github.com/coleam00/claude-memory-compiler) | plugin | Pulls lessons from transcripts at SessionEnd and PreCompact and compiles them into linked articles. | PreCompact as a safety net for capture. |
| [claude-memory-engine](https://github.com/HelloRuru/claude-memory-engine) | plugin, zero deps | Hooks plus markdown: checkpoints, pitfall detection and a correction notebook. | The same mistake made 3+ times is upgraded to a hard rule. |
| [claude-code-auto-memory](https://github.com/severity1/claude-code-auto-memory) | plugin | PostToolUse logs changed files. At Stop, an isolated agent rewrites marked CLAUDE.md sections. | `AUTO-MANAGED` and `MANUAL` markers keep generated text away from human text. |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | plugin (~2.0k stars) | A UserPromptSubmit regex queues corrections. `/reflect` reviews the queue with the human before anything is written. | Queue now, review later. Filters questions, one-time instructions and short prompts like "ok". (A separate community mod merges repeats with a count, x3.) |
| [Claudeception](https://github.com/blader/Claudeception) | skill (~2.5k stars) | After each task, Claude asks whether the work produced non-obvious knowledge, then writes a SKILL.md. | A four-part quality gate. The trigger is written as the symptom, e.g. the exact error string. |
| [claude-smart](https://github.com/ReflexioAI/claude-smart) | plugin (799 stars) | Turns corrections into preferences and project skills. | Each prompt gets only an index, plus `load <id>` for the full text. Claude cites the rule it applied. |
| [Self-Improving Agent](https://github.com/alirezarezvani/claude-skills/tree/main/engineering-team/self-improving-agent) | plugin | Curates Claude Code's MEMORY.md and promotes proven entries into CLAUDE.md or rules. | A quiet UserPromptSubmit regex router: at most one hint per prompt, and each skill at most once per session. |
| [episodic-memory](https://github.com/obra/episodic-memory) | plugin | Indexes past transcripts for search, with no curation. | A deliberately assertive skill description, to counter Claude skipping the skill. |
| [claude-code-reflection-hook](https://github.com/dankefox/claude-code-reflection-hook) | hook | PostToolUse matches edit diffs against a lessons file and warns on known mistakes. | A first sighting goes into a 30-day candidate pool and becomes a lesson on the second. Weight decays after 90 days without a hit. |
| [fix-then-learn](https://github.com/usadaiwei/fix-then-learn) | skill | Instruction-only handling of corrections. | When a rule existed but was broken, it fixes the wording, trigger or location instead of adding a duplicate. |
| [ACE](https://github.com/ace-agent/ace) | library, paper | Treats context as a playbook updated by small edits. | Per-bullet helpful and harmful counters drive curation. |
| [hookify](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/hookify) | official plugin | Turns markdown files into hook rules that warn or block. | `/hookify` with no arguments mines the conversation for corrections and drafts rules. |
| [dcg](https://github.com/Dicklesworthstone/destructive_command_guard) | hook (~6.4k stars) | Rule packs that block destructive shell commands. | `allow-once <code>` is redeemed in the human's own terminal, so the agent cannot approve itself. |
| [cc-bash-guard](https://github.com/tasuku43/cc-bash-guard) | hook | Declarative Bash policy. | Each rule carries inline allow and deny test commands. `explain` shows why a command got its result. |
| [Claude Code auto mode](https://code.claude.com/docs/en/permission-modes) | native feature | Permission mode driven by a classifier. | Boundaries are re-read from the transcript, so compaction can lose them. The docs say it does not learn from the user's decisions. |
| [GitHub Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) | agent feature | Memories written by the agent, each with citations. | Citations are re-checked against the branch before use. A memory expires after 90 days unless a validation resets the clock (retrieval alone does not). |
| [Devin Knowledge](https://docs.devin.ai/product-guides/knowledge) | agent feature | Org knowledge items with trigger descriptions. | Suggested from user feedback. The user accepts, edits or dismisses each one before it is saved. |
| [Continue rules](https://docs.continue.dev/customize/deep-dives/rules) | agent feature | Markdown rules scoped by frontmatter. | A `regex` scope matched against file content, not just the path. |
| [Graphiti](https://github.com/getzep/graphiti) | library | Temporal knowledge graph. | Facts are invalidated instead of deleted, and each traces back to its source episode. |
| [LangMem](https://github.com/langchain-ai/langmem) | library | Memory SDK. | The agent saves during the conversation, and a background extractor also writes proposed memories. |

## 2. Where nsit already leads

- **Explicit expiry.** No surveyed tool has declarative end conditions that a deterministic check evaluates. Copilot Memory does re-check a memory's code citations against the branch before use, which is close to nsit's anchors, but it does so with a model as a judgment call, and Graphiti invalidates facts instead of deleting them. nsit retires them on `until` (a date, a tag, a merged branch, a file present or absent) and marks them stale through anchors (a file, a symbol, `dep:<pkg>@<major>`, rename tracing). The only other real decay is Copilot's 90-day expiry, reset by an upvote. Everyone else compresses (claude-remember), scores (ECC, reflection-hook) or never expires anything (Cline, Kiro, Devin, Continue, Windsurf).
- **Enforcement that comes from memory.** Memory plugins treat recall as advice. Guard tools (dcg, cc-safety-net, runok) ship generic rule packs. Among the rest, only jit-context blocks calls, and hookify drafts rules only when asked. nsit builds guards from its own memories and from CLAUDE.md prohibitions. It moves from warning to blocking by counting strikes, requires an `instead`, and stops edits to its own store and strike log (events.mjs:387-410).
- **No model, no network, redaction everywhere.** The tools that use an observer model (claude-mem, claude-remember, ECC, memory-compiler, claude-smart) send activity to a second model or a hosted service. claude-mem's `<private>` tag is the only exclusion the user controls that the scouts found. nsit captures and recalls with zero model calls and redacts on every write and every injection.
- **Injection at the point of use.** Only jit-context matches this design: triggers on path, command and prompt, once per session, and active again after compaction. The jit-context author also reports that `.claude/rules` path globs did not actually limit loading in their measurement, which supports doing the scoping in hooks.
- **An eval built from real failures.** The 159-case replay suite was mined from real history, runs offline in seconds and reports by category. The closest the scouts found are reflection-hook's 10-case self-test, claude-reflect's unit tests and skill-creator's runs with and without the skill.
- **Measured noise reduction.** The README documents a replay on real data that removed 12 wasted holds and 6 of 7 noisy lesson checks. No surveyed memory tool publishes before-and-after numbers like these for its own capture triggers.

## 3. Ideas to borrow (ranked)

Rank = (effect on how often rules get saved and how useful recall is) x (fit with zero deps, no network and offline tests) / effort. The top four go straight at the known limit: Claude rarely saves on its own, and Stop holds rarely lead to a save.

### 1. Proposed memories written by the hook (a pending queue)
- **Comes from:** the [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) queue plus `/reflect`, [Devin Knowledge](https://docs.devin.ai/product-guides/knowledge) suggestions, [LangMem](https://github.com/langchain-ai/langmem) proposed memories, the [claude-smart](https://github.com/ReflexioAI/claude-smart) provisional state, and approve-before-save in [Cursor](https://cursor.com/docs/rules).
- **Today:** `turnEnds` in events.mjs logs `missed` for unsaved strong signals (with a 90-character redacted clip), for weak signals (no text, by design) and for unsaved lesson pairs (events.mjs:665-666). Nobody sees it unless they run `nsit history --missed`. Only strong misses carry text a proposal could use.
- **Change:** write a `proposed` memory to `.claude/memory.local/`. The rule text is the same 90-character redacted clip the contract already allows on disk (docs/CONTRACT.md, UserPromptSubmit row), with `who: user`, `source: prompt` and no scope. Storing the full prompt would break the contract ("the prompt's text is not stored"), so either accept the truncation or amend the contract first.
  - Add `proposed` to `MemoryStatus` in types.mjs. Proposed memories are never injected as rules.
  - SessionStart adds one line: "2 rules you stated last time were not saved: `nsit accept ID [--paths ...]` or `nsit dismiss ID`".
  - Add `accept` and `dismiss` to cli.mjs. `accept` runs the normal duplicate and contradiction checks of `remember`.
  - Show at most 3, and expire proposals after 30 days, like the [reflection-hook](https://github.com/dankefox/claude-code-reflection-hook) candidate pool.
  - When the same text is proposed in a later session, merge it with a count. A count of 2 means the user said it twice, so it goes to the top.
- **Result:** the hook keeps the user's words, and the human or Claude confirms them. Saving no longer depends on Claude deciding to.
- **Effort:** M.
- **Risk:** the user tires of the queue if too many proposals are wrong. Measure precision with the replay suite and queue strong signals only.

### 2. Detect a rule that existed but was broken, and escalate
- **Comes from:** [fix-then-learn](https://github.com/usadaiwei/fix-then-learn), [claude-code-reflector](https://github.com/omril321/claude-code-reflector) (its "skill-unused" finding), [claude-memory-engine](https://github.com/HelloRuru/claude-memory-engine) (3 times becomes a hard rule) and [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) downvotes.
- **Today:** the same prompt only triggers another `remember` nudge, and `remember` refuses it as a duplicate. That refusal is already logged as `refused duplicate [id]` (cli.mjs:117), so the signal exists whenever Claude tries to save again; it is missing only when Claude never tries.
- **Change:** in `onUserPromptSubmit`, when `durableSignal` is strong, score each active memory by containment: the share of the rule's stemmed tokens found in the prompt, plus overlap on the rule's code tokens. Do not reuse `nearDuplicate` (text.mjs:110): it compares whole token sets with Jaccard, so a long prompt against a one-sentence rule almost never matches. Tune on the flywheel `repeat` candidates (evals/flywheel/collect.mjs). A match means the user is saying it twice.
  - Log a new `violated` history type (history.mjs:26) with the memory id.
  - Tell Claude in context that the memory was already active, and that it should fix the scope or wording or add a guard.
  - Say whether the memory was shown this session. Injected and still broken means a wording problem; never shown means a scope problem. `state.injected` is not enough: SessionStart globals are never added to it and it is emptied after compact or clear, so record shown ids separately (or derive them from this session's `recalled` history entries).
  - On the second violation of a memory with no guard, offer a watch guard through `inferWatchGuard` (rules-guard.mjs).
- **Effort:** S.
- **Risk:** lexical matching misses paraphrases. That loses catches but adds little noise.

### 3. Scan the transcript at PreCompact, at SessionEnd and on request
- **Comes from:** [claude-memory-compiler](https://github.com/coleam00/claude-memory-compiler) and [claude-memory-engine](https://github.com/HelloRuru/claude-memory-engine) (PreCompact as the safety net), [hookify](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/hookify) (`/hookify` with no arguments mines the conversation) and [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) (backup at PreCompact).
- **Today:** no hook reads `transcript_path`. It only appears in a type in types.mjs:75. hooks.json registers no PreCompact hook.
- **Change:** add a PreCompact handler and extend `onSessionEnd`. Both scan the user's messages since a stored offset with the existing `durableSignal` and add the hits to the idea 1 queue, keeping only the 90-character redacted clip (same contract limit as idea 1).
  - This catches signals the per-prompt check dropped: long prompts downgraded to weak, prompts typed after the turn's hold was already used, and sessions that ended without a Stop.
  - Do not add an `nsit mine` command: mining past transcripts already lives in evals/flywheel/collect.mjs, which writes outside the repo on purpose because it holds prompt clips.
- **Effort:** M.
- **Risk:** Claude Code does not promise a stable transcript JSONL format. Parse defensively, skip lines you don't recognize, and keep a few real transcript samples in evals as fixtures.

### 4. Rank memories by outcome instead of by date
- **Comes from:** [ACE](https://github.com/ace-agent/ace) helpful and harmful counters, [ECC instincts](https://github.com/affaan-m/everything-claude-code) confidence, [reflection-hook](https://github.com/dankefox/claude-code-reflection-hook) hit weight with decay and the [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) expiry that only validation resets.
- **Today:** SessionStart sorts global memories by `when` only (events.mjs:161). Scoped memories that don't fit are left for "the next matching call".
- **The signals already exist in history.jsonl:**
  - `recalled`.
  - `missed [id]`, logged when a recalled memory's command still failed (events.mjs:600-607).
  - `blocked` and `warned` strikes.
  - `violated`, from idea 2.
- **Change:** derive a score per memory in history.mjs.
  - Harmful: the memory was violated, or it was recalled and the command then failed.
  - Helpful: it was recalled, and the turn had no failure, violation or strike.
  - Use the score to order injection under the 800 and 1500 token caps.
  - Let `nsit prune` also retire memories that are injected but often harmful, not only memories that were never recalled.
  - Derive the score from the log instead of storing it in frontmatter, so the memory files stay stable in git.
- **Effort:** M.
- **Risk:** "helpful" only means nothing failed, which is weak evidence. Weight harmful events more, and show the score in `nsit list` so people can check it.

### 5. Show an index when memories overflow, instead of "N more not shown"
- **Comes from:** [claude-mem](https://github.com/thedotmack/claude-mem), [claude-smart](https://github.com/ReflexioAI/claude-smart) and the three-level loading of SKILL.md in [anthropics/skills](https://github.com/anthropics/skills/tree/main/skills/skill-creator).
- **Change:** when global memories exceed `SESSION_START_MAX_CHARS`, list the ones that don't fit as one line each (`[id] first 8 words`). Fall back to the count line at events.mjs:186 only when even those lines don't fit. Do the same in `injectWithinBudget` for scoped memories.
- **Why it works:** `nsit show ID` already loads the full rule. Claude learns that more memories exist without much extra token cost.
- **Effort:** S.
- **Risk:** Claude may never load the full text. Each one-line entry must state the action, not just the topic.

### 6. Better lexical dedupe: character trigrams, code tokens, paths and negation
- **Comes from:** the ACE and Mem0 scout notes, which suggest combining keyword, entity and code-token scores. [Mem0](https://github.com/mem0ai/mem0)'s multi-signal retrieval is the model.
- **Change:** in text.mjs `nearDuplicate` and in the lint.mjs contradiction checks, combine these scores:
  - Word-stem Jaccard (today's check).
  - Character-trigram Jaccard, which catches inflections and compound words.
  - Code-token overlap (`codeTokens` already exists).
  - Path overlap.
  - Reuse the existing `polarity()` in lint.mjs:170 (always vs never/do not) inside `cmdRemember` before `nearDuplicate`. Today `remember` never calls it, so "never use pnpm" is refused as a duplicate of "use pnpm" instead of flagged as a contradiction. This part is S and stands alone; trigrams and path overlap are optional extras.
  - Tune the thresholds on the JOB_5 cleanup cases, and add paraphrase cases taken from real `refused` events in history.
- **Result:** partly closes the lexical-only limit without embeddings.
- **Effort:** S to M.
- **Risk:** more false refusals. The refusal already names the matching memory and offers `--supersedes`, so a false match costs one extra flag.

### 7. Sharper wording for the Stop hold and the skill, tested offline
- **Comes from:** the [Claudeception](https://github.com/blader/Claudeception) quality gate, the [claude-md-management](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-md-management) exclusions, [superpowers](https://github.com/obra/superpowers) ("the description says when to use the skill, never the workflow"), the assertive [episodic-memory](https://github.com/obra/episodic-memory) description and the explicit skip conditions in [anthropics/skills](https://github.com/anthropics/skills).
- **Today:** the Stop reason already quotes the user's clip (events.mjs:682) and ends "If it is lasting, record it now" (events.mjs:713).
- **Change:**
  - Add a yes/no test after the quote: "Will this still be true next week, in a new session? Then save it, scoped to where it applies. One-off task details: save nothing."
  - Rewrite the SKILL.md `description` as conditions to fire and to skip, nothing else.
  - Add prompt sets to evals, one that should be saved and one that should not, built from real `held` and `missed` history entries. Wording changes then get a score instead of a guess.
- **Effort:** S.
- **Risk:** low. Wording alone gives small gains, and they depend on the model.

### 8. Error-text keys for lessons
- **Comes from:** [Claudeception](https://github.com/blader/Claudeception) (the trigger is the exact error string) and [claude-code-reflection-hook](https://github.com/dankefox/claude-code-reflection-hook) (substring and regex triggers).
- **Today:** lessons fire only before a call whose command matches their regex. The steer after the 3rd failure also looks memories up by command only (events.mjs:642-645).
- **Change:**
  - Add an optional `--errors "substring"` scope to `remember`, prefilled from the failure in the lesson-check prompt (events.mjs:581).
  - In `onPostToolUseFailure`, match the error text against the `errors` scopes of active memories. Inject the matching lesson at the failure itself, before Claude retries.
- **Effort:** S.
- **Risk:** error text contains paths and ids. Match on a normalized substring, and redact before storing.

### 9. `nsit context`: what would be injected or blocked here, and why
- **Comes from:** [Gemini CLI](https://geminicli.com/docs/cli/gemini-md/) `/memory show`, [dcg](https://github.com/Dicklesworthstone/destructive_command_guard) `explain`, [cc-bash-guard](https://github.com/tasuku43/cc-bash-guard) `explain` and the "rules applied" notice in [Cline](https://docs.cline.bot/customization/cline-rules).
- **Today:** no such command exists (cli.mjs:716-725).
- **Change:** add `nsit context [--path P] [--command C] [--prompt T]` to cli.mjs. It runs the same `memoriesForRelPaths`, `memoriesForCommand` and `memoriesForPrompt` functions and guard matchers. It prints the lines that would be injected, the guards that would block, and the trigger that matched each one.
- **Why:** scoping becomes debuggable, and Claude can check a scope right after `remember`.
- **Effort:** S.
- **Risk:** nothing notable.

### 10. One-time allow codes for guards, redeemed by the human
- **Comes from:** [dcg](https://github.com/Dicklesworthstone/destructive_command_guard) `allow-once <code>`.
- **Today:** the only override is `nsit retire`, which drops the rule for good.
- **Change:** when a guard denies a call (events.mjs:512), print a short one-time code.
  - The human runs `nsit allow-once CODE` in their own terminal. It requires `process.stdin.isTTY` plus an interactive confirmation, and writes a single-use grant to `.claude/memory.local/` next to strikes.jsonl (not the data dir: a human shell has no `CLAUDE_PLUGIN_DATA` and falls back to the OS temp folder, context.mjs:17).
  - Add the grant file and the `allow-once` subcommand to the tamper targets. Today `nsitGuardTamperIds` (match.mjs:232-260) only catches `nsit retire` and `--supersedes`, so it would not stop Claude running `allow-once` with the code from the deny message. dcg itself relies on an interactive TTY, not a hook.
- **Effort:** S to M.
- **Risk:** the PreToolUse tamper check is the only thing separating Claude from the human here. Add replay cases where the command is wrapped in `bash -c` or `eval`.

### 11. Examples to block and to allow on each guard
- **Comes from:** [cc-bash-guard](https://github.com/tasuku43/cc-bash-guard) and `runok test` in [runok](https://github.com/fohte/runok).
- **Change:**
  - Add optional `examples: {block: [...], allow: [...]}` to the guard JSON (store.mjs `asGuard`).
  - `remember` refuses a guard that fails its own examples. This extends the existing "blocks its own instead" check at cli.mjs:343-346.
  - `nsit verify` runs the examples.
- **Why:** it catches automatically inferred guards that match too much, before they strike.
- **Effort:** S.
- **Risk:** low.

### 12. Scope by file content
- **Comes from:** the `regex` frontmatter in [Continue rules](https://docs.continue.dev/customize/deep-dives/rules).
- **Change:** add an optional `--contains REGEX` scope. On PreToolUse, match Write against `tool_input.content` (the file often does not exist yet), Edit/MultiEdit against the file on disk plus `new_string`, and Read against the first 64 KB on disk. Inject the memory if the regex matches.
- **Why:** it fits rules like "files that import the old client must use X", which no path glob can express.
- **Effort:** M.
- **Risk:** slower hooks on large files. Cap the bytes read and the number of `contains` memories.

## 4. Ideas rejected

- **Pipelines that use an observer model** (claude-mem, claude-remember, ECC, memory-compiler, the claude-smart backend): they need a model call per session or per batch of tool calls. That breaks the no-network, zero-dependency and offline-test rules.
- **Semantic dedupe with embeddings or a small local model** (Cognee, Mem0, the ACE analyzer): needs model weights or a vector store. Idea 6 is the substitute without dependencies.
- **More Stop holds, triggered by tool-call volume or every N prompts** (self-improving-skills, claude-memory-engine): nsit's own data shows holds rarely lead to saves, and wasted holds were the main source of noise. The idea 1 queue captures without holding.
- **A handoff turn after an idle timer** (auto-handoff): depends on the early-access function-hooks API and spends a model turn.
- **A hosted or cross-agent store keyed on a hash of the git remote** (supermemory, ECC): needs a network service. nsit's shared tier is already committed in the repo, so it travels with clones without that key.
- **Citation markers in replies** (claude-smart): adds visible text to every answer. The score derived from history in idea 4 gets most of the signal without it.
- **Generic rule packs for destructive commands** (dcg, cc-safety-net): a crowded field, and Claude Code's native permissions keep taking it over. oryband's hook was archived for that reason.
- **Graph or bi-temporal stores** (Graphiti, mnemonic MIF): too heavy for rule files. `--supersedes`, the retire reason and history.jsonl already answer "what replaced this".
- **Writing managed sections into CLAUDE.md** (auto-memory, auto-sop): duplicates nsit's injection at the point of use, and every rule would then cost tokens in every session.
- **A mandatory reflection prompt every turn** (the Claudeception activator): injects on every prompt. nsit's rule of staying quiet unless there is a signal is the better trade.
- **Promoting rules across projects by confidence** (ECC `/promote`): little value for a store that lives in one repo, and it needs a cross-repo index outside the project.

## 5. Sources

- https://github.com/thedotmack/claude-mem
- https://github.com/supermemoryai/claude-supermemory
- https://github.com/Digital-Process-Tools/claude-remember
- https://github.com/Digital-Process-Tools/claude-jit-context
- https://github.com/affaan-m/everything-claude-code
- https://github.com/coleam00/claude-memory-compiler
- https://github.com/HelloRuru/claude-memory-engine
- https://github.com/severity1/claude-code-auto-memory
- https://github.com/zircote/mnemonic
- https://github.com/obie/auto-handoff
- https://github.com/EndUser123/snapshot
- https://github.com/BayramAnnakov/claude-reflect
- https://github.com/blader/Claudeception
- https://github.com/blader/claude-code-continuous-learning-skill
- https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-md-management
- https://github.com/omril321/claude-code-reflector
- https://github.com/dankefox/claude-code-reflection-hook
- https://github.com/auto-sop/auto-sop
- https://github.com/alexwwang/claude-code-reflect
- https://github.com/usadaiwei/fix-then-learn
- https://github.com/ace-agent/ace
- https://github.com/bmadcode/cursor-auto-rules-agile-workflow
- https://github.com/ReflexioAI/claude-smart
- https://github.com/alirezarezvani/claude-skills/tree/main/engineering-team/self-improving-agent
- https://github.com/unim0cha/self-improving-skills
- https://github.com/obra/episodic-memory
- https://github.com/anthropics/skills/tree/main/skills/skill-creator
- https://github.com/anthropics/skills
- https://code.claude.com/docs/en/skills
- https://github.com/obra/superpowers
- https://github.com/anthropics/claude-plugins-official/tree/main/plugins/hookify
- https://github.com/kenryu42/cc-safety-net
- https://github.com/Dicklesworthstone/destructive_command_guard
- https://github.com/ldayton/Dippy
- https://github.com/fohte/runok
- https://github.com/tasuku43/cc-bash-guard
- https://github.com/owayo/claw-hooks
- https://code.claude.com/docs/en/permission-modes
- https://github.com/microsoft/agent-governance-toolkit
- https://github.com/kornysietsma/claude-code-permissions-hook
- https://docs.github.com/en/copilot/concepts/agents/copilot-memory
- https://docs.devin.ai/desktop/cascade/memories
- https://cursor.com/docs/rules
- https://docs.cline.bot/customization/cline-rules
- https://kiro.dev/docs/steering/
- https://docs.devin.ai/product-guides/knowledge
- https://ampcode.com/docs/customize/agents-md
- https://learn.chatgpt.com/docs/agent-configuration/agents-md
- https://geminicli.com/docs/cli/gemini-md/
- https://docs.continue.dev/customize/deep-dives/rules
- https://roocodeinc.github.io/Roo-Code/features/custom-instructions
- https://github.com/getzep/graphiti
- https://github.com/mem0ai/mem0
- https://github.com/xiaowu0162/LongMemEval
- https://github.com/basicmachines-co/basic-memory
- https://github.com/modelcontextprotocol/servers/tree/main/src/memory
- https://github.com/letta-ai/letta
- https://github.com/langchain-ai/langmem
- https://github.com/WujiangXu/A-mem
- https://github.com/topoteretes/cognee
- Local code checked under /Users/nikashio/.t3/worktrees/Hackathon/t3-167ea735-f4e54129957c6a9a/solution: src/events.mjs, src/cli.mjs, src/text.mjs, src/store.mjs, src/types.mjs, src/history.mjs, src/shell.mjs, src/rules-guard.mjs, hooks/hooks.json, skills/memory/SKILL.md. Also checked in the repo root (/Users/nikashio/.t3/worktrees/Hackathon/t3-167ea735-f4e54129957c6a9a): README.md and evals/results/*.json.