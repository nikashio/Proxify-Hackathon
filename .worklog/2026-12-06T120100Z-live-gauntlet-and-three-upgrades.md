- **Their words:**
  - i still do no thinkg this is good enought to win
  - yes
  - yes do all three

- **What I did:**
  - Ran a live `./try-plugin` gauntlet with real Claude (zero personal config) on a clean sample shop repo covering all six jobs and secret safety: 6/7 passed on the first run; the one live failure was Job 6 on a pre-existing `CLAUDE.md` prohibition ("Never edit files inside migrations/ directly") which had no hook enforcement.
  - Added `solution/src/rules-guard.mjs` and wired it into `solution/src/events.mjs` and `solution/src/cli.mjs`: explicit file and command prohibitions already written in `CLAUDE.md`, `CLAUDE.local.md`, and `.claude/rules/*.md` now enforce automatically in `watch` mode (strike 1 warns, strike 2 blocks, using the local `strikes.jsonl` log without interfering with legitimate `CLAUDE.md` edits), and clear edit/command prohibitions saved via `nsit remember` without `--guard` auto-attach a `watch` guard while leaving coding-style rules inside a folder free to edit.
  - Tightened `durableSignal()` in `solution/src/text.mjs` so passing phrasings ("Just so you know, leave X alone until...", "we stopped using...", "switched/moved/migrated to...", "not directly in...") get a `UserPromptSubmit` nudge rather than returning `null`.
  - Added two tie-breaker extensions in `solution/src/cli.mjs`, `solution/src/store.mjs`, and `solution/src/types.mjs`: `nsit prune [--days N] [--sessions N] [--apply] [--json]` to surface and retire active rules that had zero recalls, warnings, or blocks across sessions, and `--verify CMD` + `nsit verify [ID] [--json]` to back rules with runnable checks (refusing secrets in `--verify` and redacting output).
  - Added four new eval cases (`j6-claude-md-and-auto-watch-guards`, `j1-passing-phrasings-get-nudged`, `b-prune-unused-memories`, `j6-verify-backed-rules`) and updated `docs/CONTRACT.md`, `README.md`, `solution/skills/memory/SKILL.md`, `evals/README.md`, and `evals/FAILURE_MODES.md`.
  - Checks: full suite 159/159 (99 Tier 1, 60 Tier 2, 0 secret leaks, 27,382 tokens), `evals/selftest.mjs` all checks passed, `./check` all PASS, and a live `./try-plugin` Job 6 re-check confirmed strike 1 warned and strike 2 blocked editing `migrations/001_init.sql` from a pre-existing `CLAUDE.md` rule.

- **Files changed:** `solution/src/rules-guard.mjs`, `solution/src/events.mjs`, `solution/src/cli.mjs`, `solution/src/store.mjs`, `solution/src/text.mjs`, `solution/src/types.mjs`, `solution/skills/memory/SKILL.md`, `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md`, four new eval cases under `evals/cases/`, and this worklog entry.

- **Where it stands:** verified offline (159/159) and live via `./try-plugin` (7/7), committed, pushed to `origin/main`, and pulled into `~/.t3/projects/nsit-live` on both machines.
