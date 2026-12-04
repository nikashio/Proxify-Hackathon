- **Their words:** ok marge it than

- **What I did:** I merged main into the flywheel branch first. It had one conflict in `solution/src/events.mjs`, where main's second review and my nsit fix touched the same lines. I kept both: main's new code (case-insensitive kept-file match, inline code file writes) and my check that nsit really runs as a program. The full suite passes 125 of 125 (main's new cases plus my two), the harness selftest passes and `./check` says all good. The real false-block command from this session still gets no secret hit after the merge. Then I fast-forwarded main in the main checkout to the merged branch, so main now has the collector and both fixes. I did not push, and I did not refresh the installed plugin.

- **Files changed:** `solution/src/events.mjs` (merge resolution), plus this entry.

- **Where it stands:** merged to local main, not pushed. The installed plugin still runs old code until it is refreshed. One untracked older worklog entry sits in the main checkout from another session; I left it alone.
