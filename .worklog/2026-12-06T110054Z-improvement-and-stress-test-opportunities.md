- **Their words:**
  - ok you know how i work what data i have what we did to build this plugin. you have lot of context now based on this knolage what oportunitize do we have to imrpve and stress test this plugin ?

- **What I did:**
  - I read the README, the last worklog entries and the flywheel report, ran `node evals/runner.mjs` (149/149, Tier 1 took 16.9 s against its 3 s budget) and reran the flywheel collector (28 sessions, 3 days).
  - I read the real `history.jsonl` files in three projects and looked for the memory files they point to.
  - What the real data shows: 12 Stop holds led to 0 saves; 0 recalls in 3 days; 9 lesson checks led to 0 saves, all on long compound agent scripts; `<task-notification>` and T3 "Delegated task" prompts still get strong nudges and holds; Claude never saved a memory unprompted; the one real memory saved in a real project (NextJs-FP) sits in a throwaway T3 worktree and is ignored by git through the global ignore file (`~/.config/git/ignore` lists `.claude/memory/`), so no other session will ever see it and it goes when the worktree is cleaned up.
  - I ranked improvements and stress tests from that and reported them. No helper agents were used. I changed no plugin code.

- **Files changed:** this entry only. The collector rewrote its report in `~/.nsit-flywheel/` outside the repo.

- **Where it stands:** waiting for them: findings reported, nothing fixed. The first fix (memory lost in worktrees and under a global git ignore) is offered.
