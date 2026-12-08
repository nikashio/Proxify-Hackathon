**Their words:**
(no new message; the helper agent finished and I was called back)

**What I did:**
- The Opus helper agent finished the third fix round and reported both blockers and the five smaller items fixed, with four new train cases and a new fuzz position for the prompt path.
- I ran the checks myself: suite, selftest, `./check` and the full fuzz all passed on its tree.
- I replayed the reviewer's blocker inputs through the real hook process and the CLI. That found two problems the helper's cases did not: `redis-cli AUTH <password>` followed by more words still kept the password (it took the password for a user name and hid the next word instead), and three ordinary rules that only mention a flag were refused (`redis-cli auth is required ...`, `never -p on the command line`, `-a from REDIS_PASSWORD`).
- I fixed both myself in solution/src/secrets.mjs: both words after AUTH are now hidden, and an ordinary sentence word after one of these flags is not treated as a value. I added one train case for it, corrected the contract line, and bumped the case counts in README.md and evals/README.md.
- After my change: my replay shows no leak and all eight ordinary rules are accepted; the suite is 252/252 with the holdout lock verified; the selftest passes; `./check` has no FAIL (the same 2 WARN about the worklog); the full fuzz tried 22,644 placements with none leaked. I also confirmed the new case fails on the plugin at 6db9c60.
- I committed everything as 8c16359, including earlier worklog entries. Not pushed.
- I started a narrow Gemini 4 Neon re-check of this commit as a read-only delegate.

**Files changed:**
Committed in 8c16359. By the helper agent: solution/src/secrets.mjs, solution/src/learned.mjs, solution/src/events.mjs, solution/src/cli.mjs, solution/src/vocab.mjs, evals/learned-fuzz.mjs, four new train cases under evals/cases/, docs/CONTRACT.md, README.md, evals/README.md, evals/FAILURE_MODES.md. By me: solution/src/secrets.mjs (redis AUTH rule, sentence words), evals/cases/tier1/SAFETY_SECRET_LEAKAGE/cli-credential-in-a-sentence.json (new), docs/CONTRACT.md (one line), README.md and evals/README.md (case counts).

**Where it stands:**
Not finished. Waiting for the narrow Neon re-check. Nothing is pushed and the installed copy is not updated.
