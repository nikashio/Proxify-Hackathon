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

The wording filters are wider than the plugin's own on purpose. Most candidates are fine. The point is that the real bugs are in the list.

Not seen by the collector: a memory being retired or marked stale inside a hook, because that leaves no trace in a transcript.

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
