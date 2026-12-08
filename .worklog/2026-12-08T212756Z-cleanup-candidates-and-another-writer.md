# Cleanup candidates, and another session editing this tree

**Their words:**

> ok now we have to record a demo video and aslo clean up the code. we do not need some of the code that was used for developemrnt find what can we clean out. once this is done than we do vidoe

**What I did:**

- I listed every tracked file by size and checked what refers to each, with `git grep`, plus a scan for exports that nothing imports.
- I made these cleanup changes in the working tree and did not commit them: removed the 7 saved eval runs in `evals/results/` (kept `.gitkeep`), removed the old alias `evals/run.mjs` and the README sentence about it, and removed the unused function `readOnlyNsit` in `match.mjs`. I checked that `cli.mjs` and `match.mjs` still load. I did not run the four gates.
- My edit removing the unused constant `EXIT_NOT_IMPLEMENTED` from `cli.mjs` is gone from the file; I did not undo it. I did not look into why.
- While I worked, other changes appeared that I did not make: a new waiting-proposal reminder limit in `events.mjs`, `proposals.mjs`, `history.mjs`, `types.mjs`, README, CONTRACT and a new eval case, and a `node evals/runner.mjs` process I did not start was running. Another session is writing to this tree.
- I did not commit or touch those changes. I committed only this entry.

**Files changed:**

- this worklog entry (committed)
- uncommitted in the working tree: `evals/results/*.json` (deleted), `evals/run.mjs` (deleted), `evals/README.md`, `solution/src/match.mjs`

**Where it stands:**

Not finished: waiting for them to say who is editing in this tree, so only one of us writes. The demo video has not started.
