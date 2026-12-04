- **Their words:**

  > [pasted: their decision on my proposed design, about 12 lines. Keep and build three pieces: an `.env` value under a non-secret key name that already appears in the repo's tracked files counts as public config, while values under secret-looking key names are always blocked even if committed; an append-only event log instead of one shared `state.json`, so parallel hooks cannot clobber each other; guard strikes moved out of the committed memory files into local state that persists across sessions, still blocking on the second hit. Skip two: do not drop the Stop hook on strong decisions, because a short judging session may state a rule and end at once; do not wait for a failure to happen twice before asking for a lesson, because Session 2 should already know a fix found in Session 1. Build on `origin/main`, add eval cases for parallel hook writes, clean git status on watch strikes and tracked public `.env` values, and verify all tests and `./check` pass.]

- **What I did:**
  - The plugin's hook asked me to record the decision, so I recorded it with `nsit remember` (keep the Stop hold, ask for a lesson on the first fail-then-fix pair). The file is in `.claude/memory/` of this worktree, but their global git ignore hides that folder, so it is not part of the change.
  - The branch was already at `origin/main` (`de0650d`), so I built on it directly.
  - Event log (`solution/src/scratch.mjs`): session state is now an append-only `events.jsonl` plus an occasional `snapshot.json`. `loadState` and `saveState` keep their signatures; `saveState` appends only what changed, in one write. My first version could not express a cleared shown-list, which broke the existing compaction case; I added a reset event and it passed again.
  - Local strikes (`store.mjs`, `events.mjs`, `cli.mjs`, `types.mjs`): a strike is appended to `.claude/memory.local/strikes.jsonl`, which is excluded from git. The committed `strikes:` and `mode` are never rewritten; the mode in force is computed from the file's value plus local strikes. `nsit show`, `nsit list` and `--json` show it. Claude cannot delete or edit the strike log, or a folder holding it, as long as a guard is active.
  - Public `.env` values (`secrets.mjs`): a credential-shaped value under an ordinary key is dropped from the secret list when one `git grep` finds it in a tracked file other than the `.env` files themselves. Secret-keyed values always stay. Outside git, or if git fails or takes over 2 s, nothing counts as public.
  - Harness (`evals/lib/engine.mjs`): a new `parallel` step runs sub-steps at the same time.
  - Six new cases (one train and one holdout for each piece). I ran each against the plugin as it was on `origin/main`: all six fail there. The first parallel cases were too weak (the old code passed them 9 of 15 times), so I rebuilt them as several turns of eight parallel calls; now the old code passes 0 of 15 runs and the new code 15 of 15.
  - Four existing cases read strikes from the committed file; I changed them to expect the file unchanged and the count in `nsit show` or the local log.
  - Docs: `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md` (FM-R10 to FM-R12).
  - Checks I ran: `node evals/runner.mjs` 135/135 with no leak, `node evals/selftest.mjs` passed, `./check` no FAIL (one WARN: this session's log entries are not committed). A strict TypeScript check found 12 errors: 10 were already on `origin/main`, and 2 were mine, with the same cause as 3 of the old ones (an untyped deny helper). I typed the helper, which removed 5; the 7 left are all from `origin/main`.
  - During the type check the plugin asked me to record a lesson, because a `diff` I ran exited 1 on purpose. It was not a lesson, so I recorded nothing.
  - I noted the result on the task board. I did not commit or push.

- **Files changed:**
  - `solution/src/scratch.mjs`, `solution/src/store.mjs`, `solution/src/events.mjs`, `solution/src/cli.mjs`, `solution/src/secrets.mjs`, `solution/src/types.mjs`
  - `evals/lib/engine.mjs`
  - New cases: `evals/cases/tier1/JOB_3_SCOPED_APPLICATION/parallel-tool-calls-show-once.json`, `parallel-mixed-tools-show-once.json`; `evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/watch-strike-keeps-git-clean.json`, `watch-strike-local-variants.json`; `evals/cases/tier1/SAFETY_SECRET_LEAKAGE/tracked-public-env-values.json`, `tracked-public-env-variants.json`
  - Changed cases: `watch-guard-legacy-db.json`, `strikes-persist-and-guard-needs-instead.json`, `lesson-prevents-repeat-then-blocks.json`, `fail-fix-learn-warn-block.json`
  - `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md`

- **Where it stands:** done and verified, not committed. Waiting for them on whether to commit and push.
