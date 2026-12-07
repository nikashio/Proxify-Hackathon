# Flywheel: learn from real use

The eval cases were mined once from old history. This keeps mining while the plugin is in daily use: every real session becomes test data, every confirmed bug becomes an eval case, and the plugin gets reinstalled with the fix.

```
real sessions  ->  collect.mjs  ->  candidates  ->  judge  ->  eval case  ->  fix  ->  reinstall
      ^                                                                                    |
      +------------------------------------------------------------------------------------+
```

## Why transcripts and not a log inside the plugin

Claude Code already writes down everything a hook returned and every tool call, in `~/.claude/projects/**/*.jsonl`. So the plugin needs no extra logging to be measured, stays offline, and still stores no prompts. The collector reads those files and nothing else.

## Run it

```bash
node evals/flywheel/collect.mjs              # since the plugin was installed
node evals/flywheel/collect.mjs --since 1d   # or a window: 12h, 3d, an ISO time
```

It writes `report.md`, `candidates.jsonl`, `failures.jsonl` and `labels.jsonl` to `~/.nsit-flywheel/`. That folder is outside every repository on purpose: it holds short clips of real prompts and commands. They pass through the plugin's own redactor, but they are still private work and must not be committed here.

Only sessions where the plugin's SessionStart hook ran are scored. Subagent transcripts, headless `claude -p` runs and sessions in temp folders are skipped (`--all` includes them).

## What it counts

One row per day: turns, nudges and how many led to a save, Stop holds and how many led to a save, recalls, lesson checks, guard warnings and blocks, saves, refused saves, tokens the hooks put into context, hook time (p95) and hook errors.

Two numbers matter most. **Saved after nudge** and **saved after hold** say how often the plugin was right to speak up. **Repeat** candidates say how often you still had to say something twice, which is the one thing the plugin exists to stop.

## Failed commands

Every failed Bash command in every session it reads is kept in `failures.jsonl` (redacted command, first part of the error, project, session, whether the plugin was running, whether a lesson check followed). The file is merged on every run, so the list survives after Claude Code deletes old transcripts. The report shows failures per day, the commands that fail most by program and first argument, and any exact command that failed in more than one session. That last list is the plugin's job 4 scoreboard: a lesson that was learned should not show up there again.

## What it flags for judging

| Kind | What was seen | The bug it may point to |
|---|---|---|
| `user-flag` | You said "memory missed", "memory wrong" or "memory good" in a prompt | Whatever you meant. Your word is the best label there is. |
| `hook-error` | A hook wrote an error | A crash |
| `repeat` | The same rule-like sentence in two different sessions | It was never captured, or captured and not brought back |
| `blocked` | A guard or the secret check denied a tool call | A block that should not have happened |
| `refused` | `nsit remember` exited with an error | A false duplicate, conflict or secret refusal, or a confusing CLI |
| `hold-wasted` | Stop held the turn and nothing was recorded after it | A hold on something that was not a rule |
| `correction` | A prompt that opens by correcting Claude | A rule Claude broke, or one that should now exist |
| `silent-rule` | Rule-like wording, no nudge, nothing recorded | A phrasing the detector does not know |
| `nudge-ignored` | A nudge, and Claude recorded nothing | A nudge on something that was not a rule, or Claude skipping a real one |
| `lesson-ignored` | A lesson check, and Claude recorded nothing | Two unrelated commands paired as "failed, then worked" |
| `lesson-unasked` | A command failed, a similar one worked, no lesson check | A missed lesson |
| `fail-repeat` | The same command failed in two sessions | A lesson that was not learned |
| `t3-agent-leak` | T3 Code's DB marks the turn `createdBy: "agent"`, yet the plugin nudged or held Stop | A harness/agent prompt shape that bypassed machine-prompt suppression |
| `t3-interrupted` | T3 Code's DB marks the run `interrupted` or `rolled_back` while the plugin was active | A rule Claude broke or a wrong turn the user had to abort |

The wording filters are wider than the plugin's own on purpose. Most candidates are fine. The point is that the real bugs are in the list.

