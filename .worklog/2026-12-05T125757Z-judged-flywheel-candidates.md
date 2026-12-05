- **Their words:**
  - Yes, judge them

- **What I did:** I read the transcript around each of the 18 pending flywheel candidates and checked the ones that matter against the current plugin code (the detector, the secret check and the lesson pairing), so a verdict says whether the bug is still live. I recorded all 18 with `collect.mjs label`, plus one new candidate that came in while I worked (a plain question, fine). 11 are bugs and 8 are fine. The 11 bugs come from 5 causes. 2 causes are already fixed in the current code and installed copy (a false secret block on a worklog heredoc, and a lesson check pairing unrelated commands). 3 are still live: prompts sent by a machine (T3 Code dispatch, scheduled tasks) get a strong nudge and a Stop hold (7 candidates); a comparison that exits 1 only because `diff` found differences is paired as a lesson (1); "Whenever you design anything visual, get the design from Juice first" is not detected (1). I added a note on board task T-509. No helper agents were used.

- **Files changed:** none in the repo besides this entry. Labels went to `~/.nsit-flywheel/labels.jsonl` outside the repo.

- **Where it stands:** judging done. The 3 live bugs need eval cases and fixes; not started.
