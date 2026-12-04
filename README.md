# never-say-it-twice

A Claude Code plugin that gives a project a memory. You say a rule once. The plugin keeps it with who said it, when and why, brings it back only where it applies, retires it when it stops being true, and blocks the action when a rule keeps getting broken.

It is plain Node.js with no dependencies and makes no network calls.

## What it does

| Job | What happens |
|---|---|
| 1. Keep decisions | When you state a lasting rule or decision, Claude records it with `nsit remember`: the rule, why, who and when. If Claude tries to end the turn without recording a clear decision, the Stop hook holds the turn once and asks for it. The next session starts with the active project-wide memories. |
| 2. Expire rules | A memory can carry an end condition (a date, a git tag, a merged branch, a file appearing or disappearing) and anchors (a file, a symbol in a file, a dependency major version). A met condition retires the memory. A broken anchor marks it stale and says why, including where a renamed file went. This is checked at session start and again right before a memory is used, so a release freeze stops blocking on the first tool call after the tag exists. |
| 3. Apply in scope | A memory can be scoped to path globs, command patterns or prompt keywords. It is injected once per session, at the first tool call or prompt that matches, and never for a sibling folder. A Bash command that names a scoped path counts too. In a monorepo subfolder or a git worktree the store of the repository is used. |
| 4. Learn from errors | When a command fails and a changed command then works (a different program, a different flag, a corrected path), Claude is asked to record the difference as a lesson. Rerunning the same command after fixing the code is not a lesson. The third identical failure in a session gets one line telling Claude to stop retrying. |
| 5. Clean up | `nsit remember` refuses a near duplicate and a rule that contradicts an active memory, and names the existing one so it can be superseded. `nsit lint` reports duplicates, contradictions and oversized instruction files across `CLAUDE.md`, `.claude/rules/` and the memories. Session start stays under 1,500 tokens however many memories exist. |
| 6. Enforce | A memory can carry a guard: a pattern for Bash commands or file paths. In `watch` mode the first hit warns and counts a strike, the second hit blocks, and from then on the guard always blocks. In `block` mode it blocks from the first hit. Every block says what to do instead. Guards see each part of a chained or wrapped command and every file tool, and they ignore a pattern that only appears as quoted text in an `echo` or a commit message. |

## Install

It needs Claude Code and Node.js on the `PATH`. It was built and tested on Node 22 and uses only built-in modules.

From this repository's marketplace, inside Claude Code:

```
/plugin marketplace add nikashio/Proxify-Hackathon
/plugin install never-say-it-twice@never-say-it-twice
```

Or load it straight from a clone, without installing:

```bash
claude --plugin-dir /full/path/to/this-repo/solution
```

`./try-plugin <project folder>` does the same with your personal setup left out, which is the closest to how a new user gets it.

There is nothing to configure. The plugin adds a `memory` skill, a `nsit` command for Claude to call, and hooks on SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop and SessionEnd.

## What it writes, and where

| Path | What | Committed? |
|---|---|---|
| `<project>/.claude/memory/<id>.md` | One Markdown file per shared memory: flat frontmatter (`kind`, `status`, `who`, `when`, `why`, `scope`, optional `until`, `anchors`, `guard`, `strikes`, `supersedes`) and the rule in one or two sentences. | Yes, it is meant to travel with the repo. |
| `<project>/.claude/memory.local/<id>.md` | Same format, for machine-only facts such as local paths (`nsit remember --private`). In a git worktree this folder lives in the main checkout so every worktree shares it. | No. |
| `.git/info/exclude` | One line, `/.claude/memory.local/`, added once when the first local memory is written. | No. |
| `CLAUDE_PLUGIN_DATA/<session id>/state.json` | Per-session scratch: which memories were already shown, recent failed commands (redacted), pending checks. Removed at SessionEnd. Falls back to the OS temp folder. | Never inside the project. |

The plugin changes a memory file when its status changes (retired, stale), when a guard counts a strike, and when a memory is superseded. It never edits your `CLAUDE.md` or rules files itself. When a new decision contradicts a line there, it tells Claude which `file:line` to replace, and Claude makes the edit in the same turn.

A memory file looks like this:

