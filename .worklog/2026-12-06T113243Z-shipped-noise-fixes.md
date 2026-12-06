- **Their words:**
  - Yes, ship it

- **What I did:**
  - I fetched origin, confirmed origin/main (5653bd0) was an ancestor of this branch, and pushed it to origin/main as a fast-forward, 5653bd0 to 7d02005.
  - I pulled the installed copy (`~/.t3/projects/nsit-live`), which had no local changes; it is now at 7d02005.
  - I drove the installed hooks directly in a throwaway repo. My first try was wrong: zsh's `echo` turned the `\n` in my JSON into real newlines, so several hooks got invalid input and printed nothing, which looked like passes. I found it when the lesson check that should have appeared did not, and reran with `printf`.
  - The rerun gave the expected result on all 11 steps: a `<task-notification>` prompt and a "Delegated task node:" report got no nudge while the same words typed got one; a grep that exited 1 then another grep gave no lesson check; `npm test` failing then `yarn test` working gave a lesson check, Stop did not hold, and the history logged the miss; a typed rule got a nudge and Stop held with the notice "rule check".
  - I noted the ship on board task T-509. No helper agents were used.

- **Files changed:** this entry only (the code was already committed).

- **Where it stands:** done. The noise fixes are live in the installed plugin. The next flywheel report will show whether holds and lesson checks now lead to saves.
