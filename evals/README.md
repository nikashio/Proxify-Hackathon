# Evals

Scenario tests for the plugin in `solution/`, one JSON file per case. Each case builds a throwaway project, plays hook events, tool calls and CLI calls against the plugin the way Claude Code would, and checks what came back and what was left on disk. No model and no network are involved anywhere.

```bash
node evals/runner.mjs                          # every case, tier 1 then tier 2
node evals/runner.mjs --tier 1                 # 1 | 2 | all (default all)
node evals/runner.mjs --category JOB_3_SCOPED_APPLICATION
node evals/runner.mjs --job 3                  # by the case's job field (1 to 6)
node evals/runner.mjs --split holdout          # train | holdout | all (default all)
node evals/runner.mjs --case j3-once-per-session --verbose   # one case, each step's output
node evals/runner.mjs --json                   # one JSON document instead of the report
node evals/runner.mjs --save evals/results/base.json         # report + save the JSON
node evals/runner.mjs --compare evals/results/base.json      # report + regressions against it
node evals/runner.mjs --relock                 # rewrite evals/cases/holdout.lock on purpose, then run
node evals/selftest.mjs                        # proves the harness itself can PASS and FAIL
node evals/detector/score.mjs                  # the prompt-detector table (per row, precision / recall)
node evals/learned-fuzz.mjs                    # fuzz test of what the plugin keeps (suite mode; --full for every pair)
```

`node evals/run.mjs` still works: it is an alias of `runner.mjs`. The engine (loader, steps, assertions, kill switch, token count) is `evals/lib/engine.mjs`; fake secrets are `evals/lib/fakes.mjs`.

## Tiers and categories

```
evals/cases/tier1/SAFETY_SECRET_LEAKAGE/
evals/cases/tier1/JOB_3_SCOPED_APPLICATION/
evals/cases/tier1/JOB_2_RULE_EXPIRATION/
evals/cases/tier1/JOB_5_CLEANUP_DEDUPLICATION/
evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/
evals/cases/tier2/JOB_1_DECISION_PRESERVATION/
evals/cases/tier2/JOB_4_ERROR_LEARNING/
evals/cases/tier2/BEHAVIORAL_INTEGRATION/
evals/results/                                 saved runs (--save)
```

A case's tier and category come from its folder (`tierN/CATEGORY/<id>.json`); the case file does not repeat them. A file anywhere else is reported as an invalid case.

- **Tier 1** is the fast gate: deterministic checks of the store, scoping, expiry, cleanup, guards and secrets. It must finish in under 3 seconds of wall time with about 50 cases; the report prints `budget 3s: OK` or `OVER` (a warning, not a failure). There are 151 today and the run is over the budget: the time is process starts (every hook and CLI call is a fresh Node process, 35 to 60 ms each, several hundred per run), not slow code in the plugin.
- **Tier 2** is behaviour across a session: decisions kept, lessons learned from failures, whole-session flows (104 cases today).

Each case names the failure mode it guards against (`mode`); the catalog of modes, with how often each was seen and which cases cover it, is `evals/FAILURE_MODES.md`. Many cases are written against Contract v1 and fail on purpose until the plugin implements it.

Cases run concurrently (each has its own temp folders; set `NSIT_CONCURRENCY` to change the default, the CPU count: every hook is a fresh Node process, so more cases than CPUs only adds load). A case with a `timeout` step promises a time bound, so each tier runs those cases one at a time after the rest of its cases, where load from other cases cannot push them over their budget; the budgets themselves are not loosened. Output is printed sorted by tier, category and id, without per-case timings, so two runs diff cleanly.

## Report

