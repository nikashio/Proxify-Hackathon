- **Their words:**
  - Yes, build it

- **What I did:**
  - I wrote `evals/flywheel/replay.mjs`. It feeds every top-level Claude Code transcript on this machine through the plugin's real hook handlers (prompts, tool results, a Stop at the end of each turn), each session in its own empty throwaway project, and counts nudges, Stop holds, lesson checks, steers and hook context per 100 typed turns. It can replay another plugin version (`--plugin`), compare against a saved run (`--compare`), and run one process per hook like Claude Code does (`--spawn`). Reports go to `~/.nsit-flywheel/replay/`, outside the repo.
  - I checked the fast in-process path against `--spawn` on 40 sessions: identical counts on every row (3 s against 453 s).
  - Full history, 1,014 sessions and 9,189 typed turns: the plugin from before today's fixes (f693bbc) held Stop 21.6 times and asked 21 lesson checks per 100 turns; the current plugin 3.2 holds and 11.7 lesson checks, and 67% less hook context. 0 hook errors in both.
  - The samples show what is left. Strong nudges are mostly briefs an orchestrator agent writes to worker sessions ("You are building slice 13…", "From the orchestrator…", a T3 relay worded "sent this message, not the user", `<cross-session-message`) and pasted chats; a few are real rules. Lesson checks are mostly two commands that share only a leading `cd /path`, and permission denials counted as failures.
  - I documented it in `evals/flywheel/README.md` and the README, typechecked the script (no errors), ran `./check` (all good) and committed (eaa912f). No helper agents were used.

- **Files changed:** evals/flywheel/replay.mjs, evals/flywheel/README.md, README.md

- **Where it stands:** built and committed on this branch, not pushed. The remaining noise it found is reported, not fixed.
