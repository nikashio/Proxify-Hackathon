- **Their words:**
  - Plugin repo review - can you read this seassion ? it sasy there is not usage logs >?
  - Try again

- **What I did:** I read the end of the "Plugin repo review" session. It said there is no usage log because it only looked in the plugin's own data folder, which holds per-session scratch files. It did not know about the flywheel collector, which is on this unmerged branch and writes outside the repo. I ran the collector on real use since the install and reported the numbers: 8 scored sessions, 19 turns, 6 nudges, 3 saves, 3 blocks, 4 failed commands, 12 candidates still to judge. One of the blocks is the same false secret block I fixed on this branch, seen again in another session because the fix is not installed.

- **Files changed:** none besides this entry.

- **Where it stands:** done for the question. This branch is still not merged to main and the installed plugin still runs old code. One collector flaw noted, not fixed: a tool call the user rejected is listed as a refused save.
