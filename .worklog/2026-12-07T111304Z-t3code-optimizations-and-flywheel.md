# T3 Code plugin optimizations and flywheel enrichment

## Their words

> i basicly want to optimze this plugin to work better with t3 code as well as try to imrpve optize based on usage data if valubel from t3 code

## What I did

I audited 159 local `t3-code` Claude transcripts, local T3 Code V2 SQLite run projections (`statev2.sqlite`, read-only), and `pingdotgg/t3code` prompt/hook wrappers to find concrete T3 Code compatibility gaps and noise sources, then implemented fixes in the plugin and added optional T3 Code enrichment to the offline flywheel:

1. **Plugin (`solution/src/text.mjs`, `solution/src/events.mjs`):**
   - Added `extractUserPrompt()` to unwrap T3 Code prompt envelopes (`<user_request>...</user_request>`, `Context handoff ...\n\nUser message:\n...`, and leading `[File: ...]` / `[Thread: ...]` / `[Image: ...]` / `[Terminal: ...]` reference lines) so user rules inside model-switch/fork handoffs are captured instead of dropped, while old handoff context and attachment headers no longer trigger false recalls or nudges.
   - Extended `MACHINE_SENT` and exported `isMachinePrompt()` to silence T3 Code relay notices (`[T3 Code: ...]`), attachment-only placeholders (`[User attached one or more files without additional text...]`), and restart continuations (`Continue where you left off. Your last turn was cut short...`), and blocked machine-sent prompts from setting `userAskedLift` (preventing inter-agent or handoff text from bypassing guard self-tamper protection).
   - Extended `neverRan()` to ignore timed-out and signal-killed commands (`Command timed out`, exit codes `124/130/137/142/143/144`), added shell control-flow tokens to `NOT_THE_WORK`, and added `stripHeredocs()` before clipping/comparing commands so unrelated multi-line scripts or different inline heredoc bodies no longer trigger false lesson checks (while interpreter swaps like `python` -> `python3` still do).

2. **Flywheel T3 Code enrichment (`evals/flywheel/t3code.mjs`, `evals/flywheel/collect.mjs`, `evals/flywheel/README.md`):**
   - Added a zero-dependency read-only `node:sqlite` loader (`evals/flywheel/t3code.mjs`) and standalone audit CLI that reads T3 Code's V2 Claude run projections (gracefully disabled when absent or with `--no-t3`).
   - Wired it into `evals/flywheel/collect.mjs` to match active sessions with T3 Code's ground-truth `user` vs `agent` prompt origins, flag `t3-agent-leak` and `t3-interrupted` candidates, report the real output-token and duration cost of wasted Stop holds, and filter `neverRan` commands from `failures.jsonl`.

3. **Eval cases & verification:**
   - Added three synthetic eval cases (`j1-t3-code-envelopes-and-handoffs`, `j4-signal-timeout-and-heredoc-scripts-not-lessons`, `j6-machine-prompt-cannot-lift-guard`).
   - Verified 164/164 passing in `node evals/runner.mjs`, confirmed noise reduction across 1,035 sessions in `evals/flywheel/replay.mjs` (lesson checks 3.7 -> 3.6 /100 turns, hook context 1254.9 -> 1236.4 tokens /100 turns, 0 hook errors), ran `collect.mjs` and `t3code.mjs`, and ran `./check`.

## Files changed

- `solution/src/text.mjs`
- `solution/src/events.mjs`
- `evals/flywheel/t3code.mjs`
- `evals/flywheel/collect.mjs`
- `evals/flywheel/README.md`
- `evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/machine-prompt-cannot-lift-guard.json`
- `evals/cases/tier2/JOB_1_DECISION_PRESERVATION/t3-code-envelopes-and-handoffs.json`
- `evals/cases/tier2/JOB_4_ERROR_LEARNING/signal-timeout-and-heredoc-scripts-not-lessons.json`
- `.worklog/2026-12-07T111304Z-t3code-optimizations-and-flywheel.md`

## Where it stands

Done and verified (164/164 evals passing, `./check` clean with 0 FAIL, noise replay improved). Changes are uncommitted in the worktree, ready for review or commit.
