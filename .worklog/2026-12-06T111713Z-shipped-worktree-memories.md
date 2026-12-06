- **Their words:**
  - Yes, ship it

- **What I did:**
  - I fetched origin, confirmed origin/main (f693bbc) was an ancestor of this branch, and pushed it to origin/main as a fast-forward, f693bbc to 7384596.
  - I pulled the installed copy (`~/.t3/projects/nsit-live`), which had no local changes; it is now at 7384596.
  - I ran a smoke test on the installed copy in a throwaway repo with a worktree: the save printed the note naming `~/.config/git/ignore:2`, and `nsit list` in the main checkout still showed the memory after the worktree was removed. I deleted the throwaway repo.
  - I marked board task T-516 done, agent tested. No helper agents were used.

- **Files changed:** this entry only (the code was already committed).

- **Where it stands:** done. The fix is live in the installed plugin. The memory already stuck in the NextJs-FP T3 worktree has not been moved, and the local `main` branch in the main checkout was left alone.
