- **Their words:** Yes, push and refresh

- **What I did:** I fetched and found one remote commit main lacked, the third review fixes. I merged it into the flywheel branch: one conflict in the import line of `solution/src/events.mjs`, resolved by keeping both sides, and I removed the old nsit regex that the merge brought back unused. The suite passes 129 of 129, the selftest passes, `./check` says all good. I fast-forwarded main and pushed it to origin (71a3555..9adee4e). Then I pulled the plugin's source folder `~/.t3/projects/nsit-live` to 9adee4e and ran the marketplace and plugin update commands. The CLI says the plugin is read straight from that folder, and `which nsit` in this session points into it, so the old cache copy is not what runs. I fed the real command that was falsely blocked into the installed hook and it was allowed.

- **Files changed:** `solution/src/events.mjs` (merge resolution), plus this entry.

- **Where it stands:** done. Main is pushed and the installed plugin folder has the new code. Sessions that were already open keep the old hooks until they are restarted or run /reload-plugins. This entry is committed on the branch but not pushed.