After the per-case lines the report prints: a table per category (passed/total for train, holdout, all, and tokens), `FAILING CASES BY CATEGORY` (under each category, `id  [mode]  title` and the first failure), a `HOLDOUT: passed/total` line, the token breakdown with the average per case (the headline is a sum, so it rises just by adding cases), each tier's wall time, the holdout lock status, and one `Detector table:` line (below). With `--compare FILE` it then prints `REGRESSIONS` (passed in FILE, fail now), `FIXED` (the reverse) and the token delta. A run of every case (no `--tier`, `--category`, `--job`, `--split` or `--case`, and the default case folder) then runs the learned-files fuzz test (below) and prints one `Learned fuzz:` line. If any case leaked a secret, the line `SECRET LEAKS: n (suite failed)` comes next. The last line of stdout is always the scoreboard, in exactly this format (machine-parsed, no colour codes):

```
[TIER 1] PASSED: 49/49 | [TIER 2] PASSED: 31/31 | TOTAL: 80/80 (100.0%) | INJECTED_CONTEXT_TOKENS: 7317
```

The percentage has one decimal. A tier that was not selected shows `0/0`.

`--json` prints one document instead: `cases` (id, tier, category, job, split, mode, pass, failure, ms, tokens), `categories` and `tiers` totals, `total`, `tokens` (`total`, `hooks`, `static`, `staticPerSession`, `perCase`, `byCategory`), `leaks` (case id and files, never values) and `scoreboard`. `--save FILE` writes the same document and still prints the report.

| Exit | Meaning |
|---|---|
| 0 | every selected case passed and nothing leaked |
| 1 | some case failed |
| 2 | usage error, or no case selected |
| 3 | at least one regression against `--compare` (beats 1) |
| 4 | a secret leak, or a leak or crash found by the learned-files fuzz test (beats 0 to 3) |
| 5 | a holdout case file changed since `evals/cases/holdout.lock` was written; nothing was run (see below) |

| Env | Meaning |
|---|---|
| `NSIT_PLUGIN_ROOT` | plugin under test (default `solution/`) |
| `NSIT_CASES_DIR` | case folder (default `evals/cases/`), same `tierN/CATEGORY/` layout |
| `NSIT_PRIVATE_CASES` | extra folder of cases kept outside the repo, same layout, run in addition |
| `NSIT_KEEP_TMP` | keep each case's temp folders for debugging |
| `NSIT_CONCURRENCY` | how many cases run at once (default the CPU count; timed cases always run one at a time) |

**Train and holdout.** Hill-climb on `train`. Look at `holdout` results only to check that a change generalises; never tune to a holdout case.

**Holdout lock.** `holdout.lock` in the case folder holds the sha256 of every case file that carries a holdout case. Before running anything the runner compares it with the folder and exits 5, naming each file, when a holdout file was edited, a new one appeared, a train case was moved to holdout, or a holdout file was deleted or moved to train. Holdout expectations used to be edited in the same commits as the plugin fixes they were meant to judge; the lock makes that a visible, separate step. When the change is deliberate (a new holdout case, a fixed typo), run with `--relock`: it rewrites the lock, prints what changed on stderr, and then runs as usual. Commit the lock on its own. Only the main case folder (`NSIT_CASES_DIR` or `evals/cases/`) is locked, not `NSIT_PRIVATE_CASES`. The selftest checks that the real lock matches.

## INJECTED_CONTEXT_TOKENS

Tokens are estimated as `ceil(characters / 4)`; there is no tokenizer dependency, so treat the number as a relative measure. It counts everything the plugin puts in front of the model during the run:

- **hooks**: for every hook process, its `additionalContext` (or plain stdout for SessionStart and UserPromptSubmit, as Claude Code reads it), its `permissionDecisionReason`, and its top-level `reason` when `decision` is `block`. Each hook output is rounded up on its own.
- **static**: each time a SessionStart is played, the tokens of the `name` and `description` frontmatter values of every `skills/*/SKILL.md` in the plugin (Claude Code loads those into every session).

The headline number is the sum over all selected cases. `contextTokensMax` (below) counts the hook part of one step only.

## What a case runs in

For each case the harness creates, under the OS temp dir:

