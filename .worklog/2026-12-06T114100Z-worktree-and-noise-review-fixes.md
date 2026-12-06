- **Their words:**
  - ok review main now i made a wortree moemoey fix is it good ?
  - i made few more commit review them too than we can start fixing together
  - A

- **What I did:**
  - Reviewed `b18b2e6` (worktree memory fix) and `e411de4` (three noise fixes) and implemented the review fixes together.
  - In `solution/src/store.mjs`: changed linked-worktree shared-tier reads to `[own, main]` so branch edits win over `main` while uncommitted or ignored rules in `main` still appear; routed linked-worktree shared writes to `main` only when `.claude/memory/` is gitignored (tracked repos keep writes in the worktree so PRs include them); fixed `ignoredBy()` to ignore `!` negation rules (such as `!.claude/memory/*`) and use checkout-relative paths; guarded `localRoot()` with `path.basename(common) === '.git'` so bare-repo and submodule checkouts do not escape to a parent folder.
  - In `solution/src/check.mjs`: prevented `runCheck` and `stillActive` from writing status changes back to a shared memory file located in `main` when invoked from inside a linked worktree (the worktree still treats it as retired/stale in memory without dirtying `main`).
  - In `solution/src/events.mjs`: removed the dead `state.pending.push({ kind: 'lesson', ... })` in `onPostToolUse`; skipped `failCounts` loop-breaker increments on `comparisonOnly` and `exploratoryFailure` exits; moved `noteNsitCall` after `guardTamperDenial` and blocking guard checks so denied guard-tamper calls do not set `state.remembered` or leave stale `cliOffsets`; added a `SessionStart` review notice when `reviewLines.length > 0` with no active global rules.
  - Updated `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md`, `worktree-memory-outlives-the-worktree.json`, and `ignored-store-says-so.json` (verifying `--private` and `!` un-ignore rules stay quiet), and added `worktree-tracked-branch-stays-isolated.json`.
  - Checks: full suite 155/155 (97 Tier 1, 58 Tier 2, 0 secret leaks, 26,865 tokens), `evals/selftest.mjs` all checks passed, `./check` all PASS.

- **Files changed:** `solution/src/store.mjs`, `solution/src/check.mjs`, `solution/src/events.mjs`, `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md`, `evals/cases/tier2/BEHAVIORAL_INTEGRATION/worktree-memory-outlives-the-worktree.json`, `evals/cases/tier2/BEHAVIORAL_INTEGRATION/worktree-tracked-branch-stays-isolated.json`, `evals/cases/tier2/BEHAVIORAL_INTEGRATION/ignored-store-says-so.json`, and this worklog entry.

- **Where it stands:** verified, committed, pushed to `origin/main`, and pulled into `~/.t3/projects/nsit-live` on both machines.
