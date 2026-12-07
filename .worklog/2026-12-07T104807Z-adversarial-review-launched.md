- **Their words:**
  - can you do an adverserial review of the test and history reply we have to find if we get a proper signal and if it can be imrpve in any way. run a review agent for test with neon opus fable and grok

- **What I did:**
  - I read "test and history reply" as the scenario eval suite (`evals/runner.mjs`, 161 cases) and the history replay (`evals/flywheel/replay.mjs`).
  - I started four read-only review agents with the same brief: Gemini 4 Neon (Antigravity), Grok 4.7 (Grok Build), Claude Fable 5.2 and Claude Opus 5.5 (Claude Code). Each is asked whether a pass or a replay number means the plugin really behaves well, with file:line evidence and fixes.
  - Gemini Neon finished first. It reported, among other things: the replay counts only noise, so a plugin that never nudges looks like a win (it said it proved this by running a copy with the detector disabled); the eval engine skips files written by allowed Write/Edit steps when it scans for leaked secrets; nudges on tool-sent prompts are divided by typed turns; `--limit` takes sessions in alphabetical order; the 22 judged labels in `~/.nsit-flywheel/labels.jsonl` are not used for scoring; two timing cases failed at concurrency 4.
  - I read the code myself and confirmed three of those: `evals/lib/engine.mjs:1264,1283` with the leak checks at 1487 and 1541, the `per100(..., totals.turns)` rates in `evals/flywheel/replay.mjs`, and `transcripts()` returning a sorted list that `--limit` cuts.
  - Grok, Fable and Opus are still running.

- **Files changed:** none (this worklog entry only)

- **Where it stands:** not finished. Waiting for the Grok, Fable and Opus reviews before I combine all four.