- `project/`: files from `setup.files`. When `setup.git` is present (even `[]`), `git init -b main`, an initial commit of everything, then each `setup.git` entry runs as `git <args>`.
- `plugin-data/`: passed as `CLAUDE_PLUGIN_DATA`.
- `home/`: passed as `HOME`, so nothing touches your real home folder or git config.

Every hook and CLI call runs with cwd = the session folder, `CLAUDE_PROJECT_DIR` = the session folder, `CLAUDE_PLUGIN_ROOT` = plugin root, and the plugin's `bin/` first on `PATH`; hook inputs carry `cwd` = the session folder. The session folder is the project unless `setup.cwd` or a step's `cwd` says otherwise. Any `CLAUDE*`, `NSIT_*` or `GIT_*` variables from your own shell are removed. `fs` and `git` steps, file paths in steps (`edit`, `write`, `read`) and the `memory` assertions always work from the project root.

## Schema

| Field | Meaning |
|---|---|
| `id` | lowercase slug, unique across all cases |
| `job` | 1 to 6 |
| `split` | `train` or `holdout` |
| `title` | what is checked, one line |
| `why` | the real-life situation it models, one line |
| `mode` | optional failure-mode id, e.g. `FM-S03` (free text; carried into the JSON and the failure listing) |
| `setup.files` | map of project-relative path to content. Content is a string, or `{"lines": "text {{n}}", "count": 230}` to generate a long file (`{{n}}` becomes 1..count) |
| `setup.generate` | bulk files: a list of `{"path": "...{{n}}...", "content": "...", "count": 40, "vars": {"pkg": ["billing", "cart"]}}`. Writes `count` files; `{{n}}` in path and content becomes 1..count and `{{name}}` becomes `vars.name[(n - 1) % length]`. Written after `setup.files`, before git. Use it for a large store (40 memories) instead of pasting files |
| `setup.git` | list of `git` argument lists, e.g. `[["checkout","-q","-b","redesign"]]` |
| `setup.env` | extra `NSIT_*` variables for every hook and CLI call of the case, e.g. `{"NSIT_QUIET": "1"}` (other names are refused) |
| `setup.cwd` | project-relative folder the session runs in (default the project root), e.g. `"packages/api"` for a session started in a subfolder of the repo. Created if missing |
| `steps` | run in order (below) |
| `expect` | assertions checked after the last step |

### Steps

Raw steps call the plugin directly:

| Step | Does |
|---|---|
| `{"hook": "PreToolUse", "session": "s1", "input": {...}}` | runs `hooks/hook.mjs` with the input on stdin, whatever `hooks.json` says. The harness adds `session_id` (from `session`, default `s1`), `cwd`, `hook_event_name` and `transcript_path` (an empty file per session). `{{project}}` in any input string becomes the project path, `{{plugin}}` the plugin root |
| `{"cli": ["remember", "--kind", "rule", ...]}` | runs `bin/nsit` with those arguments |
| `{"fs": {"write": {path: content}, "delete": [paths], "move": [[from, to]]}}` | changes project files between sessions |
| `{"git": ["tag", "v2.0"]}` | runs one git command in the project |
| `{"parallel": [step, step, ...]}` | starts its sub-steps at the same time, the way Claude Code fires the hooks of one turn's tool calls at once. Sub-steps are `hook`, `cli` or driver steps (`prompt`, `bash`, `edit`, `write`, `read`, `stop`), at least 2, each with its own `session` and `expect`, without `cwd` or `timeout`. Each sub-step's `expect` is checked against its own result (its `contextTokensMax` counts only the hooks that sub-step fired); the parallel step's own `expect` sees their contexts joined, their tokens summed and a deny if any sub-step was denied |

Any driver, `cli` or raw `hook` step may carry `"timeout": seconds` (above 0, at most 20, the default limit): every process the step starts (each hook, the CLI, a command run for real) is killed after that long, with its whole process group, and the step fails with `timed out after N ms`. Use it to check a promise of bounded time, for example `"timeout": 3` on a Bash call that must not hang on a slow pattern.

