- **Their words:** Merge and push

- **What I did:**
  - I fetched origin, then fast-forwarded `main` in the main checkout to the audit branch (21 commits, from `cf503ee` to `acc7149`). No merge commit was needed.
  - I pushed `main` to origin with a plain push. Origin now sits at `acc7149`.
  - I ran `./check` in the main checkout: no FAIL, 1 WARN. The WARN is an untracked worklog file there that another session left; I did not touch it.
  - I then added this entry, fast-forwarded `main` to it and pushed once more so the log on origin is complete.

- **Files changed:** none besides this entry.

- **Where it stands:** done. The audit fixes are on `main` and on origin.
