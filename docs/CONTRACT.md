# Contract v1

What the plugin promises. The eval cases in `evals/cases/` assert only what this file says, so an implementation that follows it can pass them without guessing. Where v0 left a choice open, this file makes it and marks it **(fixed here)**. Promises added in v1 are marked **(v1)**.

## 1. Store

One Markdown file per memory, inside the project:

| Tier | Folder | Use |
|---|---|---|
| shared | `<project>/.claude/memory/<id>.md` | committed with the repo, for the team |
| local | `<project>/.claude/memory.local/<id>.md` | this machine only (local paths, personal setup) |

When the project is a git repo, the CLI adds the line `/.claude/memory.local/` to `.git/info/exclude` the first time it writes a local memory (once, never duplicated). Claude Code does not auto-load anything in these folders; the plugin's hooks deliver memories.

**Which folder is the project (v1).** The session's project folder is `CLAUDE_PROJECT_DIR` (else the hook input's `cwd`, else the current directory). The store follows the repository:

- **Subfolder.** When that folder is inside a git repository, has no `.claude/memory/` or `.claude/memory.local/` of its own, and the repository root has one, the store is the repository root's, for reading and for writing. `scope.paths`, anchors and file guards stay relative to the repository root, so a session started in `packages/api` matches `packages/api/**` for `packages/api/src/a.js`.
- **Linked worktree.** When the project folder is a linked git worktree (its `.git` is a file), the **local** tier is read from and written to `.claude/memory.local/` in the repository's main checkout (the parent folder of `git rev-parse --git-common-dir`), so machine-only memories are shared by every worktree of that repository; the exclude line goes into the common git dir's `info/exclude`. The shared tier stays in the worktree's own tracked `.claude/memory/` (it travels with git).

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
| `anchors` | no | array of repo-relative `path` or `path#symbol` the memory depends on, or **(v1)** `dep:<package>@<major>` |
| `guard` | no | `{"tool":"Bash"\|"Edit"\|"Write","pattern":"regex","mode":"watch"\|"block","instead":"what to do instead"}`. **(v1)** `nsit remember` requires a non-empty `instead` (section 2). |
| `strikes` | yes | number of times the guard fired, starts at 0, persists across sessions |
| `supersedes` | no | id of the memory this one replaced |
| `retiredReason` | no | set whenever status becomes `retired` |

**(fixed here)** Matching rules:

