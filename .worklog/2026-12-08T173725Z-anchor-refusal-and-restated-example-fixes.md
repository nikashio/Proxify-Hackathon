# Anchor refusal, restated rule with an example, manifest warnings

- **Their words:**

  > ok make this fixes if you agree do the work yourself use fable model and test

- **What I did:**
  - I agreed with the fixes that are code or repo work and did them myself, with no helper agents.
  - I made `nsit remember` refuse an `--anchors` value that is already broken when the memory is saved (a bare symbol with no file, a missing file, a symbol the file does not hold, a `dep:` that does not hold). The message names the three accepted forms. From a subfolder, an anchor path is now stored project-relative, like `--paths`. The usage line says `path,path#symbol,dep:pkg@major` instead of `a,b`.
  - I made the restated-rule check leave out an example in brackets in the saved rule ("(e.g. `uv pip install -r requirements.txt`)"), so saying the rule again without the example counts as a restatement.
  - I added `author` to `plugin.json` and a `description` to `marketplace.json`. `claude plugin validate .` now passes with no warnings.
  - I replaced a personal worktree path in `docs/RESEARCH-similar-tools.md` with `solution/`.
  - I added two train cases, one per fix, and updated the case counts in the two READMEs, the contract and the failure-mode catalog.
  - I ran `node evals/runner.mjs`: 257 of 257 passed, holdout 59 of 59, no secret leak. `node evals/selftest.mjs` passed.
  - I ran four real `claude -p` sessions against a fresh repo with `--plugin-dir solution`. The bare anchor was refused and Claude saved it again as `services/payments/billing.py#validate_cart`. The restated uv rule, with the exact wording that failed before, got the "you restated" notice, no save nudge, no held turn and no second memory.
  - I found that my shell's PATH holds another checkout's `nsit` (an older commit), and that a `claude -p` session started from it runs that copy instead of the one in `solution/`. The first live run used the old copy and saved the bare anchor. I removed that PATH entry for the later runs. The earlier "clean" test runs in this thread were started the same way, so their `nsit` calls may have used the old copy too.
  - I did not change the earlier worklog entry that `./check` warns about (a personal path): entries are never edited.
  - I did not add the piped-failure fix (`cmd | tail` hides the exit code): there is no reliable signal to read, only the output text.
  - I did not make a plugin icon or record the demo video.
  - I committed the work and the uncommitted worklog entries, and pushed to `main`.

- **Files changed:**
  - `solution/src/cli.mjs`
  - `solution/src/text.mjs`
  - `solution/.claude-plugin/plugin.json`
  - `.claude-plugin/marketplace.json`
  - `README.md`
  - `docs/CONTRACT.md`
  - `docs/RESEARCH-similar-tools.md`
  - `evals/README.md`
  - `evals/FAILURE_MODES.md`
  - `evals/cases/tier1/JOB_2_RULE_EXPIRATION/anchor-broken-at-save-refused.json`
  - `evals/cases/tier2/JOB_1_DECISION_PRESERVATION/restated-rule-with-example-in-brackets.json`

- **Where it stands:** done for the code fixes. Waiting for them on the demo video, the plugin icon, and the personal path in an earlier worklog entry.
