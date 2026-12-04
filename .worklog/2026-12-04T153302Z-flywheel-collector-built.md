- **Their words:** One more thing which is really important. I already installed this plugin. So I've installed it, and I'm gonna be using this for the next 5 days. And I want to create some type of data flywheel where we detect when it works and when it doesn't work, miss something, so that we can improve and iterate more we use it. That's the best way to achieve this.

- **What I did:**
  - I read the plugin's hooks and found that another session is already adding a history file inside the plugin (it is editing `solution/src` in its own worktree), so I did not touch `solution/`.
  - I looked at real Claude Code transcripts and confirmed they already record every hook output, every blocked tool call and every `nsit remember` call with its result. That makes them enough to measure the plugin with no new logging.
  - I wrote `evals/flywheel/collect.mjs`. It reads the transcripts of sessions where the plugin ran, counts per day what the plugin did (nudges, holds, recalls, lesson checks, blocks, saves, tokens injected, hook time, errors) and lists candidates to judge in 12 kinds, such as a rule said in two sessions, a block, a hold with nothing recorded, rule-like wording with no nudge. A `label` subcommand records a verdict (`bug` or `fine`) per candidate. Output goes to a folder in my home directory, outside the repo, because it holds redacted clips of real prompts.
  - I wrote `evals/flywheel/README.md`, which describes the loop: collect, judge, turn each bug into an eval case with made-up content, fix, reinstall.
  - I ran it on real use since the install (one scored session, this one). It found three candidates and I judged them: two are real plugin bugs that happened to me while building this (the secret check denied a Bash command that only mentioned the nsit command while editing an unrelated file, and a lesson check paired two unrelated commands), one was fine.
  - I ran it on a wider window that includes today's test sessions (133 scored sessions, 81 candidates) to exercise the signals, and on two synthetic sessions to exercise the four kinds real data had not produced yet (repeat, correction, user flag, hook error). All fired.
  - I ran the eval suite (109 of 109) and `./check` (all good), and typechecked the new file.
  - I added the work to my task board. I did not commit.

- **Files changed:** `evals/flywheel/collect.mjs`, `evals/flywheel/README.md`

- **Where it stands:** not finished. The collector works and is verified on real transcripts, but nothing is committed, the two bugs it found are not fixed, and nothing runs it daily yet. Waiting for them on whether to fix the two bugs here and whether to schedule a daily run.