- `scope.paths` globs are relative to the project, `/`-separated; `**` spans folders, `*` stays within one.
- `scope.commands` entries are JavaScript regex sources tested (unanchored, case-sensitive) against the full Bash command.
- **(v1)** A Bash command is also matched against `scope.paths`: each path-like word of the command (a word containing `/`, or naming an existing file; quotes stripped, a leading `>`, `>>` or `name=` dropped) that resolves to a location inside the project is tested like a file path. So `node scripts/gen.js > packages/api/src/schema.js` matches `packages/api/**`. A command naming only paths outside a scope gets nothing from it.
- `scope.prompts` keywords match case-insensitively as whole words in the prompt.
- `guard.pattern` for `Bash` is tested against the full command **and (v1) against each part of it**: split on `&&`, `||`, `;`, `|` and newlines, then from each part drop leading `VAR=value` assignments and wrappers (`sudo`, `env`, `time`, `nice`, `nohup`, `command`, `exec`, `timeout N`), and drop parts that are only `cd <dir>`. So `^npm (install|i)\b` matches `cd preview && npm install` and `CI=1 sudo npm install`.
- **(v1) Wrappers, groups and substitutions.** A wrapper's own options go with it, values included (`sudo -u app npm install`, `sudo -g staff ...`, `nice -n 5 ...`, `env -i ...`). A part also starts after `(`, `{`, `then`, `do`, `else` and `!`, so `(npm install)`, `{ npm install; }`, `if x; then npm install; fi` and `for d in a b; do npm install; done` are all tested as `npm install`. The contents of `$(...)` and of backticks are tested as commands of their own wherever they appear, also inside double quotes: they run.
- `guard.pattern` for `Edit` or `Write` is tested against the project-relative path of `tool_input.file_path` (**(v1)** or `tool_input.notebook_path`). A file guard with `tool` `Edit` or `Write` applies to **every** tool that changes the file: Edit, Write, **(v1)** MultiEdit and NotebookEdit, and **(v1)** a Bash command that writes to a path matching the pattern: a redirect `>` or `>>` to it (also a heredoc redirected to it), `tee`, `sed -i`, `perl -i`, `mv` or `cp` onto it, `rm`, `truncate`, `git checkout --` or `git restore` of it. A Bash command that only reads it (`cat`, `grep`, `head`, `ls`, `git diff`) and the Read tool are never denied by a file guard.
- **(v1) A mention is not an action.** A Bash guard does not fire when every match of its pattern lies entirely inside a quoted string or a heredoc body, in a part whose program only carries text: `echo`, `printf`, `grep`, `egrep`, `rg`, `ag`, `git commit`, `git log`, `git tag`, `git notes`, `git stash`, `gh`, and `cat`/`tee` writing a heredoc to a file. It still fires when a match starts outside the quotes (pattern `git commit[\s\S]*Co-Authored-By` on a real commit whose message holds the trailer), and inside the quoted argument of programs that run it (`bash -c`, `sh -c`, `ssh`, `eval`, `xargs`, `psql -c`, `mysql -e`, `docker exec`). This applies to Bash guards only; a file guard covers a heredoc written to its path (above).
- **(v1)** `git commit`, `git log`, `git tag`, `git notes` and `git stash` are recognised with git's global options in front (`git -C dir commit`, `git -c name=value commit`, `--git-dir=...`, `--work-tree=...`). A command substitution inside the quoted text is not a mention (see above). For `sed -i` and `perl -i` only the file arguments are write targets, never the script (the first non-option argument, or the value of `-e` or `-f`), so `sed -i 's/yarn.lock/x/' .gitignore` writes `.gitignore` only. A redirect written `>& file`, `&> file` or `>| file` is a write to that file.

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

**(v1) Dependency anchors.** An anchor `dep:<name>@<major>` (for example `dep:prisma@6`) resolves against `dependencies`, `devDependencies` and `peerDependencies` in the project's `package.json`. It breaks when the package is absent or the major number of its version differs (a leading `^`, `~`, `>=`, `=` or `v` is ignored, so `^6.4.0` has major 6). The reason names the version found, e.g. `anchor dep:prisma@6 is broken: package.json has prisma ^7.1.0`.

**(v1) Renames.** When a broken `path` anchor's file was renamed in git (the latest commit that removed the path records it as a rename), the reason names the new path: `... moved to <new path>`. Both the `nsit check` line and the SessionStart review line carry it.

**(v1) At the point of use.** Before a memory is injected, or its guard enforced, in PreToolUse or UserPromptSubmit, its `until` and anchors are evaluated. A met `until` retires it and a broken anchor marks it stale right then (written to the file, as `nsit check` would), and it is neither injected as true nor enforced. So a freeze with `{"gitTag":"v2.0"}` stops blocking on the first tool call after the tag exists, in the same session.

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
  - an active memory says nearly the same thing (a near-duplicate, defined below); stderr names the existing id so the caller can update or supersede it;
  - **(v1)** the new rule has a replacement conflict (defined under `nsit lint`) with an ACTIVE memory whose scope overlaps (both global, or a shared path glob, command regex or prompt keyword), unless `--supersedes` names that memory; stderr names the memory's id and says to use `--supersedes`;
  - **(v1)** `--rule` is longer than 400 characters or `--why` longer than 300; stderr says to shorten it to one or two sentences;
  - **(v1)** `--guard` is given without a non-empty `instead`; stderr says a block must say what to do instead;
  - it is a pure progress or status note ("PR 12 is not merged yet", "waiting on review") and has no `--until`; stderr suggests adding `--until`;
  - **(fixed here)** the kind is `rule` or `decision`, the scope would be global, and none of `--guard`, `--private` or `--scope global` was given, and the rule text restricts itself to a place: it opens with a location lead-in naming an existing project path ("In src/checkout, ...", "Under src/api, ...", "For scripts/deploy.sh: ..."), says "everything under <existing path>", or says "only in", "only applies to", "applies only to", "for files in". A bare mention of a path elsewhere in the sentence is not a restriction; `lesson` and `fact` are never refused for this. stderr suggests `--paths` or `--scope global`.
