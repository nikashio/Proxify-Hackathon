# How Job 5 detects opposites

- **Their words:**

  > How does the job five work? How do we detect direct opposites?

  (They also switched the session model to `claude-fable-5-2` with `/model`.)

- **What I did:** I read the save-time checks in `solution/src/cli.mjs:473-506` and the helpers in `solution/src/lint.mjs` (`polarity`, `polarConflict`, `sameWords`, `replacementConflict`) on the fresh clone, and explained the four word-matching checks a new rule passes through and why snake_case vs camelCase gets past all of them. I changed no code.

- **Files changed:** this entry only.

- **Where it stands:** done. The 4 fixes are still waiting for their go.
