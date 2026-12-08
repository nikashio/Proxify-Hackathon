**Their words:**
(no new message; the Gemini 4 Neon pass on 7fc2c8e finished and I was called back)

**What I did:**
- I read the Neon pass on 7fc2c8e. Verdict: DO NOT SHIP, with two blockers. The first was a regression from my own change in 7fc2c8e: the key rule for numbers in `.env` was not anchored, so the MIN inside ADMIN or the AGE inside STORAGE made `ADMIN_PASSWORD=84729103` look like a setting and the number leaked. The corpus missed it because its one numeric-key entry used wording another rule catches. The second: a single-quoted password after a plural possessive (`Users' scripts ...`). It also confirmed that 15 spot-checked corpus forms behave the same end to end, and listed false refusals and residual risks.
- I judged the first blocker part of the job they approved (option 1: fix the regressions with the corpus), so I fixed both without asking, and did not start another Neon pass. I am saying so plainly in my reply.
- I added every reproduction from that review to evals/secret-corpus.mjs first: it failed 27 of the new checks at 7fc2c8e. Two other failures were mistakes in my corpus entries, which I corrected.
- I fixed solution/src/secrets.mjs: setting words must be whole words of the key and secret words may be glued (APIKEY, DBPASS); an apostrophe after a letter or digit opens nothing and a fragment closes only when it opened right before the command; the plain `.env` line reader filters a value whose quote never closes; a redis user followed by a variable or placeholder is not a secret; service account names with short labels are not tokens; more timestamp and memory settings stay ordinary; a line continuation keeps the repeat flag.
- Checks: corpus 282 of 282; suite 255/255 with the holdout lock verified; selftest passes; `./check` no FAIL; full fuzz 22,644 placements with none leaked; my four hook replays clean; Neon's two blocker reproductions run through the real CLI and hooks are refused with nothing kept.
- I updated docs/CONTRACT.md, README.md and evals/README.md, committed as ad29c4f (not pushed), and marked the board task blocked on their decision.

**Files changed:**
Committed in ad29c4f: solution/src/secrets.mjs, evals/secret-corpus.mjs, docs/CONTRACT.md, README.md, evals/README.md, plus the earlier worklog entry.

**Where it stands:**
Waiting for them: hand in ad29c4f, or run one more Neon pass first. Nothing is pushed and the installed copy is not updated.