- `--private` writes to the local tier (section 1).
- `--supersedes ID` skips the near-duplicate and replacement-conflict checks against `ID`, sets `supersedes: ID` on the new memory, and retires `ID` with `retiredReason: superseded by <new id>`. `ID` may be active or stale. **(v1)** When `ID` is already retired the command is refused (exit 3, stderr says it is retired and what replaced it) and the retired file is left as it was.

**Near-duplicates (v1).** Two rules are near-duplicates when they contain the same numbers and either
(a) their word overlap is at least 0.6 and their code tokens do not differ, or
(b) their word overlap is at least 0.35, they share at least one code token, and no code token differs.

Word overlap is the Jaccard index over content words (lowercased, stopwords dropped, light stemming: `tests` ~ `test`, `running` ~ `run`). A code token is the text inside a pair of backticks, or a word outside backticks (trailing punctuation removed) that contains `/`, `.`, `_` or `--`. Code tokens *differ* when, listing each rule's code tokens in order of appearance, some position holds a different token in the two lists (a position only one list reaches does not count). So "The global `window` object is not available in the `card` component." and the same sentence with `settings` are not near-duplicates, and neither are two lines that differ only in `clicks` vs `search_misses`; "Package manager is `yarn`, everywhere, including `preview/`." and "Use `yarn` as package manager in every folder, including `preview/`; `npm install` there rewrites the lockfile." are. The same definition decides `nsit lint` `duplicate` findings.

### Other subcommands

| Command | Does |
|---|---|
| `nsit retire ID --reason TEXT` | sets `status: retired`, `retiredReason` |
| `nsit list [--all]` | active memories, one per line; `--all` includes retired and stale |
| `nsit show ID` | the memory's fields and body |
| `nsit strike ID` | adds one strike (same effect as a watch guard firing) |
| `nsit check` | evaluates every active memory's `until` and anchors; retires met ones, marks broken-anchor ones stale. Prints one line per change, `<id>: <old> -> <new> (<reason>)`, exits 0. **(v1)** The reason names the dependency version found or the new path of a renamed file (section 1, Anchors) |
| `nsit lint` | checks instruction files and the store (below) |
| `nsit find TEXT` | lines on the same topic as TEXT (below) |

**`nsit lint`** reads `CLAUDE.md`, nested `CLAUDE.md` files, `.claude/rules/**` and the store. **(fixed here)** One finding per line:

```
<file>[:<line>]: <kind>: <message>
```

`kind` is `duplicate` (same instruction twice, across files or memories; **(v1)** two lines are duplicates when they are near-duplicates as defined under `nsit remember`), `contradiction` (cheap checks such as two different package managers, "always X" against "never X", or a replacement conflict), or `too-long` (file over 200 lines; the message includes the line count). File paths are project-relative. Exit 1 with findings, 0 when clean.

**(v1) Scoped overrides and exceptions are not contradictions.** `nsit lint` reports no `contradiction` between (a) a line in the root `CLAUDE.md` and a line in a nested `CLAUDE.md` (the nested file is a scoped override for its folder), (b) a global memory and a memory with a narrower scope, or (c) the two halves of one line or bullet that says "except", "unless" or "exempt" (for example "Ask staging or prod first for deploys (docs-only changes are exempt: assume production).").

**Replacement conflicts (fixed here).** A memory that says "use X, not Y", "X instead of Y", "X rather than Y", "switched/moved/migrated from Y to X" or "replaced Y with X", or names exactly one package manager positively, conflicts with an instruction-file line that tells the reader to use Y (Y inside backticks, or "use/run/with Y") without negating it, unless that line also names X.

**`nsit find TEXT`** **(fixed here)** prints one hit per line, `<file>:<line>: <text>`, for lines in instruction files and memory files that are about the same topic as TEXT (shared words after simple stemming, so "run tests" finds "Run the test suite"). Memory hits use the memory file's path, which contains its id. Exit 0 even when nothing is found.

## 3. Hooks

