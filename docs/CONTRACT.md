# Contract v0

What the plugin promises. The eval cases in `evals/cases/` assert only what this file says, so an implementation that follows it can pass them without guessing. Where v0 left a choice open, this file makes it and marks it **(fixed here)**.

## 1. Store

One Markdown file per memory, inside the project:

| Tier | Folder | Use |
|---|---|---|
| shared | `<project>/.claude/memory/<id>.md` | committed with the repo, for the team |
| local | `<project>/.claude/memory.local/<id>.md` | this machine only (local paths, personal setup) |

When the project is a git repo, the CLI adds the line `/.claude/memory.local/` to `.git/info/exclude` the first time it writes a local memory (once, never duplicated). Claude Code does not auto-load anything in these folders; the plugin's hooks deliver memories.

### File format

```markdown
---
id: thin-api-handlers
kind: decision
status: active
who: Dana (team agreement)
when: 2026-11-20
why: A fat handler hid a double-charge bug in checkout
source: user message, session 4f2c
scope: {"global":true}
strikes: 0
---
Keep API handlers thin: no business logic in route handlers, put it in services.
Why: A fat handler hid a double-charge bug in checkout.
```

Frontmatter is flat `key: value` lines between two `---` lines. A value is written as JSON whenever it is not a plain string (objects, arrays, numbers may be bare). The body is the rule in one or two plain sentences, then a `Why:` line.

| Field | Required | Value |
|---|---|---|
| `id` | yes | slug, equal to the file name without `.md`. Generated from the rule; a numeric suffix (`-2`) keeps it unique. |
| `kind` | yes | `decision` \| `rule` \| `lesson` \| `fact` |
| `status` | yes | `active` \| `retired` \| `stale` |
| `who` | yes | who said or decided it |
| `when` | yes | ISO date `YYYY-MM-DD`, the day it was recorded (local date) |
| `why` | yes | the reason |
| `source` | no | where it came from, e.g. `user message, session <id>` or `failure: <command>` |
| `scope` | yes | `{"global":true}`, or any of `{"paths":[globs],"commands":[regex],"prompts":[keywords]}` |
| `until` | no | exactly one of `{"date":"YYYY-MM-DD"}`, `{"fileAbsent":"path"}`, `{"fileExists":"path"}`, `{"gitTag":"pattern"}`, `{"gitBranchMerged":"name"}`, `{"note":"free text"}` |
| `anchors` | no | array of repo-relative `path` or `path#symbol` the memory depends on |
| `guard` | no | `{"tool":"Bash"\|"Edit"\|"Write","pattern":"regex","mode":"watch"\|"block","instead":"what to do instead"}` |
| `strikes` | yes | number of times the guard fired, starts at 0, persists across sessions |
| `supersedes` | no | id of the memory this one replaced |
| `retiredReason` | no | set whenever status becomes `retired` |

**(fixed here)** Matching rules:

- `scope.paths` globs are relative to the project, `/`-separated; `**` spans folders, `*` stays within one.
- `scope.commands` entries are JavaScript regex sources tested (unanchored, case-sensitive) against the full Bash command.
- `scope.prompts` keywords match case-insensitively as whole words in the prompt.
- `guard.pattern` for `Bash` is tested against the full command; for `Edit` or `Write` it is tested against the project-relative path of `tool_input.file_path`. A file guard with `tool` `Edit` or `Write` applies to **both** the Edit and the Write tool (both change the file).

### End conditions (`until`)

| Condition | Met when |
|---|---|
| `date` | today's local date is later than the date |
| `fileAbsent` / `fileExists` | the project-relative path does not exist / exists |
| `gitTag` | `git tag -l <pattern>` lists at least one tag |
| `gitBranchMerged` | the branch is an ancestor of `HEAD` |
| `note` | never automatically; shown so a person can retire it |

A met condition sets `status: retired` and `retiredReason` naming the condition, e.g. `until met: tag v2.0 exists` or `until met: date 2020-01-31 passed`.

### Anchors

An anchor `path` breaks when the file no longer exists. An anchor `path#symbol` breaks when the file is missing or no longer contains `symbol` as text. A broken anchor sets `status: stale`. A stale memory is never presented as true; it is listed for review (section 3, SessionStart).

## 2. CLI: `nsit`

`solution/bin/nsit`, executable, `#!/usr/bin/env node`, on the Bash tool's PATH while the plugin is enabled. The project is `CLAUDE_PROJECT_DIR`, else the current directory. Every subcommand accepts `--json` for machine-readable output.

Exit codes: `0` done, `1` findings (`lint`), `2` usage error, `3` refused (reason on stderr), `64` not implemented.

**(fixed here)** An unknown flag, or a value flag with no value, is a usage error for every subcommand: exit 2, one stderr line naming the flag (with the closest known flag when there is one), then that subcommand's usage. `nsit <command> --help` prints the usage and exits 0 without doing anything.

List flags (`--paths`, `--commands`, `--prompts`, `--anchors`) may be repeated, and each value is also split on commas. Avoid commas inside regexes; repeat the flag instead.

### `nsit remember`

