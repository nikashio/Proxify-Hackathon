- **Their words:**
  > Yes, ship it

- **What I did:**
  origin/main had moved ahead 2 commits (opt-in shared guard strikes). I merged it into the branch with no conflicts, then reran everything: evals 163/163, self-test passes, `./check` has no FAIL.
  I pushed the branch to origin main (c2ed349) and fast-forwarded `~/.t3/projects/nsit-live` to it. The live `text.mjs` and `events.mjs` now match the repo. In the live copy, the fork notice + `pwd` prompt scores `null` and the two Mac mini rules count as near-duplicates.
  I ran `nsit lint` in NextJs-FP. It now reports the existing Mac mini duplicate pair. It also printed 1,968 more lines, all from agent worktrees under `.claude/worktrees/`: the file walker skips `node_modules` and `.git` but still goes into nested checkouts. That bug is older than this change. I didn't fix it.
  This entry is not committed yet. Neither is the side chat's `.worklog/2026-12-07T103025Z-side-chat-pwd.md`, which I didn't write.

- **Files changed:** none besides this entry (the shipped commits are listed in the previous entry, plus the merge commit c2ed349).

- **Where it stands:** shipped and live. Waiting on them about two things: fixing lint going into nested worktrees, and retiring one of the two duplicate Mac mini memories in NextJs-FP.
