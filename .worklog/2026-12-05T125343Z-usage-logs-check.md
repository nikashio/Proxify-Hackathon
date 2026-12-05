- **Their words:**
  - check if we have any usage logs

- **What I did:** I searched the plugin code and docs for logging, then looked on disk for the files it writes. I found three kinds: per project `history.jsonl` (2 projects, 3 lines each, since 2026-12-04 17:43Z), per session `events.jsonl` scratch in the plugin data folder (2 sessions, only tool-call counters), and `strikes.jsonl` (none on disk). I also ran the flywheel collector (`evals/flywheel/collect.mjs`), which reads Claude Code transcripts: 20 sessions read, 13 scored over 2 days, 34 turns, 8 nudges (3 led to a save), 5 Stop holds (none led to a save), 0 recalls, 3 blocks, 5 saves, 0 hook errors, 18 candidates still to judge. No helper agents were used.

- **Files changed:** none besides this entry. The collector wrote its report to `~/.nsit-flywheel/` outside the repo.

- **Where it stands:** done for the question. Nothing was judged or fixed.