```markdown
---
id: thin-api-handlers
kind: decision
status: active
who: Dana (team agreement)
when: 2026-11-20
why: A fat handler hid a double-charge bug in checkout
scope: {"paths":["src/api/**"]}
strikes: 0
---
Keep API handlers thin: no business logic in route handlers, put it in services.
Why: A fat handler hid a double-charge bug in checkout.
```

## Secrets

Nothing the plugin keeps or injects may hold a secret.

- `nsit remember` refuses a rule that holds one, and a PreToolUse guard denies any tool call that would write one into a memory, `CLAUDE.md`, `AGENTS.md` or `.claude/rules/`. The denial says to name the variable or file instead.
- Prompts and failed commands are redacted before they reach session scratch or Claude's context.
- Covered shapes: vendor token prefixes, JWTs, private key blocks, bearer and basic auth headers, URLs with a password, `KEY=value` pairs with a secret-looking key, any value from the project's `.env*` files, and the forms with no prefix at all: `PGPASSWORD=... psql`, `mysql -p`, `sshpass -p`, `curl -u`, custom key headers, and "the password is ..." in a sentence. Values split by a shell line continuation or escaped inside JSON are found too.
- Kept as written, because they are not secrets: a key's name, a path to a key file, git SHAs, UUIDs, hashes, ssh public keys, placeholders such as `your-key-here` or `user:password@localhost`.

## Network calls

None. The plugin reads and writes local files. The only program it starts is `git`, and only to read: tags, merged branches and rename history.

## The `nsit` command

Claude runs it; you can too.

```
nsit remember --kind decision|rule|lesson|fact --rule TEXT --why TEXT --who TEXT
              [--paths a,b] [--commands re] [--prompts k1,k2] [--until JSON]
              [--anchors a,b] [--guard JSON] [--private] [--supersedes ID]
nsit list [--all]      nsit show ID       nsit find TEXT
nsit retire ID --reason TEXT              nsit strike ID
nsit check             retire met end conditions, flag broken anchors
nsit lint              duplicates, contradictions, files over 200 lines
```

`docs/CONTRACT.md` is the full specification: file format, matching rules, what every hook reads and returns.

## How it was tested

The cases in `evals/` come from real failures. Before writing them, the Claude Code history of two machines (over 11,000 typed messages and 8,000 failed tool calls) was mined for repeated explanations, stale instructions, rules leaking between folders, repeated tool mistakes, duplicated or conflicting memory lines, rules that warned but did not stop anything, and secrets in transcripts. `evals/FAILURE_MODES.md` lists what was found and which case guards against each.

```bash
node evals/runner.mjs
```

- 88 cases in two tiers: 53 fast deterministic checks and 35 scripted multi-session flows. Each case runs the real hooks and CLI in its own temporary project. No model calls.
- Cases are split into train and holdout. The plugin was tuned against train only; holdout checks that it follows the contract rather than the tests.
- Fake secrets are generated at load time. If any of them is found on disk after a case, the whole suite fails, whatever else passed.
- The score line also reports how many tokens the hooks injected, so a change that makes the plugin wordier is visible.

The first version of the plugin passed 48 of 88 and let 19 fake secrets reach disk. The current one passes 88 of 88 with none. Over the whole suite the hooks now inject 10,868 tokens, down from 14,409, while 40 more cases pass.

After the suite first went green, an independent review of the code still found ten defects it did not cover: credential forms that reached disk, ordinary sentences refused as secrets, blocked commands that got through behind `sudo -u` or inside `$(...)`, a slow path on very large prompts and a memory lost under parallel writes. Each one became a promise in the contract and a case, and was then fixed.

## Repository layout

```
solution/          the plugin: hooks/, src/, bin/nsit, skills/memory/
docs/CONTRACT.md   what the plugin promises
evals/             runner, cases, failure modes, saved results
.worklog/          the build log
try-plugin, check  helpers from the challenge starter
```

## Limits

- Capture depends on Claude running `nsit remember`. The hooks nudge and the Stop hook insists on clear cases, but a rule said in an unusual way can still be missed.
- Duplicate and contradiction checks compare words and code tokens. They catch paraphrases that share a command or file name, not two sentences that mean the same thing in different words.
- Secret detection is pattern based. A short password with no keyword next to it is not recognised.
