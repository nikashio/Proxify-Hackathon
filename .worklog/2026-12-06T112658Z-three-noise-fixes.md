- **Their words:**
  - Yes, fix them

- **What I did:**
  - I linked this session to board task T-509 and noted the work there.
  - I pulled the real text of a `<task-notification>` prompt and a T3 "Delegated task node:" prompt from the transcripts, then wrote three eval cases from those prompts and the real failing commands. All three failed on the current code.
  - I changed `solution/src/text.mjs`: those two prompt kinds (plus `<ci-monitor-event` and `<side-sessions-event`) count as sent by a tool, and a new `exploratoryFailure` check says a failure with exit code 1 from a search that found nothing, a heredoc or a script of more than three parts is not half of a lesson. Exit 127 still is. In `solution/src/events.mjs` such failures are no longer recorded for lesson pairing, and Stop now holds only for a strong rule the user typed; a lesson check is still asked in the turn and still logged as missed, but never holds Stop on its own.
  - Seven older cases expected a lesson check to hold Stop (two of them holdout). I changed only their Stop step to expect no hold plus the missed line in the history, because the contract changed; I did not tune the plugin to them.
  - I replayed the real flywheel candidates through the new code: 6 of 7 real lesson checks are now skipped (the one still asked is a real lesson, exit 127 from a zsh variable that does not split), and none of the 12 wasted holds would happen. The prompt part of the replay uses 240-character clips, so it is approximate.
  - Checks: suite 154/154, selftest passed, type errors 7 (unchanged), `./check` no FAIL, injected tokens 27,041 to 26,662. I updated docs/CONTRACT.md, the README, the memory skill and the eval docs, and committed (e411de4). No helper agents were used.

- **Files changed:** solution/src/text.mjs, solution/src/events.mjs, solution/skills/memory/SKILL.md, docs/CONTRACT.md, README.md, evals/README.md, evals/FAILURE_MODES.md, three new cases (harness-notifications-stay-quiet, exploratory-scripts-are-not-lessons, lesson-check-alone-does-not-hold-stop) and seven changed cases under evals/cases/tier2/.

- **Where it stands:** fixed and committed on claude/plugin-improvement-opportunities-5c49f2. Not pushed and not in the installed copy yet.
