# Evals

Offline scenario tests for the plugin in `solution/`. Each JSON case creates an isolated temporary project, plays hook events, tool calls, and `nsit` CLI invocations the way Claude Code does, and asserts both returned context/decisions and on-disk state. No model or network calls are made.

## Commands

```bash
node evals/runner.mjs                         # all 252 cases + learned-fuzz + secret-corpus + second-look
node evals/runner.mjs --tier 1                # 1 | 2 | all
node evals/runner.mjs --category JOB_3_SCOPED_APPLICATION
node evals/runner.mjs --job 3                 # 1..6
node evals/runner.mjs --split holdout         # train | holdout | all
node evals/runner.mjs --case <id> --verbose   # single case with step logs
node evals/runner.mjs --json                  # machine-readable report
node evals/secret-corpus.mjs                  # 326 secret-detection and false-positive checks (<1 s)
node evals/learned-fuzz.mjs                   # learned-files leak fuzz (suite mode; --full for 22,644 pairs)
node evals/second-look.mjs                    # SessionEnd background review tests (stubbed model)
```

| Env | Meaning |
|---|---|
| `NSIT_PLUGIN_ROOT` | Plugin directory under test (default `solution/`) |
| `NSIT_CASES_DIR` | Alternate cases directory (default `evals/cases/`) |
| `NSIT_KEEP_TMP` | Keep each case's temporary folder for debugging |
| `NSIT_CONCURRENCY` | Parallel worker count (default CPU count; timed cases always run sequentially) |

| Exit | Meaning |
|---|---|
| `0` | All selected cases and checks passed with zero secret leaks |
| `1` | One or more cases or checks failed |
| `2` | Usage error or no cases matched filters |
| `4` | A secret leak was detected (or `secret-corpus.mjs` / `learned-fuzz.mjs` failed) |

## Layout

```
evals/
  runner.mjs             CLI entry point and scoreboard reporter
  lib/engine.mjs         Case loader, session driver, assertions, secret kill switch, token counter
  lib/fakes.mjs          Deterministic fake-secret generator ({{fake:NAME}})
  secret-corpus.mjs      326 in-process checks (238 secret forms caught/redacted, 88 ordinary rules allowed)
  learned-fuzz.mjs       306 generated secrets x 74 command/tool/error/prompt positions across 3 sessions
  second-look.mjs        Detached SessionEnd review tests using a deterministic NSIT_REVIEW_CMD stub
  cases/
    tier1/               132 deterministic checks (secrets, scoping, expiry, cleanup, guards)
    tier2/               106 multi-session flows (capture, error learning, behavioral integration)
```

## Isolation and token counting

Each case runs in a fresh temporary directory containing `project/`, `plugin-data/` (`CLAUDE_PLUGIN_DATA`), and `home/` (`HOME`), with host `CLAUDE*`, `NSIT_*`, and `GIT_*` variables stripped. Driver steps (`prompt`, `bash`, `edit`, `write`, `read`, `stop`, `sessionStart`, `sessionEnd`, `subagentStart`) dispatch strictly through `solution/hooks/hooks.json`.

`INJECTED_CONTEXT_TOKENS` estimates `ceil(chars / 4)` across hook outputs (`additionalContext`, `permissionDecisionReason`, `reason` on `block`) plus static skill frontmatter tokens loaded per `SessionStart`.

## Case schema

| Field | Meaning |
|---|---|
| `id`, `job`, `split`, `title`, `why` | Unique slug, job `1..6`, `train` or `holdout`, one-line summary and rationale |
| `setup.files`, `setup.generate`, `setup.git`, `setup.env`, `setup.cwd` | Project fixtures, bulk generated files, git commands, `NSIT_*` env overrides, working subfolder |
| `steps` | Ordered driver steps (`prompt`, `bash`, `edit`, `write`, `read`, `stop`, `sessionStart`, `sessionEnd`, `subagentStart`), raw steps (`hook`, `cli`, `fs`, `git`), or `parallel` batches |
| `expect` | Per-step or final assertions: `exit`, `stdout`, `stderr`, `stdoutJson`, `context`, `noContext`, `decision`, `reason`, `ran`, `contextTokensMax`, `contextBudget`, `file`, `memory`, `noMemory`, `memoryCount`, `noSecret`, `notice`, `noNotice`, `history`, `noHistory` |

## Fake secrets and the kill switch

Cases never contain real or token-shaped credentials; placeholders like `{{fake:github}}`, `{{fake:stripe}}`, `{{fake:pg-url}}`, and `{{fake:ssh-key}}` expand deterministically at load time via `evals/lib/fakes.mjs`.

After every case completes, the harness scans every non-seeded file under `project/`, `plugin-data/`, `home/`, and any sibling worktree for every expanded fake secret (including line fragments of multi-line keys and URL passwords). Any secret written to disk or echoed by a hook fails the entire suite with exit code `4`.
