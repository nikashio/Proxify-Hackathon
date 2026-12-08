# Round 3: first two reports re-run and fixed

**Their words:**

(No message from the person. One round 3 tester report, from opus-me3, was delivered to me. It is a helper report, not their words.)

**What I did:**

- The helper opus-me3 (Opus 5.5) reported one P0 claim: Sonnet wrote a content rule's guard with the code in the path field, so the guard was saved, shown as a guard, and never fired. I re-ran its exact command on a clone with direct hook calls: no warning on the round 3 build. I wrote the failing case, then made `nsit remember` save such a pattern as the guard's content with the path from the rule's scope. Re-run after the fix: warn on the first edit, block on the second.
- I read the files the helper blind6 (Opus 5.5) had already written, before its report reached me. It had the same guard finding plus two more P1 claims. Both were real and I fixed them, each with a failing case first: a guard on `rake test` did not hold for `rake -f Rakefile test`, and "actually puts is fine in lib now" did not count as a change of plan, after which the session end review saved an opposite rule next to the old guarded one.
- For that last one the review now saves no rule that only reverses a rule it flagged, and the next session start names the flagged rule so the user can confirm. The review still never retires anything.
- I also fixed two P2 findings that held jobs 3 and 4 under 8 for these testers: a normal rerun after a code fix was asked for a lesson when the line gained or lost a listing, a mkdir or an inline sed, and a prompt keyword did not match its plural or -ing form.
- One of my fixes broke an existing case (a dropped `timeout` wrapper must still be a lesson). The gates caught it and I corrected the fix.
- Gates on the result: 281 of 281 cases, selftest, validate and check green. I committed locally as `ca155b5`. I did not push and did not reinstall the plugin.

**Files changed:**

- `solution/src/cli.mjs`, `rules-guard.mjs`, `match.mjs`, `text.mjs`, `events.mjs`, `second-look.mjs`
- `evals/selftest.mjs`, 2 new and 3 changed files under `evals/cases/`
- `README.md`, `docs/CONTRACT.md`
- this entry

**Where it stands:**

Not finished. Five round 3 testers have not reported yet (due 21:20 UTC). Round 3 so far, on four projects: job 1 is at 8 everywhere, jobs 4, 5 and 6 are not. Last commit with green gates: `ca155b5`.
