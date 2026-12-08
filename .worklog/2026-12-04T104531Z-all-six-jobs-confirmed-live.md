# Job 5 fix verified live; all six jobs now confirmed in real sessions

## Their words

None since the last entry. This reply was triggered by a helper agent finishing.

## What I did

- The helper agent (Opus) made the command list the instruction-file lines that contradict a new memory, made the end-of-turn check insist they are replaced, and added three cases.
- I ran the whole eval and committed only after a full pass (31/31), then pushed.
- I re-ran the "we switched to yarn" session on a fresh copy of the invented project. This time Claude replaced both npm lines in CLAUDE.md in place and did not ask.
- Left over: the plugin's own check now reports that one instruction (the test command) exists both in CLAUDE.md and as a memory. That is a duplicate, which the job says to avoid. Not fixed yet.

## Files changed

- `solution/`, `evals/cases/job5/`, `docs/CONTRACT.md`: committed and pushed
- `.worklog/` (this entry and the previous one, not yet committed)

## Where it stands

Not finished. All six jobs behave as intended in real sessions on Sonnet, one run each, so not yet a measured pass rate. Open: the duplicate noted above, the README (still the challenge brief), the demo video, and repeated live runs to measure reliability. Waiting for them to pick the next step.
