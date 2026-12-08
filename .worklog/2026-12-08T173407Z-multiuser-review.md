# Multi-user review of the plugin

- **Their words:**

  > can you review this plugin for multiuser if a claude code is used by differate user on same project if  we have any limitation on that setup

- **What I did:**
  - I read `solution/src/store.mjs` and the parts of `cli.mjs`, `events.mjs`, `check.mjs`, `history.mjs`, `learned.mjs`, `scratch.mjs` and `hooks/hook.mjs` that write files or count strikes, plus the README and `plugin.json`.
  - I built throwaway git repos in the session scratchpad (a bare origin and two or three clones) and ran the real `nsit` CLI and hook against them to confirm each finding. No helper agent was used.
  - Confirmed by running it: with an unwritable `.claude/memory.local/` every guard lets the command through, block mode included (the hook crashes on the strike write before it denies); the same rule saved by two people on two branches gives an add/add merge conflict; contradicting rules from two branches merge clean and are both shown at session start with no warning; `nsit prune --apply` retired a rule that only the other clone's history had recalled; strikes are counted per checkout, so one person's two strikes blocked another session's first hit; a met end condition dirties the committed memory file in every clone that opens a session (it merged clean).
  - Found by reading only, not run: `who` is free text and any prompt can lift any guard; a teammate without the plugin gets no recall and no guards; `plugin.json` describes shared strikes as for a team while the README says one person on several machines.
  - I also saw that on this machine a global git ignore lists `.claude/memory/`, which the first run of my test hit.
  - I changed nothing in the plugin. I reported the findings and recommended fixing the guard fail-open first.

- **Files changed:** none (only this entry; test repos are in the session scratchpad).

- **Where it stands:** done as a review. Waiting for them to say whether to fix the findings.
