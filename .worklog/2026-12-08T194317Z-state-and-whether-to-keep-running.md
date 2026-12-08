# State of the judge loop, and whether to keep it running

- **Their words:**

  > can you give me state what we found what we fixed is it worht keep this runing ?

- **What I did:**
  - This was a side chat next to the running judge loop. I did not touch the loop's work or the code.
  - I read the current state: the clock, the commits, the working tree, the score files of rounds 1 and 2, the round 2 findings, and the last messages of the main chat.
  - I worked out the average score per job for both rounds from the testers' score files. Round 2 is higher than round 1 on 4 of 6 jobs (scope, lessons, cleanup, enforce) and about the same on 2 (keep decisions, expire rules). No job reached 8 on every project.
  - I counted the round 2 findings: 3 claimed as P0 and 20 claimed as P1 by the 7 helpers. The main chat had confirmed 2 of them and was fixing those; the rest were still being checked.
  - I replayed one round 2 claim myself (a guard blocks a harmless variable assignment that only mentions the banned command) on the round 1 copy and the round 2 copy of the plugin. Both behave the same, so tonight's fix commit did not cause it.
  - I told them my view: let the loop finish the fixes it is in the middle of and commit them, then stop it instead of running more tester rounds, because the goal of two clean rounds will not be reached tonight. I also told them that nothing from tonight is on GitHub yet.
  - I showed the score comparison as a small chart in the chat.

- **Files changed:** none besides this entry.

- **Where it stands:** done. Whether to stop the loop is their decision.
