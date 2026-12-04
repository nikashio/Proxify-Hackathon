# Expiry works live; the held-back cases caught a regression

## Their words

None since the last entry. This reply was triggered by a helper agent finishing.

## What I did

- The helper agent (Opus) made the command reject unknown options and refuse to save a folder-only rule as global. I ran the eval and pushed. My mistake: I chained the commit after the eval without stopping on a failure, so I pushed while one held-back case was failing (26/27). The plugin still works; one kind of memory is wrongly refused until the fix lands.
- The failing held-back case showed the new check was too strict: it refused any memory that merely mentions a file. That came from my instruction to the helper, not from its work. I sent it back with a narrower rule: refuse only when the text itself restricts the rule to a place.
- I ran three real sessions for expiry. I said a file must not change until a release tag exists. Claude saved it with that end condition and a block. A later session refused to edit the file and offered the code for later. After I created the tag, a new session made the edit, and the stored rule showed as retired with the reason.

## Files changed

- `solution/`, `evals/cases/job3/`, `docs/CONTRACT.md`: committed and pushed (with the regression described above)
- `.worklog/` (this entry and the previous one)
- The helper is editing `solution/` and adding cases; not finished, not committed.

## Where it stands

Not finished. Jobs 1, 2, 3, 4 and 6 tried in real sessions. Job 5 not yet. Eval at 26/27 until the narrowing fix is checked.
