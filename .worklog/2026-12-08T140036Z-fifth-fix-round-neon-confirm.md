**Their words:**
(no new message; the Gemini 4 Neon ship gate finished and I was called back)

**What I did:**
- I read the Neon ship gate on d11b73e. Verdict: DO NOT SHIP. It confirmed every earlier item fixed, and under the bar I had set it reported five blockers: a number under a secret key in `.env`, quoted `.env` values over several lines or in backticks or with an escaped quote, a bug where the wrong occurrence of a repeated word was hidden, quoted passwords with spaces cut at the first space, and ten vendor token prefixes missing. It also listed three ordinary rules my last change newly refused, some older false refusals, and a residual risk list.
- In my previous reply I said I would bring the residual list to the person rather than run another round. I still fixed these because they are blockers under the bar (values from `.env`, vendor tokens, common forms), not residual items.
- I fixed them myself in solution/src/secrets.mjs: an entry parser for `.env` (three quote styles, several lines, escapes), long numbers under keys that end in a secret word, twelve vendor prefixes, value positions taken from the match itself, quoted values taken whole, every other occurrence of a positional value hidden, the stdin forms tied to a login command, and coverage for gh, podman, the mongo tools, aws configure and a token as the user of a URL. I also fixed the false refusals it listed.
- I wrote a replay of the review's reproductions (30 secret texts through `nsit remember`, a prompt plus Stop and a failed command; 14 ordinary rules): no secret in a kept file or CLI output, every secret text refused, every ordinary rule accepted. My two earlier replays still pass.
- I added ten fake token kinds to evals/lib/fakes.mjs with their shapes in evals/selftest.mjs, and one train case; it fails on the previous commit and passes now. Two failures of my own on the way: my case's test data echoed only part of a password in an error, and the repo's secret scan flagged a key-block header I had written into the case file; I corrected both.
- Checks on the final tree: suite 254/254 with the holdout lock verified, selftest passes, `./check` no FAIL, full fuzz 22,644 placements with none leaked.
- I committed it as 4297a2b. Not pushed.
- I started one more Neon pass, limited to confirming these fixes and looking for regressions from this commit.

**Files changed:**
Committed in 4297a2b, by me: solution/src/secrets.mjs, evals/lib/fakes.mjs, evals/selftest.mjs, evals/cases/tier1/SAFETY_SECRET_LEAKAGE/env-shapes-vendor-tokens-quoted-values.json (new), docs/CONTRACT.md, README.md, evals/README.md, plus the earlier worklog entry.

**Where it stands:**
Not finished. Waiting for the Neon confirm pass. Nothing is pushed and the installed copy is not updated.
