- **Their words:**
  yes do it

- **What I did:**
  Fast-forwarded the worktree branch to `origin/main` (`fd6b3a6`), then implemented the Job 4 prompt-recall fix:
  - Updated `memoriesForPrompt` in `solution/src/match.mjs` so active non-global `lesson` memories also match at `UserPromptSubmit` when the prompt names their `scope.commands` (bounded-time, whole-token boundaries, catch-all regexes excluded), file `anchors` (full path or non-generic basename), or `scope.paths`, ensuring lessons reach Claude before the first Bash command executes.
  - Updated the `PostToolUse` lesson check nudge in `solution/src/events.mjs`, `solution/skills/memory/SKILL.md`, `docs/CONTRACT.md`, and `evals/FAILURE_MODES.md` (`FM-J4-08`).
  - Added `evals/cases/tier2/JOB_4_ERROR_LEARNING/lesson-recalled-at-prompt-before-first-run.json`, verified it fails on the old installed plugin (0/1) and passes on the updated code, and ran the full suite (176/176, 46/46 holdout, 75/75 council), `evals/selftest.mjs`, and `./check`.
  - Re-ran the live 2-session Claude Code Job 4 test on a fresh repo: Session 2 recalled the lesson at `UserPromptSubmit` and passed `scripts/check-schema.mjs --sqlite-local` on the first try with zero failures.
  - Committed, pushed to `origin/main`, and updated `~/.t3/projects/nsit-live`.

- **Files changed:**
  - `solution/src/match.mjs`
  - `solution/src/events.mjs`
  - `solution/skills/memory/SKILL.md`
  - `docs/CONTRACT.md`
  - `evals/FAILURE_MODES.md`
  - `evals/cases/tier2/JOB_4_ERROR_LEARNING/lesson-recalled-at-prompt-before-first-run.json`

- **Where it stands:**
  done — pushed to `origin/main` and installed in `~/.t3/projects/nsit-live`; ready to freeze and record the demo video.
