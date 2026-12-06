**Their words:**

Yes, ship it

**What I did:**

- I pushed the branch to origin/main as a fast-forward, from f54d0f7 to da27b03.
- I pulled the installed copy (`~/.t3/projects/nsit-live`), so it is now at da27b03.
- I ran a smoke test on the installed copy: a relay prompt gets no signal, a "Whenever you ..." rule gets a strong signal, and `diff` exiting 1 is skipped.
- I noted the ship on board task T-509 and marked it agent tested.
- I left the local `main` branch in the main checkout alone. It is still at f54d0f7, behind origin.

**Files changed:** this worklog entry only (the code was already committed).

**Where it stands:** done. The fixes are live in the installed plugin. T-509 stays open for the feedback loop work.