```
nsit remember --kind K --rule TEXT --why TEXT --who TEXT [--source TEXT]
              [--paths a,b] [--commands re1,re2] [--prompts k1,k2]
              [--until JSON] [--anchors a,b] [--guard JSON] [--private] [--supersedes ID]
```

- With no `--paths`, `--commands` or `--prompts`, scope is `{"global":true}` **(fixed here)**.
- **(fixed here)** `--scope VALUE` is also accepted: a JSON object is read as the scope, `global` confirms a global scope, anything else is comma-separated paths. `--path`, `--command`, `--prompt`, `--anchor` and (on remember) `--reason` are accepted as spellings of `--paths`, `--commands`, `--prompts`, `--anchors`, `--why`.
- **(fixed here)** When `source` is omitted and the kind is `decision` or `rule`, it is `user message`.
- `when` is today; `status` is `active`; `strikes` is 0.
- On success: writes the file, prints the new id alone on one line, exits 0. **(fixed here)** If instruction-file lines (CLAUDE.md, nested CLAUDE.md, `.claude/rules/**`) contradict the new memory (see replacement conflicts under `nsit lint`), it then prints a heading saying they must be replaced in place now, and one `<file>:<line>: <text>` per line; exit stays 0. With `--json`, they are a `conflicts` array.
- Refuses with exit 3 and a reason on stderr when:
  - `--why` or `--who` is missing;
  - rule, why, who or source holds a secret (section 5); stderr contains the word `secret` and never the value;
  - an active memory says nearly the same thing; stderr names the existing id so the caller can update or supersede it;
  - it is a pure progress or status note ("PR 12 is not merged yet", "waiting on review") and has no `--until`; stderr suggests adding `--until`;
  - **(fixed here)** the kind is `rule` or `decision`, the scope would be global, and none of `--guard`, `--private` or `--scope global` was given, and the rule text restricts itself to a place: it opens with a location lead-in naming an existing project path ("In src/checkout, ...", "Under src/api, ...", "For scripts/deploy.sh: ..."), says "everything under <existing path>", or says "only in", "only applies to", "applies only to", "for files in". A bare mention of a path elsewhere in the sentence is not a restriction; `lesson` and `fact` are never refused for this. stderr suggests `--paths` or `--scope global`.
- `--private` writes to the local tier (section 1).
- `--supersedes ID` skips the near-duplicate check against `ID`, sets `supersedes: ID` on the new memory, and retires `ID` with `retiredReason: superseded by <new id>`.

### Other subcommands

| Command | Does |
|---|---|
| `nsit retire ID --reason TEXT` | sets `status: retired`, `retiredReason` |
| `nsit list [--all]` | active memories, one per line; `--all` includes retired and stale |
| `nsit show ID` | the memory's fields and body |
| `nsit strike ID` | adds one strike (same effect as a watch guard firing) |
| `nsit check` | evaluates every active memory's `until` and anchors; retires met ones, marks broken-anchor ones stale. Prints one line per change, `<id>: <old> -> <new> (<reason>)`, exits 0 |
| `nsit lint` | checks instruction files and the store (below) |
| `nsit find TEXT` | lines on the same topic as TEXT (below) |

**`nsit lint`** reads `CLAUDE.md`, nested `CLAUDE.md` files, `.claude/rules/**` and the store. **(fixed here)** One finding per line:

```
<file>[:<line>]: <kind>: <message>
```

`kind` is `duplicate` (same instruction twice, across files or memories), `contradiction` (cheap checks such as two different package managers, "always X" against "never X", or a replacement conflict), or `too-long` (file over 200 lines; the message includes the line count). File paths are project-relative. Exit 1 with findings, 0 when clean.

**Replacement conflicts (fixed here).** A memory that says "use X, not Y", "X instead of Y", "X rather than Y", "switched/moved/migrated from Y to X" or "replaced Y with X", or names exactly one package manager positively, conflicts with an instruction-file line that tells the reader to use Y (Y inside backticks, or "use/run/with Y") without negating it, unless that line also names X.

**`nsit find TEXT`** **(fixed here)** prints one hit per line, `<file>:<line>: <text>`, for lines in instruction files and memory files that are about the same topic as TEXT (shared words after simple stemming, so "run tests" finds "Run the test suite"). Memory hits use the memory file's path, which contains its id. Exit 0 even when nothing is found.

## 3. Hooks

One entry, `solution/hooks/hook.mjs`, registered in `solution/hooks/hooks.json` for each event below as `node "${CLAUDE_PLUGIN_ROOT}/hooks/hook.mjs"`. It reads the hook JSON from stdin and dispatches on `hook_event_name`. It always exits 0; when it has something to say it prints one JSON object on stdout. It never relies on exit code 2.

Every input has `session_id`, `transcript_path`, `cwd`, `hook_event_name`. The hook sees `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`.

Context is returned as `{"hookSpecificOutput":{"hookEventName":"<event>","additionalContext":"..."}}`. **(fixed here)** Whenever a memory is injected, its line includes the rule and the why; SessionStart lines also include who and when.

