# Secrets scout reported, four secret cases added

- **Their words:** none since my last entry. A helper agent's report arrived and I acted on it.

- **What I did:**
  - A helper agent (the secrets scout, Sonnet) told me it had finished and written its report outside the repo, with every value masked. I read the report.
  - Its main finding: the secrets that really occur have no vendor prefix. The scout counted an inline database password before `psql` in 112 sessions and a password inside a connection URL in 45 sessions, plus `mysql -p`, `sshpass -p`, `curl -u`, Basic auth headers, custom key headers and passwords typed in a sentence. It also counted that 7 of 9 distinct `sk-` matches were ordinary kebab-case names. I did not re-count these.
  - I amended section 5 of `docs/CONTRACT.md` to name those shapes and the look-alikes that must be kept.
  - I wrote four new cases (two train, two holdout) and ran them against the unchanged plugin. All four fail there; the plugin writes the `mysql -p`, `sshpass -p`, `curl -u`, custom header and typed-sentence passwords to disk.
  - I added four fake-secret makers and non-secret look-alike placeholders to the runner so no case file holds a string the hand-in check flags, updated the runner's selftest and README, and added rows FM-S08 to FM-S11 to `evals/FAILURE_MODES.md`.
  - I re-saved the baseline: 48/84 (57.1%), tier 1 29/53 in 2.67 s, tier 2 19/31, 14,409 tokens, 7 fake secrets reaching disk. `./check` "no secrets" passes; its one FAIL is still the README.
  - I committed this as `f376535` and sent the implementer agent (Opus) a message to merge it and continue on 62 train cases. Its branch showed one commit of its own at that point; I have not checked that work yet.

- **Files changed:** `docs/CONTRACT.md`, `evals/README.md`, `evals/FAILURE_MODES.md`, `evals/lib/fakes.mjs`, `evals/selftest.mjs`, `evals/results/baseline.json`, new `evals/cases/tier1/SAFETY_SECRET_LEAKAGE/{db-password-inline-and-url,cli-flags-and-auth-headers,prose-password-and-colon-pairs,vendor-prefixes-and-slugs}.json`, this entry.

- **Where it stands:** not finished. The implementer agent is still working on `solution/`. After it reports I run the holdout cases, then the token stage, the README and the final `./check` and `./try-plugin` runs.
