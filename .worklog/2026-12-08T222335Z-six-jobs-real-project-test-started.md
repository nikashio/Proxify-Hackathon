# Six jobs test on a real project, started

- **Their words:**

  > Hey, okay, one last time, let's test this each six jobs on a real projects, two agent, well, no, one agent per job, and test on a real project on a clean setup, same way as judges would have tested it, and see if all six jobs pass. This is a press submit test, so basically want to see if the plugin works as described in a README.

  > wait is isntalled plugin on latest version ? [Thread: Claude Models From Claude Code Hooks] this seassion it is not . if it is not than not point to test old version ?

- **What I did:**
  - I cloned the pushed submission fresh from GitHub (`6e5db27`, same as `main` and `origin/main`) and the public `fastapi/full-stack-fastapi-template` repo as the real test project, then made six separate copies of the project, one per job.
  - I started six helper agents on Opus 5.5, one per README job. Each runs real `claude -p` sessions in its own copy with the `try-plugin` isolation (`--setting-sources project,local`, auto memory and claude.ai connectors off, `--plugin-dir` on the fresh clone, the other `nsit` removed from PATH). They are still running; I have no results from them yet.
  - On the fresh clone I ran `node evals/runner.mjs` (238/238, holdout 33/33, secret corpus and fuzz held) and `claude plugin validate` on the plugin and the marketplace (both passed, the plugin with warnings).
  - On the installed plugin: `claude plugin update` says it is read straight from `~/.t3/projects/nsit-live/solution`, and that folder is identical to GitHub main. The 4 December cache folder is a leftover that is not used. This session started at about 22:16Z, five minutes before the other thread fast-forwarded `nsit-live` (22:21Z), so this session runs the older copy. The tests do not use the installed copy at all.

- **Files changed:** this entry only. Test files live in the session scratchpad.

- **Where it stands:** not finished. Waiting for the six testers to report.