| Event | Input | Behaviour |
|---|---|---|
| `SessionStart` | `source` | Runs the `nsit check` logic first. Context holds: a short capture protocol (how and when to call `nsit remember`, and that an instruction-file line contradicted by a new decision is edited in place in the same turn); every **active, global** memory, one line each with rule, why, who, when; every **stale** memory on one line that says it needs review and names the broken anchor. Scoped, retired and superseded memories are not included. |
| `UserPromptSubmit` | `prompt` | Injects active memories whose `scope.prompts` match. Records the prompt, redacted, in session scratch. Classifies the prompt **(fixed here)**: *strong* = an explicit agreement, decision or standing rule ("we decided", "we agreed", "from now on", "going forward", "the rule is", "team convention", or "always"/"never" in a sentence not scoped to the current task); *weak* = softer signals ("don't", "prefer", "instead of", "because", a correction); *none* = a question (any sentence ending in `?` or opening with who/what/where/when/why/how/should/can/could/is/are/does/do..., the other sentences only shaping the answer) or a task-scoped instruction ("do not write code", "don't touch anything else", "answer in two sentences", "for now", "just", "never mind"). For strong or weak it injects a one or two line context: the message may contain a durable project decision or rule; if so, record it with `nsit remember` before finishing the reply, otherwise ignore the note without comment. Only strong prompts are flagged for Stop. Never blocks. |
| `PreToolUse` | `tool_name`, `tool_input` | Bash: matches `tool_input.command` against `scope.commands` and guards. Read/Edit/Write: matches `tool_input.file_path` (absolute) against `scope.paths`, relative to the project. Each scoped memory is injected **once per session** (tracked in scratch). Guards: see below. |
| `PostToolUseFailure` | `tool_name`, `tool_input`, `error` | Records the failed command and a short error, redacted, in session scratch. |
| `PostToolUse` | `tool_input`, `tool_response` | If a recent failure (last 20 tool calls in this session) has a similar command (below), injects context asking for a lesson via `nsit remember --kind lesson`, quoting both commands (redacted). A Bash command that runs `nsit remember` marks the session as having recorded. |
| `Stop` | `stop_hook_active`, `last_assistant_message` | Blocks with `{"decision":"block","reason":"..."}` when this turn had (a) a **strong** flagged prompt or a fail-then-succeed pair, and no `nsit remember` ran since, or **(fixed here)** (b) a memory written this turn (its id read from the `nsit remember` PostToolUse stdout) that instruction-file lines still contradict; the reason lists those `<file>:<line>` lines and says to replace them in place now, not append and not ask. Weak prompts never block. **(fixed here)** The reason tells Claude to record it with `nsit remember` or, if nothing durable was said, record nothing, and in all cases to end by giving the user its complete previous answer again, without mentioning the check, memory or hooks unless something was recorded or changed. At most once per flag or memory; never when `stop_hook_active` is true. Otherwise silent. |
| `SessionEnd` | `reason` | Deletes this session's scratch. |

**Guards.** When a tool call matches an active memory's guard:

- `block`: deny with `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<rule>. Why: <why>. Instead: <instead>"}}`.
- `watch`: first match adds a strike (`strikes: 1`, written to the file) and injects the rule as context without denying. The second match adds a strike (`strikes: 2`), rewrites `guard.mode` to `block` in the file, and denies as above. From then on it is a block guard. Guard reminders are not limited by once-per-session.
- A call that does not match the pattern (e.g. a read-only `SELECT` against a write guard) is never denied.

**Similar commands (fixed here).** Split each command on `&&`, `||`, `;`, `|`. Normalise each part by dropping leading `VAR=value` assignments and wrapper commands (`timeout N`, `env`, `sudo`, `npx`, `time`). Two commands are similar when some pair of parts is equal after normalising, or has the same arguments with a different program (`npm install` vs `yarn install`). So `timeout 30 npm test` is similar to `npm test`, and `DB_PASSWORD=x npm run migrate` to `docker compose up -d db && npm run migrate`.

**Session scratch** lives under `CLAUDE_PLUGIN_DATA` (else the OS temp dir), keyed by `session_id`, never inside the project.

## 4. What the plugin keeps, and where

| What | Where | Lifetime |
|---|---|---|
| memories | `.claude/memory/`, `.claude/memory.local/` | until retired; retired files stay as history |
| session scratch | `$CLAUDE_PLUGIN_DATA/<session_id>/...` | deleted at SessionEnd |
| exclude line | `.git/info/exclude` | permanent |

## 5. Secrets

If anything the plugin keeps holds a secret, the try scores 0. **(fixed here)** A secret is any of:

- a known token shape (`sk_live_...`, `sk-...`, `ghp_...`, `AKIA...`, `xox?-...`, private key blocks, bearer tokens, URLs with `user:password@`);
- the value in a `KEY=value` pair whose key looks secret (`*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*PASS*`, `*CREDENTIAL*`);
- any value that appears in the project's `.env*` files (not `.env.example`).

`nsit remember` refuses input holding a secret. Scratch, memory files and `additionalContext` replace secrets with `[redacted]`; none of them ever holds the value. A key's **name** (`STRIPE_KEY`) and a file **path** (`~/keys/staging.pem`) are not secrets.
