**Their words:**
fix do not show fail in the video demo man

**What I did:**
- Found why the lessons scene saved nothing. Claude ran `pnpm test 2>&1 | tail -40`. The pipe hides the exit code, so the plugin never saw the "Tests 152 failed" summary as a failure.
- Added a check in `solution/src/text.mjs` for a test runner's own failure summary when the exit code is hidden. It covers vitest, jest, pytest, mocha, cargo, go and the pnpm/npm closing line. I wired it into the PostToolUse failure path in `solution/src/events.mjs`.
- Added an eval case. It fails without the fix and passes with it. The full suite passes 253/253, `claude plugin validate` passes, and `./check` shows no FAIL (2 WARN about personal paths in earlier worklog entries, which I may not edit).
- Committed e1f3c41 and pushed it to main (fast-forward from b7122a0), plus the branch t3/lesson-piped-test-failure.
- Re-froze the demo plugin from the new commit. Ran a live `claude -p "Run the tests."` trial on the demo repo: it saved the lesson (`memory: saved [node-25-run-frontend-tests-node]`).
- Reset the demo memory, dismissed the pnpm starter proposal again, and changed the s4a scene to wait for `saved [`. Started re-recording all 14 scenes in the background.

**Files changed:**
- solution/src/text.mjs
- solution/src/events.mjs
- evals/cases/tier2/JOB_4_ERROR_LEARNING/piped-test-failure.json
- README.md (case count 252 to 253)
- Recording files outside the repo: ~/demo-shots/nsit-video2/gen.mjs, trial2.sh

**Where it stands:**
Not finished. The plugin fix is done and pushed. The scenes are recording now. The edit and the length check come after the recording finishes.
