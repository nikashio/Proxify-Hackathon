# Runner verified and committed; case spec written; case writing started

## Their words

None since the last entry. This reply was triggered by a helper agent finishing.

## What I did

- The helper agent (Opus) reported the two-tier runner done: new engine, runner, fake-secret library, the 31 cases moved, self-test rewritten to 54 checks, README rewritten. It also reported a finding about the plugin: the hook registration does not list two file-editing tools, so a guard on a file can be bypassed through them. It did not fix that, as told.
- I ran the runner, the self-test and `./check` myself and compared them with its report: 31/31, tier 1 in 1.2 seconds, self-test green, no secrets, nothing changed under `solution/`. The only failing check is the README, which is still the challenge brief.
- I committed the runner on this session's branch. I did not push.
- I wrote the spec for the new cases in the temporary folder outside this repo: 23 new promises for the plugin's contract and one line per new case (48 of them), each with the result I expect against today's plugin. The promises come from the two scout reports that are in, the earlier mining, and this repo's own work log. Examples: a tool call that would write a secret into a kept file is denied; a rule ends the moment its condition is met, not at the next session; a rerun of the same command that now passes is not a "lesson"; a commit message that only mentions a forbidden command is not blocked.
- I started a helper agent (Opus) to write the contract update, the 48 case files and a catalog of the mined failure modes, to run each failing case alone and check it fails for the intended reason, and to save the baseline run. Told not to touch `solution/`. Still running when I replied.
- The secrets scout and the Mac mini scout (both Sonnet) were still running. Their findings may add or adjust cases.
- Correction to my previous reply: I said I would leave the co-author line off commits. Every earlier commit in this repo carries it and no written rule here says otherwise, so I kept it.

## Files changed

- `evals/` (runner, engine, fake secrets, self-test, README, cases moved): committed on this branch
- `.worklog/` (this entry and the three before it, committed with the runner except this one)
- The Opus helper is writing `docs/CONTRACT.md` and `evals/`; not finished, not reviewed, not committed.

## Where it stands

Not finished. Phase 2: runner done, cases being written. Phase 3 (baseline) comes with the case writer's report. Two scouts still running.
