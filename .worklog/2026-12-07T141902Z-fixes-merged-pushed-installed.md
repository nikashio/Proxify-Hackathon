**Their words:**
ok marge push and update plugin

**What I did:**
- They chose to merge without the extra review pass I had offered, so no independent review of the agents' code was run.
- origin/main had one new commit from another session (lessons recalled at UserPromptSubmit). I merged it into the fix branch. One conflict in docs/CONTRACT.md, on a single long line both sides had edited; I kept both sentences.
- I re-ran the full suite on the result: 202 of 202, selftest passed. I updated the README case counts to 202.
- I fast-forwarded main to the branch and pushed to origin/main (fe1652b).
- I pulled the installed copy (~/.t3/projects/nsit-live, which `claude plugin list` reads from) to fe1652b.
- I ran three checks against the installed copy itself: a heredoc commit message mentioning force push is allowed, a real force push is denied, and `nsit prune --apply` keeps the guard.
- No helper agents this turn.

**Files changed:**
docs/CONTRACT.md (merge), README.md (case counts), this entry; main and origin/main now hold the 13 fixes; the installed copy was pulled.

**Where it stands:**
Done. Steps 1 to 3 are on main and installed. Step 4 (hooks propose, Claude decides) is not started and waits for their decision. Not done: a type check and a line-by-line review of the agents' code.