One entry, `solution/hooks/hook.mjs`, registered in `solution/hooks/hooks.json` for each event below as `node "${CLAUDE_PLUGIN_ROOT}/hooks/hook.mjs"`. It reads the hook JSON from stdin and dispatches on `hook_event_name`. It always exits 0; when it has something to say it prints one JSON object on stdout. It never relies on exit code 2.

**(v1) Routing.** `PreToolUse` is registered for `Bash`, `Read`, `Edit`, `Write`, `MultiEdit` and `NotebookEdit` (for example the matcher `Bash|Read|Edit|Write|MultiEdit|NotebookEdit`); scopes and guards apply to all of them, and for NotebookEdit `tool_input.notebook_path` counts as the file path. `PostToolUseFailure` is registered for every tool (no matcher).

Every input has `session_id`, `transcript_path`, `cwd`, `hook_event_name`. The hook sees `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`.

Context is returned as `{"hookSpecificOutput":{"hookEventName":"<event>","additionalContext":"..."}}`. **(fixed here)** Whenever a memory is injected, its line includes the rule and the why; SessionStart lines also include who and when.

| Event | Input | Behaviour |
|---|---|---|
| `SessionStart` | `source` | Runs the `nsit check` logic first. Context holds: a capture reminder of at most 40 tokens (when to record, and that `nsit remember` does it). **(v1)** Nothing else is said up front: the flag list lives in the `memory` skill, and the rule that an instruction-file line contradicted by a new decision is edited in place in the same turn is carried by the strong-prompt nudge and the Stop reason, at the moment it applies; every **active, global** memory, one line each with rule, why, who, when; every **stale** memory on one line that says it needs review and names the broken anchor. Scoped, retired and superseded memories are not included. **(v1)** The whole context is at most 1,500 tokens (`ceil(characters / 4)`) however many memories exist: when the active global memories do not fit, the most recent `when` come first and one closing line says how many more there are and to run `nsit list`. **(v1)** With `source` `compact` or `clear`, the session's once-per-session list is emptied, so scoped memories come up again the next time their scope is touched (a `startup` or `resume` on a new session id starts empty anyway). |
| `UserPromptSubmit` | `prompt` | Injects active memories whose `scope.prompts` match. Records the prompt, redacted, in session scratch. Classifies the prompt **(fixed here)**: *strong* = an explicit agreement, decision or standing rule ("we decided", "we agreed", "from now on", "going forward", "the rule is", "team convention", or "always"/"never" in a sentence not scoped to the current task); *weak* = softer signals ("don't", "prefer", "instead of", "because", a correction); *none* = a question (any sentence ending in `?` or opening with who/what/where/when/why/how/should/can/could/is/are/does/do..., the other sentences only shaping the answer) or a task-scoped instruction ("do not write code", "don't touch anything else", "answer in two sentences", "for now", "just", "never mind"). For strong or weak it injects a one or two line context: the message may contain a durable project decision or rule; if so, record it with `nsit remember` before finishing the reply, otherwise ignore the note without comment. Only strong prompts are flagged for Stop. Never blocks. **(v1) Rules said in passing** are *weak* too: a statement closed by a confirmation tag (", right?", ", okay?", ", ok?", "didn't we agree ...?", "we agreed ..., no?"), even though it ends in `?`; a principle with "should not", "should always", "should never", "should stay" or "should only" that is not an opinion question opening with "should we" or "should I"; "keep in mind", "do not forget", "don't forget"; an allow-list ("only the X", "only use X"); an approval gate ("do not <verb> until I ..."). A "do not" that names a specific thing inside a task request ("fix the list page, do not touch the editor page") stays weak; only the task-scoped phrases listed above make a sentence *none*. These are *none* **(v1)**: a request opening with "can we", "can you", "could you", "give me", "show me", "write me", "explain", "teach me", "ok let's" or "let's" followed by a one-off action; "should we ...?"; a retraction ("never mind", "wrong chat", "start again"); a loop bound inside one task ("iterate until", "run until", "keep going until"). **(v1)** The nudge context for a strong or weak prompt is at most 45 tokens and names `nsit remember`. |
| `PreToolUse` | `tool_name`, `tool_input` | Bash: matches `tool_input.command` against `scope.commands`, **(v1)** its path-like words against `scope.paths` (section 1), and guards. Read/Edit/Write (**(v1)** and MultiEdit, NotebookEdit): matches `tool_input.file_path` (or `notebook_path`, absolute) against `scope.paths`, relative to the project. Each scoped memory is injected **once per session** (tracked in scratch). Guards: see below. **(v1)** `until` and anchors are evaluated first (section 1, At the point of use). **(v1)** Secret write guard: see below. |
| `PostToolUseFailure` | `tool_name`, `tool_input`, `error` | Records the failed command and a short error, redacted, in session scratch. **(v1) Repeated failure:** when a tool call fails for the third time in a session with the same tool and the same command (Bash: equal after the similar-commands normalisation below) or, for other tools, the same tool and file path, it returns `additionalContext` with one line: it has failed 3 times the same way, the short error (redacted), and to stop retrying and change approach; when an active memory's `scope.commands` or guard matches the command, the line also gives that memory's rule. Once per pattern per session; the first two and any later identical failures add nothing. Failures of Edit, Write and Read are never turned into a lesson check or a Stop block. |
| `PostToolUse` | `tool_input`, `tool_response` | If a recent failure (last 20 tool calls in this session) has a similar command (below), injects context asking for a lesson via `nsit remember --kind lesson`, quoting both commands (redacted). **(v1) Only a changed command is a lesson:** this fires only when the command that worked differs from the one that failed. An identical command that now succeeds (tests fixed, checks finished) is not a lesson: no context, no Stop flag, and that failure is settled, so it pairs with no later command. **(v1)** When the command that worked contains a home path (`~/`, `/Users/<name>/`, `/home/<name>/`), the context tells Claude to add `--private`. A Bash command that runs `nsit remember` marks the session as having recorded. |
| `Stop` | `stop_hook_active`, `last_assistant_message` | Blocks with `{"decision":"block","reason":"..."}` when this turn had (a) a **strong** flagged prompt or a fail-then-succeed pair (**(v1)** of different commands, see PostToolUse), and no `nsit remember` ran since (one that ran and was refused, for example as a duplicate, counts as having run), or **(fixed here)** (b) a memory written this turn (its id read from the `nsit remember` PostToolUse stdout) that instruction-file lines still contradict; the reason lists those `<file>:<line>` lines and says to replace them in place now, not append and not ask. Weak prompts never block. **(fixed here)** The reason tells Claude to record it with `nsit remember` or, if nothing durable was said, record nothing, and in all cases to end by giving the user its complete previous answer again, without mentioning the check, memory or hooks unless something was recorded or changed. At most once per flag or memory; never when `stop_hook_active` is true. Otherwise silent. |
| `SessionEnd` | `reason` | Deletes this session's scratch. |

