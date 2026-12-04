# Baseline committed, hill-climb started

- **Their words:** none since my last entry. This reply continued the work they asked for earlier (the four-phase plan).

- **What I did:**
  - A helper agent (the case writer, Opus) had reported 80 eval cases, Contract v1 (promises P1 to P26), `evals/FAILURE_MODES.md` and a saved baseline.
  - I checked that report myself: I ran the full suite against the unchanged plugin, ran the runner's selftest, ran `./check`, confirmed `solution/` was untouched, and read every addition to `docs/CONTRACT.md`.
  - Baseline I measured: tier 1 29/49, tier 2 19/31, total 48/80 (60.0%), 14,295 injected tokens, tier 1 in 2.47 s. One fake secret reached session scratch, so the suite exits 4 by design. Train only: 36/60.
  - I committed the cases, contract, failure modes, runner changes, baseline file and earlier log entries as `6cf8aad` on this branch. I did not push.
  - I started one helper agent (Opus) in its own worktree to change `solution/` until every train case passes. It may not open or run the 20 holdout cases; I will run those myself.
  - I started a background watcher that tells me if a helper's log goes quiet for 12 minutes.
  - The secrets scout (Sonnet) is still running and has not delivered its report.
  - `./check` has one FAIL left: `README.md` is still the challenge brief. I have not written it yet; it should describe the final behaviour.

- **Files changed:** committed in `6cf8aad`: `docs/CONTRACT.md`, `evals/README.md`, `evals/lib/engine.mjs`, `evals/selftest.mjs`, `evals/FAILURE_MODES.md`, `evals/results/baseline.json`, 49 new files under `evals/cases/`, 2 under `evals/fixtures/selftest-cases/`, 3 earlier `.worklog/` entries. New: this entry.

- **Where it stands:** not finished. Phases 1 to 3 are done and committed. Phase 4 stage 1 is running in a helper agent; stage 2 (fewer tokens), the holdout check, the README and the final `./check` and `./try-plugin` runs are still to do.
