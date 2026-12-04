- **Their words:**

  > ok let review the plugin repo

  > ok the goal is to find edgcase that will brake the plugin and couse bad user experiance

- **What I did:**
  - I ran `./check` (no FAIL, one WARN for this session's uncommitted log entry), `node evals/runner.mjs` (123/123) and `node evals/selftest.mjs` (passed).
  - I started one helper agent to get a second review from Codex. It reported that Codex refused its configured model, so it reviewed nothing and changed nothing.
  - I wrote probe scripts outside the repo that drive the real hooks and `nsit` in throwaway projects with everyday input. What they showed:
    - 17 of 30 ordinary prompts hold the turn at Stop because they contain words like "always" or "never" ("fix the bug where the cart always shows zero", "I always wondered how this works, explain it").
    - 8 of 11 ordinary fail-then-different-command pairs are taken for a lesson and also hold the turn (`grep` with no match then another `grep`, `ls dist` then `ls src`, `git push` then `git status`).
    - The secret guard refuses harmless lines in `CLAUDE.md`: the Docker default Postgres password setting, a localhost database URL with the default user and password, the AWS documentation example key, a Stripe publishable test key, a shared demo login. Ordinary `.env` values (an app name, a region, a public API URL) make any sentence with those words a refused secret.
    - Two harmless commands (`npm --version`, `npm view react version`) turned a watch guard into a permanent block and left the committed memory file modified; a new session is then blocked on its first hit with no warning.
    - With four tool calls in parallel, memories already shown were shown again (12 repeats in 10 trials), because the calls overwrite each other's session state.
  - What held: corrupt, empty, binary and merge-conflicted memory files, bad hook input, a folder without git, six parallel `nsit remember` calls, a rule going stale on one branch and coming back on another, and hook time in a repo of 3,600 folders (about 50 to 145 ms).
  - The plugin, which is installed on this machine, refused my first attempt to write this entry through a shell command: the text mentioned `nsit` and quoted the Docker default password setting, so it was read as an nsit command holding a secret. I wrote the entry with the file tool instead and reworded that line.
  - I changed no plugin code. I noted the review on the task board.

- **Files changed:** none besides this entry.

- **Where it stands:** waiting for them: the findings are reported and nothing is fixed yet. The Codex second opinion did not happen.