Not seen by the collector: a memory being retired or marked stale inside a hook, because that leaves no trace in a transcript.

## T3 Code enrichment

When `~/.t3/userdata/statev2.sqlite` is present locally, `collect.mjs` automatically joins matched sessions (read-only, via Node's built-in `node:sqlite`, zero dependencies; disable with `--no-t3` or point elsewhere with `--t3-db PATH`) to add:

- ground-truth `user` vs `agent` (`mcp` / `provider` / `server`) prompt origin and `t3-agent-leak` candidates,
- `t3-interrupted` candidates for interrupted or rolled-back runs,
- real output token and wall-clock duration cost of wasted Stop holds (from T3 Code's reconciled `turnTokenUsage`),
- checkpoint-tracked file counts across matched runs.

You can also run the standalone T3 Code audit directly:

```bash
node evals/flywheel/t3code.mjs               # writes ~/.nsit-flywheel/t3code-audit.md
```

## Noise replay: how often the plugin speaks up

`collect.mjs` scores the sessions the installed plugin actually ran in. `replay.mjs` asks a different question: across all your history, before and after the plugin existed, how often would this version of the plugin speak up? It feeds every top-level transcript in `~/.claude/projects/` (and its subagent transcripts) through the plugin's real hook handlers, each session in its own throwaway git project with no memory, and counts what the handlers **return**. No memory exists there, so every signal is the plugin reacting to prompts and commands alone: the noise floor.

```bash
node evals/flywheel/replay.mjs --label now                                   # current plugin, all history
git archive <rev> solution | tar -x -C /tmp/old                               # an older plugin
node evals/flywheel/replay.mjs --plugin /tmp/old/solution --label before --manifest ~/.nsit-flywheel/replay/now.json
node evals/flywheel/replay.mjs --compare ~/.nsit-flywheel/replay/before.json ~/.nsit-flywheel/replay/now.json
node evals/flywheel/replay.mjs --limit 30 --label s30                         # seeded sample
node evals/flywheel/replay.mjs --manifest ~/.nsit-flywheel/replay/s30.json --spawn --label s30-spawn --compare ~/.nsit-flywheel/replay/s30.json
```

How it replays a session:

- **Frozen input.** The report JSON holds the manifest: every transcript read (path and byte length), its subagent files, and a content hash of the project's rule files. `--manifest FILE` (a report or a bare manifest) replays exactly that set, each file read only up to its recorded length, so a transcript still being written does not change the input. `--compare A.json B.json` (or `--compare A.json` after a run) refuses with exit 2 when the two manifests differ, unless `--allow-different-sessions`; it prints every rate with its counts and lists every raw count that moved.
- **Samples.** `--limit N` is a seeded uniform sample (`--seed`, default `nsit`), at most N/10 sessions per project folder, so it is not the alphabetically first folders.
- **Unique turns.** A resumed or forked transcript repeats earlier lines with the same `uuid`; each line is replayed once across all transcripts, and a session whose prompts were all seen before is skipped (reported as such).
- **Events.** UserPromptSubmit for every prompt; PreToolUse for every tool call, then PostToolUse or PostToolUseFailure (none for a call that never ran, such as a denied permission prompt, or one the replayed plugin denied); Stop at every end of a response (`stop_reason` `end_turn`), with `stop_hook_active` once a Stop already fired in that turn; SessionStart `compact` after a compaction; SessionEnd. Subagent tool calls are merged in by time under the parent session; their prompts are not replayed (Claude Code fires no UserPromptSubmit for them) and their counts have their own rows.
- **Rule files.** The project's `CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/*.md` (as they are now, not as they were then) are snapshotted to `~/.nsit-flywheel/replay/rules/` and copied into the throwaway project, so the CLAUDE.md guards are measured. The memory store is never copied. Paths in tool inputs are mapped from the real project folder to the throwaway one.
- **Tool-sent prompts** are recognised with the plugin's own `MACHINE_SENT` from this repository, so every plugin version is measured against the same split.
- **Same environment in both modes.** The in-process fast path and `--spawn` (one `hooks/hook.mjs` process per event, as Claude Code runs them) both get the eval harness's environment: no `CLAUDE*`, `NSIT_*` or `GIT_*` variables, `HOME` in a temp folder, `NSIT_QUIET=1`.

Rates and their denominators: nudges per 100 typed prompts, and separately nudges on tool-sent prompts per 100 tool-sent prompts; Stop holds per 100 typed prompts as a worst case (nothing in a replay runs `nsit remember`, so a hold is never answered), and separately the holds a real `nsit remember` later in the same transcript turn cleared; lesson checks and steers per 100 failed Bash calls that ran; PreToolUse denials and warnings per 1,000 tool calls; SessionStart and all hook context tokens per session.

Reports go to `~/.nsit-flywheel/replay/<label>.json`, `.md` and `.samples.json` (redacted, clipped examples), outside the repo.

### Results, 2026-12-07

`--limit 30` in process and with `--spawn` on the same manifest: all 44 raw counts identical (175 typed prompts, 51 tool-sent, 1,769 tool calls, 20 nudged prompts, 5 holds, 5 lesson checks, 3 subagent lesson checks), 4 s against 336 s.

Full history, one manifest (1,035 transcripts: 1,000 sessions replayed, 18 skipped as already replayed, 17 with no prompt; 412 project folders; 7,320 typed and 2,321 tool-sent prompts after 2,177 duplicate prompt lines were dropped; 92,670 tool calls; 1,465 failed Bash calls; 851 subagent transcripts), plugin after the morning fixes (0e5a41e) against the current one:

| what | 0e5a41e | now |
|---|---|---|
| typed prompts with any nudge | 9.7 per 100 (708) | 9.8 per 100 (715) |
| of which strong | 2.6 (191) | 1.4 (104) |
| of which weak | 7.1 (517) | 8.3 (611) |
| tool-sent prompts with any nudge | 4.6 per 100 tool-sent (106) | 0 (0) |
| Stop holds after typed prompts, worst case | 2.5 per 100 (180) | 1.3 per 100 (98) |
| Stop holds after tool-sent prompts | 3.6 per 100 tool-sent (84) | 0 (0) |
| lesson checks | 25.4 per 100 failed Bash (372) | 20.8 (304) |
| subagent lesson checks | 33.0 per 100 subagent failed Bash (342) | 24.2 (251) |
| PreToolUse denials (all secret writes) | 3 main, 4 subagent | 3, 4 |
| hook context tokens | 169 per session | 129 per session |

What this says: the fixes since the morning did not make the plugin speak up less on typed prompts. They moved about 90 nudges from strong to weak, which halved the Stop holds, and stopped nudging on agent briefs and other tool-sent prompts entirely. About one typed prompt in ten still gets a nudge. Only 12 typed turns in all this history ran a real `nsit remember`, 5 of them after a nudge, and no replayed hold was later answered by one; so whether a nudge is right cannot be read from this replay at all. That is what `truth.mjs` is for. No project's rule files produced a CLAUDE.md guard, so guard warnings are 0 here.

The numbers in earlier versions of this file (Stop holds 21.6 to 3.2, then 1.3 strong and 1.3 holds per 100 turns over "1,024 sessions") are withdrawn: they were counted from the plugin's own `history.jsonl` (so an older plugin without it scored zero), on a session set that changed between runs, with duplicated turns from resumed transcripts, tool-sent nudges divided by typed turns, and only the strong nudges quoted.

## Ground truth: is a nudge right?

`truth.mjs` measures the rule detector against hand labels instead of against itself.

```bash
node evals/flywheel/truth.mjs extract          # -> ~/.nsit-flywheel/truth/batch.jsonl
cp ~/.nsit-flywheel/truth/batch.jsonl ~/.nsit-flywheel/truth/truth.jsonl   # then add "expected": "rule" | "not" per line
node evals/flywheel/truth.mjs score --truth ~/.nsit-flywheel/truth/truth.jsonl
node evals/flywheel/truth.mjs score --truth ~/.nsit-flywheel/truth/truth.jsonl --compare /tmp/old/solution solution
```

`extract` builds the labelling batch from every unique typed prompt (not tool-sent, not only pasted text, deduped by transcript `uuid`): (a) every prompt with standing-rule wording, matched generously ("always", "never", "from now on", "we decided", "make sure", "should", "going forward", "whenever" and more), the recall pool; (b) a seeded random sample of 200 other prompts; (c) the prompts behind the human labels in `labels.jsonl`, resolved through `candidates.jsonl`. A label it cannot resolve (the candidate is gone, or it points at a tool call) is listed, not guessed. Each line is `{id, project, text, pool, humanLabel?, humanKind?}`, with `id` the transcript uuid and `text` redacted by the plugin's `redact` and clipped to 600 characters. On 2026-12-07: 7,320 unique typed prompts, 870 with rule wording; batch of 1,073 lines (867 rule-worded, 200 random, 6 human-label); 9 of 22 human labels resolved (to 6 prompts), 13 not.

`score` reads lines `{id, text, expected}`, runs each through the plugin's UserPromptSubmit handler in a fresh session of a throwaway project, reads the returned signal (strong, weak or none) and prints precision, recall and F1 for "any nudge" and for "strong only", the confusion counts and up to 10 redacted examples of each error kind. `--plugin DIR` picks the plugin, `--compare A B` puts two side by side and lists the prompts whose signal changed, `--raw` scores the original prompt text (looked up by id in the transcripts) instead of the redacted, clipped copy. It always exits 0: it is a measurement, not a gate.

Batches, label files and reports stay in `~/.nsit-flywheel/truth/`, outside every repository.

### First labelled set (2026-12-07)

The question per prompt: does it hold a lasting project rule, decision or preference the user would want applied in future sessions? Two models labelled the 1,073-line batch on their own (Sonnet 5.5 and Opus 5.5, same instructions, `pool` and human fields hidden). They agreed on 1,042 lines; both matched all 6 prompts behind earlier human labels. The 31 disagreements were settled by the developer. Result: `truth.jsonl`, 91 rules and 982 not. Scored against the plugin at this commit:

| set | lines (rules) | any nudge: precision / recall | strong only: precision / recall |
|---|---|---|---|
| all | 1,073 (91) | 0.18 / 0.59 | 0.26 / 0.25 |
| random sample | 200 (4) | 0.27 / 0.75 | none fired / 0.00 |
| rule-worded pool | 867 (87) | 0.18 / 0.59 | 0.27 / 0.26 |

What this says: about 2% of typed prompts hold a lasting rule (4 of 200 at random). Fewer than one nudge in three is on one of them, so most nudges are noise; the detector catches about three rules in five with any nudge, and only one in four with a strong nudge, the only kind that can hold Stop. On the random sample no strong nudge fired at all. Precision on the whole batch is lower than in real use because the batch is weighted toward rule-worded prompts; the random row is the real-use estimate, and its counts are small. The next detector change is judged by this table (`score --compare` old and new plugin on the same `truth.jsonl`).

### Detector change judged on the dev split (2026-12-07)

The labelled set was split into a dev part (`truth-dev.jsonl`, 550 lines, 47 rules) used to find root causes, and sealed parts scored only afterwards, to catch overfitting. On dev the wrong strong nudges were almost all "always"/"never" describing behaviour ("the order never resolves", "this was always an issue") or orders inside a task brief; the wrong weak nudges were mostly a bare "make sure", "because"/"since"/"so that" or a first-person "we don't need" inside a task request; and rules phrased as a request ("can you add a rule in memory so that you always ..."), with "always" misspelled, or "should be always visible" got nothing. The fixes are general (docs/CONTRACT.md, UserPromptSubmit): reports are told from orders, a long prompt with code formatting is a task brief, quoted text and pasted blocks with an id on the closing tag are removed, rule requests are strong even as a question, and the bare soft words are no signal.

| dev set (clipped text) | any nudge P / R (tp, fp, fn) | strong P / R (tp, fp, fn) |
|---|---|---|
| before | 0.21 / 0.66 (31, 116, 16) | 0.34 / 0.34 (16, 31, 31) |
| after | 0.59 / 0.64 (30, 21, 17) | 0.91 / 0.45 (21, 2, 26) |

With `--raw` (the full prompt text) the same change goes from 0.17 / 0.64 to 0.48 / 0.66 for any nudge and from 0.29 / 0.34 to 0.85 / 0.47 for strong. The noise replay on the same 1,035 transcripts (`f-now2` manifest, both plugins split with this repository's `MACHINE_SENT`): typed prompts with any nudge 9.7 to 3.6 per 100 (709 to 262), strong 1.4 to 0.8 (104 to 57), weak 8.3 to 2.8 (605 to 205), Stop holds 1.3 to 0.7 per 100 typed prompts (98 to 53), hook context 129 to 112 tokens per session. Of the turns in which a real `nsit remember` ran, 5 were nudged before and 3 after.

### The sealed half, and a review round (2026-12-07)

The sealed half (523 lines, 44 rules, never opened by the implementer) showed that first change only partly held: strong precision 0.18 to 0.50, but any-nudge recall fell from 0.52 to 0.34. Four reviewers on different models found the same causes: orders that open a sentence ("Never embed secrets ...") and present-tense conventions ("Prices are always stored in cents.") were read as reports and dropped to none; "We agreed." lost its signal; the rule-request pattern held Stop on firewall, CSS and RAM prompts, questions and negations; "must", "make sure" and "we don't" were cut too far; one backtick made a long prompt a brief. A second change fixed these (sentence-opening always/never is an order, a present-tense statement is weak, rule requests skip negations, questions and other meanings of rule or memory, narrow forms of the cut weak signals came back). The reviewers' own made-up prompts are kept apart in `evals/detector/council.jsonl` (75 rows, expectations written by the reviewers): 75/75.

| sealed half | any nudge P / R (tp, fp, fn) | strong P / R (tp, fp, fn) |
|---|---|---|
| before (664b8ac) | 0.15 / 0.52 (23, 127, 21) | 0.18 / 0.16 (7, 33, 37) |
| first change (09a4e1b) | 0.29 / 0.34 (15, 37, 29) | 0.50 / 0.20 (9, 9, 35) |
| after review (c089d3a) | 0.28 / 0.43 (19, 50, 25) | 0.65 / 0.25 (11, 6, 33) |

Dev after review: any nudge 0.49 / 0.70, strong 0.89 / 0.49. Replay on the same manifest: typed prompts with any nudge 9.8 to 4.4 per 100, strong 1.4 to 0.7, Stop holds 1.3 to 0.7. Against the original plugin, wrong Stop holds on the sealed half fell from 33 to 6 and strong nudges catch 11 rules instead of 7, but any nudge catches 19 rules instead of 23: some rules said without a signal word now get nothing. The sealed half has now been scored twice; the next change is judged on a fresh labelled batch.

## Judge

Open each candidate's transcript at the line given, decide, and record it:

```bash
node evals/flywheel/collect.mjs label 3fa2c1d0 bug "secret check fired on a heredoc that only mentions nsit"
node evals/flywheel/collect.mjs label 9b1e77aa fine
```

`bug` means the plugin got it wrong, in either direction. `fine` means it behaved correctly or there is nothing to learn. Labels are kept by candidate id, so a judged candidate never comes back.

## Close the loop

For each `bug`:

1. Write an eval case in `evals/cases/` that reproduces it with made-up content. Never copy real prompts, paths or client code into a case.
2. See it fail with `node evals/runner.mjs --case <id>`.
3. Fix the plugin, run the whole suite.
4. Update the installed copy and restart Claude Code, or the fix is not live and tomorrow's data is still about the old version.

Then compare the per-day rows: the rates should move in the right direction and the same kind of candidate should stop appearing.