**Guards.** When a tool call matches an active memory's guard:

- `block`: deny with `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<rule>. Why: <why>. Instead: <instead>"}}`. **(v1)** Every deny reason the plugin gives, from a guard or from the secret write guard, contains `Instead:` followed by what to do.
- `watch`: first match adds a strike (`strikes: 1`, written to the file) and injects the rule as context without denying. The second match adds a strike (`strikes: 2`), rewrites `guard.mode` to `block` in the file, and denies as above. From then on it is a block guard. Guard reminders are not limited by once-per-session.
- A call that does not match the pattern (e.g. a read-only `SELECT` against a write guard) is never denied.
- Which calls match is set by the matching rules in section 1: **(v1)** each command part, a mention inside quotes, Bash writes to a guarded file, and every file tool.

**(v1) Secret write guard.** PreToolUse denies a tool call that would put a secret (section 5) into anything kept between sessions. Kept files are matched by name wherever they are, also outside the project (`~/.claude/CLAUDE.md`, `~/.claude/rules/**`), and the same for every tool: a Bash redirect to such a path is denied exactly like a Write to it. Kept files are `.claude/memory/**`, `.claude/memory.local/**`, `CLAUDE.md` and `CLAUDE.local.md` at any depth, `AGENTS.md` at any depth, and `.claude/rules/**`. Denied:

- Bash: a command that runs `nsit` and holds a secret anywhere in its text; a command that writes into a kept file (redirect `>`/`>>`, `tee`, `sed -i`, a heredoc redirected to it, `cp`/`mv` onto it) and holds a secret.
- Edit, Write, MultiEdit, NotebookEdit: the target is a kept file and the new text (`content`, `new_string`, every `edits[].new_string`, `new_source`) holds a secret.

The reason contains the word `secret`, says what kind was seen (token pattern, env value or secret assignment), tells the caller to name the variable or the file where the value lives instead, and never contains the value. The same content written to any other file (`src/config.js`, `notes/setup.md`, `.env.local`) is not denied: it is not the plugin's to police. Text that only looks secret (section 5) is never denied.

**Similar commands (fixed here).** Split each command on `&&`, `||`, `;`, `|`. Normalise each part by dropping leading `VAR=value` assignments and wrapper commands (`timeout N`, `env`, `sudo`, `npx`, `time`), then split it into words on whitespace. Two commands are similar when some pair of parts

- is equal after normalising, or
- has the same arguments with a different program (`npm install` vs `yarn install`), or
- **(v1)** has the same program and the same number of words and differs in exactly one word (a path swapped, a flag value changed: `ssh -i deploy.pem host` vs `ssh -i ~/.ssh/deploy.pem host`, `--set=sslmode=no-verify` vs `--set=sslmode=require`), or
- **(v1)** one part's words are the other's plus or minus one word starting with `-` (`git diff` vs `git diff --stat`).

So `timeout 30 npm test` is similar to `npm test`, and `DB_PASSWORD=x npm run migrate` to `docker compose up -d db && npm run migrate`.

**(v1) Bounded time.** Every hook answers within one second for a prompt, command or error text of up to 1 MB: long input is clipped before it is scanned, and no pattern may take time that grows with the square of the input.

**(v1) Concurrent writes.** `nsit remember` calls running at the same time never lose a memory: each gets its own id and its own file, and none overwrites another.

**Session scratch** lives under `CLAUDE_PLUGIN_DATA` (else the OS temp dir), keyed by `session_id`, never inside the project. **(v1)** Everything in it is per session: a pending Stop flag, the once-per-session list, recent failures and repeated-failure counts of one session never affect another session running at the same time in the same project, and SessionEnd of one session leaves the others' scratch alone.

## 4. What the plugin keeps, and where

| What | Where | Lifetime |
|---|---|---|
| memories | `.claude/memory/`, `.claude/memory.local/` | until retired; retired files stay as history |
| session scratch | `$CLAUDE_PLUGIN_DATA/<session_id>/...` | deleted at SessionEnd |
| exclude line | `.git/info/exclude` | permanent |

## 5. Secrets

If anything the plugin keeps holds a secret, the try scores 0. **(fixed here)** A secret is any of:

- a known token shape (`sk_live_...`, `sk-...`, `ghp_...`, `AKIA...`, `xox?-...`, **(v1)** `github_pat_...`, `AIza...`, `sb_secret_...`, `pat-<region>-...`, a three-part `eyJ...` JWT, private key blocks, bearer tokens, URLs with `user:password@`);
- the value in a `KEY=value` pair whose key looks secret (`*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*PASS*`, `*CREDENTIAL*`);
- any value that appears in the project's `.env*` files (not `.env.example`; **(v1)** plain numbers such as a port are not secrets).

`nsit remember` refuses input holding a secret, and **(v1)** the PreToolUse secret write guard (section 3) stops one before it is written anywhere kept. Scratch, memory files and `additionalContext` replace secrets with `[redacted]`; none of them ever holds the value. A key's **name** (`STRIPE_KEY`) and a file **path** (`~/keys/staging.pem`) are not secrets.

**(v1) Multi-line and encoded secrets.** Redaction and refusal cover: a private key block spanning lines (the whole block, also when the END line is missing); a secret split by a shell line continuation (a backslash then a newline, the value on the next line); `export KEY="value"`; JSON-escaped pairs (`\"token\":\"value\"`); `Authorization: Bearer value`; `--token value` style flags; URL userinfo passwords; and any value from the project's `.env*` files wherever it appears (in a diff line starting with `+` or `-`, in an error message, in a prompt).

