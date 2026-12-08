- **Their words:**
  - ok can you test the plugin a on a clean claude setup the way it will be tested by judges and if we have any change to win hackathon
  - make sure to test latest version ok

- **What I did:**
  I verified `main` and `origin/main` are both on commit `a16a7ab` and ran the offline eval suite (`node evals/runner.mjs`, 202/202 passing, 59/59 holdout). I then created a throwaway polyglot Python/SQL/HTML git repository in `/tmp` (with `.env` fake secrets, `CLAUDE.md`, `services/payments/`, `services/catalog/`, `templates/checkout.html`, `migrations/`, `scripts/run-tests.sh`, and an unmerged `redesign` branch) and ran 13 real `claude -p` sessions (scenarios S0 through S7A) directly against `solution/` using `try-plugin` isolation (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`, `--setting-sources project,local`, `--plugin-dir solution`). I inspected every hook event, written memory file, `history.jsonl`, `strikes.jsonl`, `CLAUDE.md`, `git status`, extension commands (`proposals`, `prune`, `verify`, `check`, `lint`, `history`), and ran a full secret scan across the test project and plugin data directories before deleting the `/tmp` test repository. I also audited `claude plugin validate`, local plugin cache parity, and `README.md` vs submission requirements, and ran `./check`. No helper agents were used and no plugin or existing repo files were modified.

- **Files changed:**
  - `.worklog/2026-12-08T171816Z-clean-claude-judge-test.md` (added; temporary `/tmp` test repo created and deleted)

- **Where it stands:**
  done — clean-setup judge simulation, extension checks, and submission audit are complete; waiting for the user to review the findings and decide on any final pre-deadline fixes.
