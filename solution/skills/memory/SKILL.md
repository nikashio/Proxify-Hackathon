---
name: memory
description: Use when the user states a decision, rule, correction or team agreement that should outlive this session, when a failed command taught you how the project really works, when the never-say-it-twice Stop hook asks you to record something, or before editing CLAUDE.md or project rules. Covers capturing, updating and retiring project memories with the nsit CLI.
---

# Project memory capture (nsit)

Memories live in `.claude/memory/` (shared, committed) and `.claude/memory.local/` (this machine only). Hooks bring each one back where it applies, so record the rule once, in one place.

## When to record

- The user states a durable decision, rule, convention, correction or agreement ("we decided", "from now on", "never", "always", "no, do it like this").
- A command failed and a variant worked, and the difference is how this project works (package manager, missing tool, required env, script name). Use `--kind lesson`.
- Not for: progress or status notes ("PR 12 not merged yet"), one-off task details, things already in code or CLAUDE.md, and never secrets.

## How

1. `nsit find "<topic words>"` first. If a line already covers it, update instead of adding:
   `nsit remember ... --supersedes <old-id>` (retires the old one), or edit the CLAUDE.md line in place.
2. Record:
   ```
   nsit remember --kind decision|rule|lesson|fact --rule "One or two plain sentences." \
     --why "The reason, as given" --who "Who said it (e.g. Dana, team agreement)" \
     [--source "user message" | --source "failure: <command>"]
   ```
3. Fill the flags that apply:
   - Scope, so it shows up only where it matters: `--paths "src/checkout/**"`, `--commands "^git commit"` (regex, repeat the flag instead of using commas inside a regex), `--prompts deploy,release`. No scope means global (shown at every session start).
   - `--until` for anything temporary: `{"date":"YYYY-MM-DD"}`, `{"gitTag":"v2.0"}`, `{"gitBranchMerged":"redesign"}`, `{"fileExists":"path"}`, `{"fileAbsent":"path"}`, `{"note":"when X ships"}`.
   - `--anchors scripts/deploy.sh,src/api.ts#createOrder` for files or symbols the rule depends on; it is flagged stale when they move.
   - `--guard` when a rule must not be broken: `{"tool":"Bash","pattern":"regex","mode":"watch","instead":"what to do instead"}`. `watch` warns once then blocks; use `block` for rules too costly to break even once. `Edit`/`Write` guards match the project-relative file path.
   - `--private` for machine-only facts (local paths, personal setup).
4. Refusals (exit 3) explain themselves: a near-duplicate names the existing id (supersede it), a progress note needs `--until`, a secret must be replaced by where it lives (e.g. "the key is STRIPE_KEY in .env").

## Never record

- Secret values: keys, tokens, passwords, `.env` values, connection strings with credentials. Name the variable or file instead.
- Progress notes or anything true only today, unless it has `--until`.

## When the Stop hook blocks

It means a decision-like message or a fail-then-succeed pair was not recorded. Either record it as above (one memory, scoped, with why and who), or reply in one line why it is not worth keeping. Do not argue with it or record filler.

## Maintenance

- `nsit list [--all]`, `nsit show ID`, `nsit retire ID --reason "..."`, `nsit check` (retire met `until`s, flag broken anchors), `nsit lint` (duplicates, contradictions, files over 200 lines).
- A memory listed as stale at session start is not true until verified: fix it with `--supersedes` or retire it.