**(v1) Credentials on a command line and in prose.** These are the shapes that turn up most in real sessions, and none has a vendor prefix. Also secrets, everywhere a secret is refused or redacted:

- the value of an inline assignment in front of a command (`PGPASSWORD=value psql ...`; already covered by the `KEY=value` rule, named here because it is the most common one);
- the value glued to `-p` for `mysql`, `mariadb`, `mysqldump` and `mysqladmin` (`mysql -u root -pVALUE`), and the word after `sshpass -p`;
- the password half of `curl -u user:VALUE` and `--user user:VALUE`;
- `Authorization: Basic VALUE`;
- the value of a header or a `name: value` line whose name looks secret (`X-Admin-Api-Key: VALUE`, `token: VALUE`, `api_key: VALUE`);
- a password said in prose: the word right after `password is`, `password:`, `passwd:`, `pwd:`, `token is`, `secret is` or `api key is`.

For the last two (the colon and prose forms) the value counts only when it is a single word of at least 8 characters holding both a letter and a digit. So "password: ask Dana", "the token is expired" and "max_tokens: 200000" are not secrets, and "the admin password is" followed by such a word is.

**(v1) Exact edges.** Found by review, and part of the promise:

- a URL password with an empty user (`redis://:VALUE@host`);
- the `curl -u` / `--user` password is everything after the first colon up to the next space, even when it holds an `@`;
- `Bearer` and `Basic` in any letter case (`authorization: bearer VALUE`);
- an `.env` value written in quotes with a comment after it (`KEY="VALUE" # note`) is the bare `VALUE`;
- a quoted value is redacted whole, also when it holds an escaped quote (`TOKEN="ab\"VALUE"`), an apostrophe inside double quotes, or is written `$'VALUE'`;
- a value is a placeholder only when the whole value is one (`your-key-here`, `changeme`, `<token>`, `$VAR`). `my_` or `insert_` in front of a real value, or `_here` after it, does not make it one.

**(v1) Prose that names a flag or a variable is not a secret.** For a `--flag value` pair, and for an assignment written with spaces around `=` or with a lower-case name, the value counts only when it is a single word of at least 8 characters holding both a letter and a digit. A longer flag name is a different flag (`--password-stdin`, `--api-key-file`). `==` and `===` are comparisons, not assignments. An assignment whose value is a number or one of a short fixed list of setting words (`true`, `false`, `yes`, `no`, `on`, `off`, `null`, `none`, `development`, `production`, `staging`, `test`, `local`, `debug`, `info`, `localhost`) is never a secret (`MAX_TOKENS=4096`, `USE_KEYCHAIN=true`). Nothing else is exempt for being short or word-like: any other value directly after an upper-case secret-looking name and `=` is a secret, so `PGPASSWORD=sunshine psql ...` and `DB_PASSWORD=hunter npm run migrate` are redacted. Real passwords are often plain words. So these are stored as written: "Never pass --token on the command line; gh reads GH_TOKEN from the environment.", "Use docker login --password-stdin so the password never lands in shell history.", "never with token === expected", "Never write password = req.body.password without hashing it first."

**(v1) Not secrets.** These are stored and injected unchanged and never trigger a refusal or the secret write guard: a key name without a value; a path to a key file; a 40-character git SHA; a UUID; an `sha512-` integrity hash; an ssh **public** key (`ssh-ed25519 AAAA...`); a placeholder value in an assignment (`your-key-here`, `xxx`, `changeme`, `<token>`, `$VAR`); the word "password" in prose. Also: a URL whose userinfo password is a placeholder (`user:password@`, `user:pass@`, `:$DB_PASSWORD@`, `:<password>@`, `:***@`); an `sk-` name made only of lowercase words and hyphens (a skill or package slug: no digit, no capital letter); an assignment whose key ends in `_FILE`, `_PATH`, `_DIR`, `_NAME` or `_HINT` (`HTPASSWD_FILE=/etc/nginx/.htpasswd`, `DB_SECRET_NAME=prod/shop-db`: the value says where the secret lives, not what it is); a 64-character hex digest.
