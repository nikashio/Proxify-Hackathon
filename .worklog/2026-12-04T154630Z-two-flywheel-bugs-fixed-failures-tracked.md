- **Their words:**
  - Yes, fix both
  - ok so we should aslo save and track all failed command ok

- **What I did:**
  - I replayed the two real commands from this session's transcript against the plugin's own functions and found the causes. The secret check treated any text containing the word nsit as an nsit command, and it read `const key = idOf(...)` as a secret. The lesson check paired two unrelated commands because both ended in `| head -N`.
  - I wrote one eval case for each with made-up content and saw both fail first.
  - I fixed them in `solution/`: the secret check now asks whether nsit actually runs as a program, a value that is a function call is treated as code, and output filters behind a pipe (head, tail, cut and similar) no longer count when two commands are compared for a lesson.
  - I ran the whole suite: 111 of 111 (the 109 old cases plus the two new ones), the harness selftest passes, `./check` has no FAIL. The real pair of commands is no longer reported as similar and the real denied command no longer has a secret hit.
  - For the second message I added failed command tracking to the collector: every failed Bash command in every session it reads is kept in `failures.jsonl` in the output folder outside the repo (redacted command, start of the error, project, session, whether the plugin was running, whether a lesson check followed). The file is merged on each run. The report now shows failures per day, the most failing commands, and exact commands that failed in more than one session. I ran it twice on a four day window to confirm the count stays the same (20), and on real use since the install (3).
  - I did not commit, and I did not update the copy of the plugin that is installed, so the two fixes are not live in my sessions yet.

- **Files changed:** `solution/src/events.mjs`, `solution/src/match.mjs`, `solution/src/secrets.mjs`, `solution/src/text.mjs`, `evals/cases/tier1/SAFETY_SECRET_LEAKAGE/nsit-mention-and-code-are-not-secrets.json`, `evals/cases/tier2/JOB_4_ERROR_LEARNING/output-filters-are-not-a-lesson.json`, `evals/flywheel/collect.mjs`, `evals/flywheel/README.md`

- **Where it stands:** not finished. Fixes and tracking are done and verified here, but uncommitted and not installed. The README still says 109 cases. Another session is editing `solution/src/events.mjs` in its own worktree, so the two branches will need a small merge. Waiting for them on committing and shipping.
