- **Their words:**
  - Yes, fix it

- **What I did:**
  - I logged the work on the board as T-516 and linked this session.
  - I wrote two eval cases and saw both fail on the current code: a shared memory saved in a worktree must land in the main checkout, be seen by a second worktree and survive `git worktree remove`, while a memory committed only on the worktree's branch is still read there; and `nsit remember` must say when git ignores `.claude/memory/`.
  - I changed `solution/src/store.mjs`: in a linked worktree both tiers now live in the main checkout, the shared tier is read from there and then from the worktree's own folder, and new ids avoid both. I added `ignoredBy` (a read-only `git check-ignore`), and `solution/src/cli.mjs` prints one note line before the id when the store is ignored.
  - Checks: full suite 151/151 (the two new cases fail without the fix), selftest passed, type errors 7 before and 7 after with none in the changed files, `./check` no FAIL. A smoke test with my real home folder printed the note naming `~/.config/git/ignore:2`, wrote the memory to the main checkout, and `nsit list` still showed it after the worktree was removed.
  - I updated docs/CONTRACT.md section 1, the README and the eval docs, and committed on this branch (b18b2e6). No helper agents were used.

- **Files changed:** solution/src/store.mjs, solution/src/cli.mjs, docs/CONTRACT.md, README.md, evals/README.md, evals/FAILURE_MODES.md, evals/cases/tier2/BEHAVIORAL_INTEGRATION/worktree-memory-outlives-the-worktree.json, evals/cases/tier2/BEHAVIORAL_INTEGRATION/ignored-store-says-so.json

- **Where it stands:** fixed and committed on claude/plugin-improvement-opportunities-5c49f2. Not pushed, not merged to main, and the installed copy still runs the old code. The one real memory already stuck in the NextJs-FP T3 worktree has not been moved.
