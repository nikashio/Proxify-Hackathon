# Late round 2 reports arrived again; dependency version anchor added while round 3 runs

**Their words:**

(No message from the person. Six round 2 tester reports were delivered to me again in one batch: judge4, blind3, blind4, opus-me2, and notices for grok2 and neon2. They are helper reports, not the person's words.)

**What I did:**

- I checked the batch against what I had already handled. Every P0 and P1 claim in it was already re-run and either fixed in `de0eaca` or listed. Nothing new came out of it.
- While the seven round 3 testers ran, I closed the last known gap that held job 2 (expire rules) under 8 in round 2: a rule that pins a dependency version ("we pin Astro at exactly 5.18.2") was saved with no anchor, so it never went stale. I wrote the failing case first, then made `nsit remember` add a `dep:` anchor when the rule names a package with a version that the manifest declares now.
- I ran the four gates (279 of 279 cases, selftest, validate and check green) and committed locally as `f30e186`. I did not push and did not reinstall the plugin.
- I wrote a small scratch script that prints the score table per round, for the final report. Rounds 1 and 2: jobs 4 and 5 never reached 8 on any project.
- Round 3 tests the frozen copy of `de0eaca`, so `f30e186` is not in that round. The confirming round will test it.

**Files changed:**

- `solution/src/cli.mjs`
- `evals/cases/tier1/JOB_2_RULE_EXPIRATION/rule-naming-a-dependency-version-is-anchored.json` (new)
- `README.md`, `docs/CONTRACT.md`
- this entry

**Where it stands:**

Not finished. Waiting for the round 3 reports, due by 21:20 UTC. Last commit with green gates: `f30e186`.
