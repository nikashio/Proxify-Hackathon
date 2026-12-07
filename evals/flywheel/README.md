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

`collect.mjs` scores the sessions the installed plugin actually ran in. `replay.mjs` asks a different question: across all your history, before and after the plugin existed, how often would this version of the plugin speak up? It feeds every top-level transcript in `~/.claude/projects/` through the plugin's real hook handlers (typed and tool-sent prompts, every tool result, a Stop at the end of each turn), each session in its own empty throwaway project. No memory exists there, so every nudge, hold and lesson check it counts is the plugin reacting to prompts and commands alone: the noise floor.

```bash
node evals/flywheel/replay.mjs                                   # current plugin, all history
git archive <rev> solution | tar -x -C /tmp/old                   # an older plugin
node evals/flywheel/replay.mjs --plugin /tmp/old/solution --label before
node evals/flywheel/replay.mjs --compare ~/.nsit-flywheel/replay/before.json
node evals/flywheel/replay.mjs --limit 40 --spawn                 # one process per hook, as Claude Code runs them
```

Options: `--since 3d` or an ISO time, `--limit N` sessions, `--samples N` examples per kind, `--root DIR` for another transcript folder. Headless `claude -p` runs and sessions in temp folders are skipped, as in `collect.mjs`.

It prints strong and weak nudges, Stop holds, lesson checks, steers and hook context tokens, each as a count and per 100 typed turns, and writes `<label>.json` and `<label>.md` (with evenly spread examples, taken from the plugin's own redacted history lines) to `~/.nsit-flywheel/replay/`, outside the repo. The fast path calls the handlers in process; `--spawn` runs `hooks/hook.mjs` once per event instead. On 40 sessions both gave identical counts (3 s against 453 s).

A change that should cut noise is checked by comparing the two numbers; a change that adds a nudge shows up as a higher rate. Tool calls that never ran (a denied permission prompt, a declined call, a blocked call) are not replayed as failures, because Claude Code fires no PostToolUseFailure for them. The first version of the replay did, which put 635 denied calls among 1,077 lesson checks; its numbers on 2026-12-06 (Stop holds 21.6 to 3.2 per 100 turns with that day's first fixes, lesson checks 21 to 11.7) overstate lesson checks for every version. With denied calls left out, over 1,024 sessions and 9,143 typed turns, the plugin after that day's first fixes (0e5a41e) gave 3.2 Stop holds, 3.3 strong nudges and 4.6 lesson checks per 100 turns; after the fixes for agent briefs, pasted text and a shared `cd`, 1.3, 1.4 and 3.7, with 21% less hook context.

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