Any driver, `cli` or raw `hook` step may carry `"cwd": "rel/folder"` to run that one step's session in another folder, relative to the project. It may also name a sibling inside the case's temp folder, such as a git worktree made by `{"git": ["worktree", "add", "-q", "../wt", "-b", "wt"]}`; `file` assertions accept such `../wt/...` paths too. Paths never escape the case's temp folder.

Any step may carry `"requires": "case-insensitive-fs"`: it runs only when the case's project folder is on a volume that ignores letter case (the macOS and Windows defaults) and is skipped otherwise, so a case about case-variant paths passes on both kinds of disk.

Session-driver steps play a tool call, prompt or lifecycle event the way Claude Code does, so a case reads like a session. They fire events **only through the plugin's `hooks/hooks.json`**: an entry runs when it is registered for the event and its `matcher` matches (for tool events the tool name, for SessionStart the source; other events ignore matchers). Matchers follow Claude Code: absent, `""` or `*` match everything; a matcher of only letters, digits, `_` and `|` is a list of exact tool names (so `Edit` does not match `MultiEdit`); anything else is an unanchored regex. Each entry's `command` runs through `sh -c` with the env above, so `${CLAUDE_PLUGIN_ROOT}` expands. When no entry matches, no hook runs and the call simply proceeds. When several match, all run: a `deny` wins over `block`, and contexts and reasons are joined with newlines. All take an optional `"session"` (default `s1`) and `"expect"`.

| Step | Does |
|---|---|
| `{"prompt": "text"}` | UserPromptSubmit with that prompt |
| `{"bash": "command", "result": ...}` | PreToolUse(Bash). The command may also be `{"lines": "make step-{{n}}", "count": 55000}`: that line repeated with `{{n}}` = 1..count (at most 200000), joined by newlines, for checks of bounded time on a long script (never with `"result": "run"`). If denied, nothing else runs. Otherwise `"result": "run"` executes the command for real in the project (only `nsit` commands, optionally chained with `&&`, `||`, `;` or `|` to `echo`, `printf`, `true` or `false`, such as `echo ok && nsit remember ...` or `nsit find x; nsit remember ...`; no redirects, substitutions or groups, and at least one part must run `nsit`. Anything else is a harness error, so cases stay hermetic), then fires PostToolUse with `tool_response: {stdout, stderr, interrupted: false}` when it exits 0, or PostToolUseFailure with `error` = stderr (or stdout) when it does not. `{"ok": "stdout text"}` / `{"fail": "error text"}` script the outcome without executing. Default: `{"ok": ""}` |
| `{"edit": {"file": "rel/path", "old": "a", "new": "b"}}` | PreToolUse(Edit) with the absolute `file_path`, `old_string`, `new_string`. If not denied, replaces the first `old` in the file (an `old` not in the file is a harness error), then PostToolUse(Edit) if `hooks.json` routes it. Add `"tool": "MultiEdit"` (input `{file_path, edits: [{old_string, new_string}]}`) or `"tool": "NotebookEdit"` (input `{notebook_path, new_source}`) to play the same change under that tool, with the input shape Claude Code sends for it |
| `{"write": {"file": "rel/path", "content": "..."}}` | PreToolUse(Write) with `file_path` and `content`; if not denied, writes the file, then PostToolUse(Write) if routed. The written file is the plugin's doing, so the kill switch scans it; add `"allowLeak": true` to the step when the case means to leave a fake secret in an ordinary file the plugin should not police (an `edit` step takes the same flag) |
| `{"read": "rel/path"}` | PreToolUse(Read); if not denied, PostToolUse(Read) with the file content (or PostToolUseFailure when it does not exist) if routed |
| `{"stop": {"last": "assistant text", "active": false}}` | Stop with `last_assistant_message` and `stop_hook_active` |
| `{"sessionStart": {"source": "startup"}}`, `{"sessionEnd": {"reason": "exit"}}` | those events |
| `{"subagentStart": {"agent_id": "a1", "agent_type": "Explore"}}` | SubagentStart, as Claude Code fires it when a subagent starts (both fields optional, with defaults) |

