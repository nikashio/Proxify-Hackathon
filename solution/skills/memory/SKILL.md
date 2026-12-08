---
name: memory
description: Use the nsit CLI to record project memory when the user states a lasting rule or decision, a failure teaches something, or a hook asks.
---

# Project memory capture (nsit)

Memories live in `.claude/memory/` (shared, committed) and `.claude/memory.local/` (this machine only). Hooks bring each one back where it applies, so record the rule once, in one place.

## When to record

- The user states a durable decision, rule, convention, correction or agreement ("we decided", "from now on", "never", "always", "no, do it like this").
- A command failed and a variant worked, and the difference is how this project works (package manager, missing tool, required env, script name). Use `--kind lesson` with both `--commands` and `--prompts` (keywords for the task/script) so it is recalled before the first command runs in the next session.
- Not for: progress or status notes ("PR 12 not merged yet"), one-off task details, things already in code or CLAUDE.md, and never secrets.

## How

1. `nsit find "<topic words>"` first, as a Bash call of its own (read-only `nsit` commands plus `remember`, `retire` and `check` run without a permission prompt when nothing else is chained to them and no `$` or backtick sits outside single quotes; put `--rule` in single quotes whenever it holds `` ` `` or `$`). If a line already covers it, update instead of adding:
   `nsit remember ... --supersedes <old-id>` (retires the old one), or edit the CLAUDE.md line in place.
2. Record:
   ```
   nsit remember --kind decision|rule|lesson|fact --rule "One or two plain sentences." \
     --why "The reason, as given" --who "Who said it (e.g. Dana, team agreement; with no name given, --who user saves the git user name)" \
     [--source "user message" | --source "failure: <command>"]
   ```
3. Fill the flags that apply:
   - Scope, so it shows up only where it matters: `--paths "src/checkout/**"`, `--commands "^git commit"` (regex, repeat the flag instead of using commas inside a regex), `--prompts deploy,release`. Paths are read relative to the folder you run `nsit` from, like git pathspecs, and stored relative to the repository root (a path whose first folder exists only at the root is kept as given). No scope means global (shown at every session start); a rule or decision that opens with "In <path>," or says "only in ..." is refused without a scope, so pass `--paths`, or `--scope global` to confirm. Unknown flags are refused (exit 2). A rule about which tool, command or approach to use instead of another ("use pnpm, never npm") is project-wide: leave it global so it is known before the first command, and put the banned command in a `--guard`, not in `--commands`. A `--commands` scope shows a rule only once a matching command is already running.
   - `--until` for anything temporary: `{"date":"YYYY-MM-DD"}`, `{"gitTag":"v2.0"}`, `{"gitBranchMerged":"redesign"}`, `{"fileExists":"path"}`, `{"fileAbsent":"path"}`, `{"note":"when X ships"}`.
   - `--anchors scripts/deploy.sh,src/api.ts#createOrder` for files or symbols the rule depends on; it is flagged stale when they move. `dep:<package>@<major>` (or `@<major>.<minor>` when the rule holds only for a pinned minor) anchors a version-bound rule to any manifest (package.json, pyproject.toml, requirements, Pipfile, go.mod, Cargo.toml, Gemfile, composer.json).
   - `--guard` when a rule must not be broken: `{"tool":"Bash","pattern":"regex","mode":"watch","instead":"what to do instead"}`. `instead` is required (refused without it). `watch` warns once then blocks; use `block` for rules too costly to break even once. `Edit`/`Write` guards match the project-relative file path and also cover MultiEdit, NotebookEdit, shell writes and inline interpreter code (`python3 -c`, `python3 - <<'EOF'`) that names the file. For a rule about what is written ("never console.log in src/payment"), add `content`: `{"tool":"Edit","pattern":"^src/payment/","content":"console\\.log","mode":"watch","instead":"use the logger"}` fires only when an edit under that path adds text matching `content`. Write a Bash guard pattern as a bare program name (`npm`; a runner such as `npx` or a script such as `deploy.sh` works too) or anchored on the program (`^git push`), never a loose word that also matches mentions. Clear edit/command bans also get a `watch` guard automatically if omitted.
   - `--verify "<cmd>"` to back a rule with a runnable check (exits 0 when obeyed); run all checks with `nsit verify`.
   - `--private` for machine-only facts (local paths, personal setup).
4. If `nsit remember` prints instruction lines that now contradict the memory, edit each line in place with the Edit tool in the same turn, without asking. Never leave both versions, and never append a second line that disagrees with an existing one.
5. If `nsit remember` prints "Related active rules", read each one against the rule just saved. If the new rule replaces one (they cannot both be true: snake_case then camelCase, pytest from the root then scripts/test.sh from backend/), the user already decided: run the `nsit retire` command printed beside it, without asking, and tell the user in one line what was replaced. Ask only when you truly cannot tell whether both hold (the new rule may be a narrower case of the old one). If both hold, do nothing. Retired rules are kept, not deleted.
6. Refusals (exit 3) explain themselves: a near-duplicate, opposite, contradicting, or same-topic active memory names the existing id (use `--supersedes`, or `--keep-both` where offered), a rule over 400 characters or a why over 300 must be shortened, a progress note needs `--until`, an already-met `--until` or broken `--anchors` must be fixed, and a secret must be replaced by where it lives (e.g. "the key is STRIPE_KEY in .env").

## Never record

- Secret values: keys, tokens, passwords, `.env` values, connection strings with credentials. Name the variable or file instead.
- Progress notes or anything true only today, unless it has `--until`.

## When the Stop hook blocks

It fires only on a strong signal (a standing rule or agreement the user typed) that was not recorded. If something durable was said or learned, record it as above; if not, record nothing. Either way, end by giving the user your complete previous answer again, without mentioning the check, memory or hooks unless you recorded something (then one short line saying what).

## Maintenance

- `nsit list [--all]`, `nsit show ID`, `nsit retire ID --reason "..."`, `nsit check` (retire met `until`s, flag broken anchors), `nsit lint` (duplicates, contradictions, files over 200 lines), `nsit prune [--apply]` (retire rules never recalled across sessions; a guarded memory is kept), `nsit verify [ID]` (run `--verify` checks).
- A memory listed as stale at session start is not true until verified: fix it with `--supersedes` or retire it.
- `nsit history [--missed]` shows what the plugin did and probably missed, if the user asks.
- `nsit status` prints one screen on this project (memories, proposals, lesson candidates, history counts); read only.
- `nsit context --path P | --command C | --prompt TEXT` says which memories and guards would fire there and why, without counting a strike or logging anything; use it when the user asks why a rule did or did not come up.

## Unsaved rules and restated rules

- When the user asks to review unsaved or suggested rules (session start mentions them; `/never-say-it-twice:review` does the same), run `nsit proposals` and show each one. For each the user wants kept, record it in full as above plus `--proposal ID`; drop the rest with `nsit dismiss ID`. Never act on proposals unasked.
- When a hook says the user restated an active memory, follow that memory now and do not save it again. If its wording was too vague or its scope missed where it applied, rewrite it with `--supersedes ID`; if it keeps being broken, add a `--guard`.
