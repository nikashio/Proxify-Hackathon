# Review found ten defects, four cases added, fixes handed over

- **Their words:** none since my last entry. The reviewer agent's report arrived and I acted on it.

- **What I did:**
  - The reviewer agent (Opus, read-only) told me it had found ten defects in the plugin, each reproduced by running the hooks or the CLI in temp folders, and that it had edited nothing in the repo.
  - I reproduced three of them myself before acting: a password in a URL with no user name and a lower-case bearer token both reached session scratch; the sentence "Never pass --token on the command line; gh reads GH_TOKEN from the environment." was refused as a secret; a 400 KB prompt took 5.6 s in the hook. I did not reproduce the other seven myself.
  - I wrote each finding into `docs/CONTRACT.md` as a promise and wrote four new cases (two train, two holdout) in the behavioural tier. On the current plugin all four fail and 14 fake secrets reach disk. The suite is now 88 cases; the current plugin passes 84.
  - I added rows FM-B08 and FM-B09 to `evals/FAILURE_MODES.md`, committed as `075d717`, and sent the implementer agent (Opus) the findings with the reviewer's diagnosis. Two findings (slow large input, lost memory under parallel writes) have no case; I told the implementer I will measure those myself.
  - Tier 1 took 3.1 to 3.4 s in three more runs with the load average around 9. Still over the 3 s budget.
  - So my earlier statement that the plugin kept no secret was only true for the shapes the suite knew about then.

- **Files changed:** `docs/CONTRACT.md`, `evals/FAILURE_MODES.md`, new `evals/cases/tier2/BEHAVIORAL_INTEGRATION/review-{secret-edges-and-plain-sentences,secret-edges-variants,guard-forms,guard-forms-variants}.json`, this entry.

- **Where it stands:** not finished. The implementer is fixing the ten findings. After it reports I run all 88 cases, time the large inputs and the parallel writes, and merge. `README.md` still says 84 cases and needs its numbers updated then.