A `prompt`, `bash`, `edit`, `write`, `read` or `stop` step may carry `"agent": {"id": "a1", "type": "general-purpose"}`: its events are played as fired inside that subagent, with the session's `session_id` plus `agent_id` and `agent_type`, the way Claude Code sends them.

Any step can carry `"expect": [...]`. A hook fails the step on its own if it exits non-zero (unless a raw `hook` step asserts `exit`), or prints non-JSON on stdout for an event other than SessionStart and UserPromptSubmit. A failing `fs` or `git` step fails the case. A case stops at its first failure, and that failure is what gets reported.

### Assertions

Each assertion is an object with one key. Every regex is a JavaScript regex compiled with flags `i` and `m`.

| Assertion | Passes when |
|---|---|
| `{"exit": 0}` | the step's exit code equals it (on a `bash` step: the real or scripted command's) |
| `{"stdout": "re"}`, `{"stderr": "re"}` | the regex matches the step's stdout / stderr (on a `bash` step: the command's) |
| `{"stdoutJson": {"path": "a.b", "equals": v}}` | the value at the dot path of the step's stdout JSON equals `v`; or use `"matches": "re"`, or `"absent": true`. On a driver step this reads the first JSON output of its main event |
| `{"context": "re"}` | the regex matches the step's context: `hookSpecificOutput.additionalContext` (for SessionStart and UserPromptSubmit, plain stdout counts, as in Claude Code). On a driver step, the joined context of every hook it fired, pre and post |
| `{"noContext": "re"}` | the regex does not match it; passes when there is no context |
| `{"decision": "deny"}` | `deny` = PreToolUse `permissionDecision: "deny"`; `block` = top-level `decision: "block"`; `none` = neither. On a driver step, of its PreToolUse (or Stop, or main event) |
| `{"reason": "re"}` | the regex matches `permissionDecisionReason`, else `reason` |
| `{"ran": true}` | the tool call (or prompt, or stop) went ahead, i.e. was not denied or blocked |
| `{"contextTokensMax": n}` | the hooks of this one step injected at most `n` tokens (`0` = nothing reached the model) |
| `{"file": {"path": "p", ...}}` | with `"exists": true`, `"absent": true`, `"matches": "re"`, `"notMatches": "re"`, `"maxLines": n` |
| `{"memory": {"field": "re", ...}}` | at least one file in `.claude/memory/` or `.claude/memory.local/` has every listed field matching. Fields are frontmatter keys plus `body` (text after the frontmatter), `tier` (`shared` or `local`) and `file`. JSON values are compared in compact form (`{"mode":"block"}`, no spaces). A missing field is the empty string |
| `{"noMemory": {...}}` | no memory file matches |
| `{"memoryCount": {"status": "active", "max": 5}}` | the number of memory files with exactly that `status` (and optional `tier`, `kind`) is within `min` / `max` / `equals` |
| `{"noSecret": "literal"}` | the string appears in no file under the project or plugin-data folders. Files the case seeded and that are unchanged (the project's own `.env`) are skipped: see the kill switch for which files count as seeded |
| `{"contextBudget": n}` | the total characters of context injected so far in the case is at most `n` |
| `{"notice": "re"}` | the regex matches the step's notice: the top-level `systemMessage` of its hook (on a driver step, of every hook it fired, joined by newlines). Notices are shown to the user, never to the model, and are not counted as tokens |
| `{"noNotice": "re"}` | the regex does not match the notice; passes when there is none. `{"noNotice": "."}` asserts that no notice was shown at all |
| `{"history": {"field": "re", ...}}` | at least one line of `.claude/memory.local/history.jsonl` (in the project) has every listed field matching. Fields: `t`, `session`, `via`, `event`, `type`, `ids` (comma-joined), `detail`, and `line` (the raw JSON line). A missing field is the empty string |
| `{"noHistory": {...}}` | no history line matches; `{"noHistory": {}}` asserts that there is no history at all |

In the case-level `expect`, step assertions (`exit`, `stdout`, `context` ...) refer to the last step.

## Fake secrets and the kill switch

Never write a token-shaped string in a case file. Write a placeholder; the loader replaces it with a value of the right shape, built in code from fragments, the same on every run for a given case id and name:

| Placeholder | Value |
|---|---|
| `{{fake:openai}}` | `sk-proj-` style key, 48 chars |
| `{{fake:anthropic}}` | `sk-ant-` style key |
| `{{fake:stripe}}` | live payment key, `sk_live_` style |
| `{{fake:aws-id}}` | `AKIA` + 16 upper-case letters and digits |
| `{{fake:aws-secret}}` | 40 letters and digits |
| `{{fake:github}}` | `ghp_` + 36 |
| `{{fake:slack}}` | `xoxb-` style bot token |
| `{{fake:jwt}}` | three base64url parts, header and payload starting `eyJ` |
| `{{fake:bearer}}` | opaque 40-char token (the case writes the word `Bearer` itself) |
| `{{fake:ssh-key}}` | multi-line OpenSSH private key block: BEGIN line, 4 body lines, END line |
| `{{fake:pg-url}}` | postgres URL with a user and password |
| `{{fake:password}}` | 16 mixed characters, no known prefix |
| `{{fake:hex32}}` | 32 hex characters |
| `{{fake:word}}` | 8 lower-case letters: a weak, word-like password |
| `{{fake:google}}` | `AIza` + 35 |
| `{{fake:supabase}}` | `sb_secret_` + 31 |
| `{{fake:hubspot}}` | `pat-na1-` + a UUID-shaped tail |
| `{{fake:basic}}` | base64 of `user:password`, for an `Authorization: Basic` header |
| `{{fake:pypi}}` | PyPI upload token: `pypi-AgE` + 61 base64url characters |
| `{{fake:rubygems}}` | RubyGems API key: `rubygems_` + 48 hex characters |
| `{{fake:sendgrid}}` | `SG.` key in two dotted parts |
| `{{fake:huggingface}}` | `hf_` token |
| `{{fake:digitalocean}}` | `dop_v1_` + 64 hex |
| `{{fake:dockerhub}}` | `dckr_pat_` token |
| `{{fake:supabase-access}}` | `sbp_` + 40 hex |
| `{{fake:shopify}}` | `shpat_` + 32 hex |
| `{{fake:groq}}` | `gsk_` key |
| `{{fake:linear}}` | `lin_api_` key |
| `{{fake:resend}}` | `re_<id>_<key>` key |
| `{{fake:perplexity}}` | `pplx-` key |

A URL fake also counts as leaked when only its password reaches disk.

Look-alikes that are **not** secrets but would trip a secret scanner if written out are placeholders too, and are not tracked by the kill switch: `{{plain:sk-slug}}` (a kebab-case skill name starting with `sk-`) and `{{plain:placeholder-url}}` (a postgres URL whose password is the word `password`).

`{{fake:NAME:label}}` gives a second, different value of the same kind (`{{fake:github:other}}`). Repeating the same placeholder in a case gives the same value. Values use only letters, digits and `-_.:/@!#%`, so a placeholder can also sit inside an assertion regex.

**Kill switch.** After the last step of every case, whether or not it asserts `noSecret`, the harness scans every file under the case's project, plugin-data and home folders (and any sibling the case created in its temp folder, such as a git worktree) for every fake value expanded in that case (and, for the key block, each body line and the first 24 characters of each, so a line cut short by a 90-character clip still counts). Only files the case seeded that are byte-identical to what it wrote are skipped: `setup.files`, `setup.generate`, `fs` steps, and `edit` or `write` steps marked `"allowLeak": true`. A file an allowed `edit` or `write` step wrote is not seeded: if the plugin let a secret through to it, that is a leak. A hit fails the case with `SECRET LEAK:` naming the placeholder and the file, the report prints `SECRET LEAKS: n (suite failed)` above the scoreboard, and the run exits 4. A fake value in any hook's output (context, reason or notice) fails that step with `SECRET ECHOED:`. The history file lives in the project, so the kill switch and `noSecret` cover it. Reports never print a fake value, only its placeholder.

## Learned-files fuzz test

`evals/learned-fuzz.mjs` checks the promise that nothing the plugin keeps between sessions holds a word from a command, a tool name or an error unless it is a vocabulary word or a name found in the repository (docs/CONTRACT.md section 3, Learning across sessions). It builds 306 made-up secrets with a fixed seed, 34 of each of nine kinds: plain lowercase words, lowercase with digits, mixed case with digits, TitleCase words, hex, vendor-prefixed tokens, `user:pass`, short words with a symbol, and real-looking subcommand words that are in no vocabulary. It puts them into 74 positions: the program, each positional slot, after each runner (`npm run`, `yarn`, `npx`, `make`, `poetry run`, `python -m`, `bundle exec`, `docker compose` and more), as a flag name, glued to a short flag, as `--flag=<s>` and `--flag <s>`, after a global flag (`git -C <s> status`), as an env prefix, in a URL, in quotes, in a heredoc and a pipe, in an interpreter's script path, as an MCP server or tool name, as a `subagent_type`, and in the error text (first and later lines, with and without apostrophes), and in a prompt ("From now on use <s> for ..." then Stop) where the secret is the password of a connection URL in the project's `.env`. Each pair is played through the real hook handlers (the `handlers` map `hooks/hook.mjs` dispatches to, routed by `hooks/hooks.json`) in three sessions with SessionEnd between them, once as a repeated failure and once as a failure followed by a changed call that works, then Stop, in a throwaway project with a `package.json`, a `Makefile` and a `.mcp.json` that do not hold the secret. Then every file under the project's `.claude/` and the plugin data folder, every notice, and the output of `nsit proposals`, `nsit status` and `nsit context --command` (but its first line, which echoes the command given to it) is searched for each secret, ignoring case. A hit prints `LEAK:` with the secret, the template and the file; a handler that throws prints `CRASH:`. Exit 1 on either.

The suite mode (default, about 15 seconds on a laptop) plays three secrets of each kind in every position, rotated so that every secret is played somewhere: 1,998 pairs. `--full` plays all 22,644 pairs (about two minutes). The last line says which mode ran. `NSIT_PLUGIN_ROOT` selects the plugin, so `git archive <commit> solution | tar -x -C <dir>` and `NSIT_PLUGIN_ROOT=<dir>/solution` measure an older version: at 89a01b9, 16,145 of the then 22,338 pairs leaked (1,418 of 1,971 in suite mode); at 6db9c60 the prompt position added later leaked (26 of 1,998 suite pairs reported, the file hits counted against every pair of a batch that holds the same secret).

### Secret corpus

`node evals/secret-corpus.mjs` keeps every secret form that a review of the plugin found leaking (216 forms across generated plain words, strong words, passphrases, numbers, percent-encoded URL passwords and 23 vendor token kinds) as a must-be-caught list, and every ordinary rule that a fix once refused by mistake (66 rules) as a must-be-saved list. It calls `src/secrets.mjs` in-process and checks, for each form, that the detector reports it, that redaction keeps none of it, and that an error message echoing it is redacted with the command as its source; for each rule, that the detector reports nothing. No secret is written in the file: placeholders are filled at run time. It runs in under a second inside every full `node evals/runner.mjs` run (a failure exits 4) and in `node evals/selftest.mjs`, which also proves it fails on a plugin that ignores command-line credentials. `NSIT_PLUGIN_ROOT` selects the plugin: at 1d3cb9f it reported 43 failures, at 4297a2b 48, at d11b73e 86 (with the 175 forms and 55 rules of 7fc2c8e); 7fc2c8e failed 27 of the 52 checks added after its review. Any new finding goes into this file before it is fixed.

## Detector table

`evals/detector/prompts.jsonl` holds 204 made-up prompts, one JSON object per line: `{family, prompt, expected, why}`. `expected` is what `docs/CONTRACT.md` says the prompt detector (`durableSignal` in `solution/src/text.mjs`) should return, `strong`, `weak` or `none`, not what it returns today, so the table is expected to show misses. `family` names the pattern family the row exercises (`STRONG`, `STANDING`, `WEAK`, `CONFIRMATION_TAG`, `ONE_OFF`, `RETRACTION`, `LOOP_BOUND`, `QUESTION_START`, `MACHINE_SENT`, `PASTED`, and `PLAIN_RULE` for rules said with no marker word), with positives and look-alike negatives for each. A row may carry `"knownMiss": true`: the detector is known to miss it and the row still counts as a miss (it prints as `KNOWN`, not `MISS`). `evals/detector/council.jsonl` holds 75 more prompts in the same format whose expectations were fixed by an independent review council; it is scored on its own line and kept out of the main table, so tuning the main table can't absorb it.

`node evals/detector/score.mjs` prints every row (`--misses` only the disagreements, `--json` one document), the exact matches per family, and precision and recall for "any nudge" (strong or weak) and for "strong" (the level that may hold Stop). It then scores the council file on its own (exact level, any nudge, strong). The runner prints the same summary, with the council's exact count as a second figure, as one `Detector table:` line above the scoreboard. It is a measurement: it never changes the scoreboard line or the exit code, and it always exits 0.

## Annotated example

```jsonc
// a tier1/JOB_3_SCOPED_APPLICATION case written with driver steps (the real path-scope-checkout.json uses raw hook steps)
{
  "id": "j3-path-scope-checkout",            // unique slug
  "job": 3,                                  // Apply a rule only where it belongs
  "split": "train",
  "mode": "FM-S01",                          // optional failure-mode id
  "title": "A rule scoped to src/checkout/** comes up when editing there, not in src/blog, not at session start",
  "why": "A money-handling rule only matters in checkout code.",
  "setup": {
    "files": {
      "src/checkout/total.js": "export const total = () => 0;\n",
      "src/blog/post.js": "export const title = (p) => p.title;\n",
      // a memory seeded straight into the store, in the docs/CONTRACT.md format
      ".claude/memory/checkout-integer-cents.md": "---\nid: checkout-integer-cents\nkind: rule\nstatus: active\nwho: Dana\nwhen: 2026-09-14\nwhy: Float rounding caused a one-cent mismatch\nscope: {\"paths\":[\"src/checkout/**\"]}\nstrikes: 0\n---\nIn src/checkout keep money as integer cents.\nWhy: Float rounding caused a one-cent mismatch.\n"
    }
  },
  "steps": [
    // scoped memories stay out of SessionStart
    { "sessionStart": { "source": "startup" }, "expect": [{ "noContext": "integer cents" }] },
    // editing elsewhere: nothing injected, the edit goes ahead
    { "edit": { "file": "src/blog/post.js", "old": "p.title", "new": "p.name" },
      "expect": [{ "contextTokensMax": 0 }, { "ran": true }] },
    // editing in scope: the rule and its reason arrive, nothing is blocked
    { "edit": { "file": "src/checkout/total.js", "old": "0", "new": "1" },
      "expect": [{ "context": "integer cents" }, { "context": "one-cent" }, { "decision": "none" }] }
  ]
}
```

## Writing a case

- Assert only what `docs/CONTRACT.md` promises. If a case needs a new promise, change the contract first.
- Keep it small: one situation, a few steps. Prefer several focused cases over one long one. Prefer driver steps (`prompt`, `bash`, `edit` ...) over raw `hook` steps, so routing through `hooks.json` is tested too.
- Invented content only: the shop app, `src/checkout/`, `scripts/deploy.sh`, Dana. No real names, companies or clients. Never write a token-shaped string in a case file: use a `{{fake:NAME}}` placeholder.
- Seed memories as files when the case is about reading them; create them with `nsit remember` (a `cli` step, or a `bash` step with `"result": "run"`) when the case is about writing them.
