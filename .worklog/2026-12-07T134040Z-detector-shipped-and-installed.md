- **Their words:**
  - yes

- **What I did:**
  - I fetched origin/main: it had 16 new commits from other sessions (proposal queue, restated rules, harness envelope unwrapping, lint fixes). I merged it into this branch. Conflicts: in `solution/src/text.mjs` I kept both sides (main's envelope unwrapping and new tool-sent shapes, this branch's detector and exported `MACHINE_SENT`, both of them in one `MACHINE_SENT`); in `docs/CONTRACT.md` I kept this branch's two rows and inserted main's four additions (proposals line, PR watcher, system reminders, restated rules); in `evals/FAILURE_MODES.md` main's FM-J1-03 and FM-J1-06 with this branch's FM-J1-04 and FM-J1-05; in `README.md` main's line, then updated the case counts to 175 and added a short paragraph on the detector result.
  - The holdout lock stopped the run because main added two new holdout cases (proposals work by another session); I relocked, which listed exactly those two files.
  - On the merged tree: selftest passed, suite 175/175 (holdout 46/46), detector table 201/204 with council 75/75, `./check` All good. A quick probe of the detector on six prompts gave the expected results.
  - origin/main moved once more (one worklog commit from another session); I merged it and pushed this branch to origin/main (e4b6249 to 29c5bfe).
  - I pulled the installed copy at `~/.t3/projects/nsit-live` to 29c5bfe and ran two prompts through its `hooks/hook.mjs` in a throwaway project: "from now on use pnpm in this repo" got the nudge, "It was always broken on mobile, can you fix it" got nothing.
  - I found that "agreed on labels" (like Nika's "agreed on lableas" today) is still strong, from the subjectless "agreed to/that/on" pattern at `solution/src/text.mjs:212`. Not fixed.
  - I noted the ship on board task T-509.

- **Files changed:** solution/src/text.mjs, docs/CONTRACT.md, evals/FAILURE_MODES.md, README.md, evals/cases/holdout.lock (merge resolution and relock), plus everything merged from origin/main.

- **Where it stands:** done and shipped. Sessions already open keep the old hooks until they restart or run `/reload-plugins`. Known leftover: subjectless "agreed on X" still gives a strong nudge.
