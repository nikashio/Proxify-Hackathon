# Clean judge test rerun with the fixed PATH

- **Their words:**

  > pull nsit-live and rerun the clean test with fixed path

- **What I did:**
  - I fast-forwarded the other checkout the installed plugin reads from to `5990379`, the same commit as this repo, and checked it holds the new anchor refusal.
  - I built a fresh test repo (Python, SQL, HTML, a pnpm lockfile, a `.env` with fake secrets, a `redesign` branch) and ran 18 real `claude -p` sessions against it with `--plugin-dir solution`, with no helper agents.
  - I removed the other checkout's `nsit` from PATH for these sessions and turned off my machine's global git ignore of `.claude/memory/` for the test repo. The first session printed `which nsit`: it was `solution/bin/nsit`.
  - All eight areas passed: first run and status, a decision kept and passed to a subagent, scoped recall with nothing brought up in the sibling folder, the merged-branch and renamed-function rules, the test-command lesson used in the next session, the pip line in CLAUDE.md replaced in place, the migrations guard (warned once, then blocked), and both secret writes blocked. No fake secret was found in the project or the plugin data folders.
  - The restated uv rule, saved this time with an example in brackets, got the "you restated" notice with no save nudge and no held turn.
  - One weak spot: in the rules session Claude saved "leave checkout.html alone until the redesign branch is merged" with no `--until`, and the validate_cart rule with no `--anchors`. After the merge and the rename the plugin still brought both up as active. Claude then noticed, retired one and superseded the other, so the end state was right, but the plugin's own retire and stale checks never ran.
  - As before, Claude piped the failing test command through `tail`, so the failure hook did not fire. Claude saved the lesson itself.
  - I changed no code in this turn.

- **Files changed:** none in this repo besides this entry. The other checkout was fast-forwarded.

- **Where it stands:** done. This entry is not committed.
