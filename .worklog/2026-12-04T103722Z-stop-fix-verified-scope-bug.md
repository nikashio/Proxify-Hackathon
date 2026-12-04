# Stop-check fix verified live, a scoping bug found

## Their words

None since the last entry. This reply was triggered by a helper agent finishing.

## What I did

- The helper agent (Opus) fixed the end-of-turn check and added four cases. I ran the whole eval (24/24), the self-test and the secrets check myself, then re-ran the question that had broken in a real session: Claude now gives the answer, with the reason and who agreed it.
- I committed and pushed that fix.
- I ran three real sessions for scoping. The behaviour was right: a checkout-only rule was used when writing checkout code and not mentioned for blog code. But the stored record was wrong: Claude passed a `--scope` option that does not exist, the command accepted it silently, and the rule was saved as applying everywhere while Claude told me it was scoped.
- I sent that back to the same helper: unknown options must be an error, the natural spellings should work, and a rule whose text names one folder must not be saved as global without saying so. It was still working when I replied.

## Files changed

- `solution/`, `evals/cases/job1/`, `docs/CONTRACT.md`: Stop-check fix, committed and pushed
- `.worklog/` (this entry and the previous one)
- The helper is editing `solution/` and adding cases; not finished, not committed.

## Where it stands

Not finished. Jobs 1, 3, 4 and 6 tried in real sessions; jobs 2 and 5 not yet. The scoping fix is in progress.
