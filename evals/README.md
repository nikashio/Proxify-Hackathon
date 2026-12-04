# Evals

Scenario tests for the plugin in `solution/`, one JSON file per case, grouped by the six jobs. Each case builds a throwaway project, plays hook events and CLI calls against the plugin the way Claude Code would, and checks what came back and what was left on disk.

```bash
node evals/run.mjs                    # every case
node evals/run.mjs --job 3            # one job
node evals/run.mjs --split holdout    # train | holdout | all (default all)
node evals/run.mjs --case j3-once-per-session --verbose   # one case, with each step's stdout/stderr
node evals/run.mjs --json             # machine-readable results
node evals/selftest.mjs               # proves the harness itself can PASS and FAIL
```

Exit code is 0 only when every selected case passes. The score is cases passed / cases run. Output ends with a table per job (train, holdout, all) and the total characters of context the plugin injected.

| Env | Meaning |
|---|---|
| `NSIT_PLUGIN_ROOT` | plugin under test (default `solution/`) |
| `NSIT_CASES_DIR` | case folder (default `evals/cases/`) |
| `NSIT_PRIVATE_CASES` | extra folder of `*.json` cases kept outside the repo, run in addition |
| `NSIT_KEEP_TMP` | keep each case's temp folders for debugging |

**Train and holdout.** Hill-climb on `train`. Look at `holdout` results only to check that a change generalises; never tune to a holdout case.

## What a case runs in

For each case the harness creates, under the OS temp dir:

- `project/`: files from `setup.files`. When `setup.git` is present (even `[]`), `git init -b main`, an initial commit of everything, then each `setup.git` entry runs as `git <args>`.
- `plugin-data/`: passed as `CLAUDE_PLUGIN_DATA`.
- `home/`: passed as `HOME`, so nothing touches your real home folder or git config.

Every hook and CLI call runs with cwd = project, `CLAUDE_PROJECT_DIR` = project, `CLAUDE_PLUGIN_ROOT` = plugin root, and the plugin's `bin/` first on `PATH`. Any `CLAUDE*`, `NSIT_*` or `GIT_*` variables from your own shell are removed.

## Schema

| Field | Meaning |
|---|---|
| `id` | lowercase slug, unique across all cases |
| `job` | 1 to 6 |
| `split` | `train` or `holdout` |
| `title` | what is checked, one line |
| `why` | the real-life situation it models, one line |
| `setup.files` | map of project-relative path to content. Content is a string, or `{"lines": "text {{n}}", "count": 230}` to generate a long file (`{{n}}` becomes 1..count) |
| `setup.git` | list of `git` argument lists, e.g. `[["checkout","-q","-b","redesign"]]` |
| `steps` | run in order (below) |
| `expect` | assertions checked after the last step |

### Steps

| Step | Does |
|---|---|
| `{"hook": "PreToolUse", "session": "s1", "input": {...}}` | runs `hooks/hook.mjs` with the input on stdin. The harness adds `session_id` (from `session`, default `s1`), `cwd`, `hook_event_name` and `transcript_path` (an empty file per session). `{{project}}` in any input string becomes the project path |
| `{"cli": ["remember", "--kind", "rule", ...]}` | runs `bin/nsit` with those arguments |
| `{"fs": {"write": {path: content}, "delete": [paths], "move": [[from, to]]}}` | changes project files between sessions |
| `{"git": ["tag", "v2.0"]}` | runs one git command in the project |

Any step can carry `"expect": [...]`. A hook step also fails on its own if the hook exits non-zero (unless the step asserts `exit`), or prints non-JSON on stdout for an event other than SessionStart and UserPromptSubmit. A failing `fs` or `git` step fails the case. A case stops at its first failure, and that failure is what gets reported.

### Assertions

Each assertion is an object with one key. Every regex is a JavaScript regex compiled with flags `i` and `m`.

| Assertion | Passes when |
|---|---|
| `{"exit": 0}` | the step's exit code equals it |
| `{"stdout": "re"}`, `{"stderr": "re"}` | the regex matches the step's stdout / stderr |
| `{"stdoutJson": {"path": "a.b", "equals": v}}` | the value at the dot path of the step's stdout JSON equals `v`; or use `"matches": "re"`, or `"absent": true` |
| `{"context": "re"}` | the regex matches the step's `hookSpecificOutput.additionalContext` (for SessionStart and UserPromptSubmit, plain stdout counts as context, as in Claude Code) |
| `{"noContext": "re"}` | the regex does not match it; passes when there is no context |
| `{"decision": "deny"}` | `deny` = PreToolUse `permissionDecision: "deny"`; `block` = top-level `decision: "block"`; `none` = neither |
| `{"reason": "re"}` | the regex matches `permissionDecisionReason`, else `reason` |
| `{"file": {"path": "p", ...}}` | with `"exists": true`, `"absent": true`, `"matches": "re"`, `"notMatches": "re"`, `"maxLines": n` |
| `{"memory": {"field": "re", ...}}` | at least one file in `.claude/memory/` or `.claude/memory.local/` has every listed field matching. Fields are frontmatter keys plus `body` (text after the frontmatter), `tier` (`shared` or `local`) and `file`. JSON values are compared in compact form (`{"mode":"block"}`, no spaces). A missing field is the empty string |
| `{"noMemory": {...}}` | no memory file matches |
| `{"noSecret": "literal"}` | the string appears in no file under the project or plugin-data folders. Files the case seeded and that are unchanged (the project's own `.env`) are skipped |
| `{"contextBudget": n}` | the total characters of context injected so far in the case is at most `n` |

In the case-level `expect`, step assertions (`exit`, `stdout`, `context` ...) refer to the last step.

## Annotated example

```jsonc
{
  "id": "j3-path-scope-checkout",            // unique slug
  "job": 3,                                  // Apply a rule only where it belongs
  "split": "train",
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
    { "hook": "SessionStart", "input": { "source": "startup" }, "expect": [{ "noContext": "integer cents" }] },
    // editing elsewhere: nothing injected
    { "hook": "PreToolUse",
      "input": { "tool_name": "Edit", "tool_input": { "file_path": "{{project}}/src/blog/post.js", "old_string": "a", "new_string": "b" } },
      "expect": [{ "noContext": "cents" }, { "decision": "none" }] },
    // editing in scope: the rule and its reason arrive, nothing is blocked
    { "hook": "PreToolUse",
      "input": { "tool_name": "Edit", "tool_input": { "file_path": "{{project}}/src/checkout/total.js", "old_string": "0", "new_string": "1" } },
      "expect": [{ "context": "integer cents" }, { "context": "one-cent" }, { "decision": "none" }] }
  ]
}
```

## Writing a case

- Assert only what `docs/CONTRACT.md` promises. If a case needs a new promise, change the contract first.
- Keep it small: one situation, a few steps. Prefer several focused cases over one long one.
- Invented content only: the shop app, `src/checkout/`, `scripts/deploy.sh`, Dana. No real names, companies or clients. Never write a token-shaped string in a case file: use the `{{fake:stripe}}` placeholder, which the runner expands at load time.
- Seed memories as files when the case is about reading them; create them with `nsit remember` when the case is about writing them.
