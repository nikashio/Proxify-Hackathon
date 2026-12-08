# never-say-it-twice

A Claude Code plugin that gives a project a memory. You say a rule once. The plugin keeps it with who said it, when and why, brings it back only where it applies, retires it when it stops being true, and blocks the action when a rule keeps getting broken.

Plain Node.js with zero dependencies. During a session it makes no network calls; an optional background `claude -p` review runs after `SessionEnd` (`NSIT_SECOND_LOOK=0` disables it).

## What it does

| Job | What happens |
|---|---|
| 1. Keep decisions | When you state a lasting rule or decision, Claude records it with `nsit remember`: the rule, why, who and when. The nudge for a clear rule hands Claude a ready-made `nsit remember` command to fill in. If Claude tries to end the turn without recording a clear decision, the Stop hook holds the turn once and asks for it (`NSIT_STOP_HOLD=0` turns the hold off; the rule is then still offered as a proposal next session). The next session starts with the active project-wide memories. |
| 2. Expire rules | A memory can carry an end condition (a date, a git tag, a merged branch, a file appearing or disappearing) and anchors (a file, a symbol in a file, a dependency major version). Dependency anchors read `package.json`, `pyproject.toml`, `requirements*.txt`, `Pipfile`, `go.mod`, `Cargo.toml`, `Gemfile` and `composer.json`, in the root and up to three folders down. A branch that was merged and then deleted still retires its memory. A met condition retires the memory. A broken anchor marks it stale and says why, including where a renamed file went. A rule that names a tracked file is anchored to that file at save, with no flag, and a rule that states a package with its version ("we pin Astro at exactly 5.18.2", "we are on next 16") is anchored to that version the same way. When the root manifest lists a package, the root decides: a copy of it in a nested folder does not keep the anchor alive. This is checked at session start and again right before a memory is used, so a release freeze stops blocking on the first tool call after the tag exists. |
| 3. Apply in scope | A memory can be scoped to path globs, command patterns or prompt keywords. It is injected once per session, at the first tool call or prompt that matches, and never for a sibling folder. Subagents get the project-wide memories when they start, and the main agent and each subagent get a scoped memory once each. A Bash command that names a scoped path counts too, and a command pattern such as `^git commit` also matches each part of a chained command (`git add -A && git commit`). In a monorepo subfolder or a git worktree the store of the repository is used, and the first memory always goes to the top of the repository. `--paths` given from a subfolder are read relative to it and stored relative to the repository root. |
| 4. Learn from errors | When a command fails and a changed command then works (a different program, a different flag, a corrected path, a runner put in front such as `poetry run` or `bundle exec`), Claude is asked to record the difference as a lesson. Rerunning the same command after fixing the code is not a lesson, and neither is a search that found nothing or an exploratory script that exits 1. The third identical failure in a session gets one line telling Claude to stop retrying. The hook also keeps the pair itself, as command shapes built only from words in the plugin's own vocabulary or names found in the repository (a well-known program, subcommand words, a `package.json` script or make target, a script file that exists, flag names from a fixed list; never a value or a word you typed that is neither), and the next session's first use of the failed command gets one line saying what worked instead; seen in a second session, it is offered as a lesson in `nsit proposals`. A failure that was still failing at the end of two earlier sessions, with the same error and no working variant, gets a warning before the command runs and a proposal. A command that works again clears its recorded failures, so red-green work is never called a repeat. Delegations through the Agent tool are covered too. |
| 5. Clean up | `nsit remember` refuses a near duplicate, a rule that contradicts an active memory, and a second rule about the same file or setting. It names the existing one so it can be superseded (`--supersedes`) or kept beside it on purpose (`--keep-both`). A rule that says the opposite of an active one ("never run gem push" after "always run gem push") is named as the opposite, never as a duplicate. `nsit lint` reports duplicates, contradictions and oversized instruction files across `CLAUDE.md`, `.claude/rules/` and the memories. Session start stays under 1,500 tokens however many memories exist, stale ones included, and one tool call never gets more than 800 tokens of memories. |
| 6. Enforce | A memory can carry a guard: a pattern for Bash commands or file paths. In `watch` mode the first hit warns and counts a strike, the second hit blocks, and from then on the guard always blocks. Strikes are counted on your machine, never in the committed memory file, so a warning leaves `git status` clean and a teammate's first hit is still only a warning. If you work alone on several machines, set `NSIT_SHARED_STRIKES=1` on each one: a watch guard's first two strikes then go into the committed memory file, so once it blocks on one machine and you push, it blocks on the others after they pull. In `block` mode it blocks from the first hit. Every block says what to do instead. Guards see each part of a chained or wrapped command and every file tool, follow a `cd` earlier in the command, and ignore a pattern that only appears as quoted text in an `echo` or a commit message, also one written as a heredoc (`git commit -m "$(cat <<'EOF' ... EOF)"`). A pattern that is just a program name, such as `npm` or `pip`, matches only when that program runs (also behind `npx`, `poetry run` or `python -m`), never a mention like `grep npm README.md`. An option between a program and its subcommand does not hide it (`cargo --offline update`, `git -C . push --force`), and neither does a redirect (`make test > log 2>&1`). A file guard can also carry `content`, a pattern for the text an edit adds: "in src/payment we never console.log" warns and then blocks only an edit under that folder that adds the call, and edits that leave an old one alone stay quiet. `nsit remember` refuses a guard that would block its own alternative, and a pattern that could take too long to match. |

## Install

It needs Claude Code and Node.js 18 or later on the `PATH`. It uses only built-in modules, and the full test suite passes on Node 18.20 and Node 22. Without Node, every hook exits quietly, so Claude Code keeps working, and the first message of a session says the plugin is off and why.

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

There is nothing to configure. The plugin adds a `memory` skill, a `nsit` command for Claude to call, three slash commands for you (`/never-say-it-twice:review`, `/never-say-it-twice:status`, `/never-say-it-twice:why`), and hooks on SessionStart, SubagentStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop and SessionEnd. Claude's own `nsit` calls run without a permission prompt: the read-only ones (`find`, `list`, `show`, `proposals`, `history`, `lint`, `status`, `context`) and the three that write only the plugin's memory store (`remember`, `retire`, `check`). So saving a rule never waits on someone approving a prompt.

Optional switches and settings (none required by default). Set them as environment variables, or in Claude Code's `/config` (the plugin's options); an environment variable wins.

| Variable | `/config` option | Effect |
|---|---|---|
| `NSIT_QUIET=1` | Hide memory notices | no dim notice lines; the history is still written |
| `NSIT_SHARED_STRIKES=1` | Shared guard strikes | a watch guard's first two strikes go into the committed memory file |
| `NSIT_STOP_HOLD=0` | Hold the turn for unsaved rules (off) | the Stop hook never holds a turn; an unsaved rule is still logged as a miss and offered as a proposal |
| `NSIT_SECOND_LOOK=0` | none | no review after the session ends (see Second look below) |
| `NSIT_REVIEW_MODEL=<model>` | none | model used by the SessionEnd second look (default `haiku`) |
| `NSIT_SCRATCH_MAX_HOURS=<hours>` | none | how long the session scratch of a session that never ended may sit untouched before a later session start removes it (default 24) |

The `/config` options reach the hooks only. A `nsit` command you run in a shell reads the environment variables alone.

**Second look.** After a session ends, the plugin asks a small model which lasting rules you stated in that session were not saved, and saves them. It runs in the background once the session is over: the SessionEnd hook only starts it and returns, and no other hook calls a model, so nothing in the session gets slower. It uses your own Claude login (`claude -p`, with no tools, plugins, hooks or MCP servers) and sends only the messages you typed, with secrets redacted, plus the rules already saved. Each rule it finds is saved by `nsit remember` with source `session review`, so the same checks apply: a secret, a near duplicate or a rule on the same topic is refused. It saves at most 3 rules per session end and never retires anything: a rule you reversed is flagged, no opposite rule is saved next to it (also when the review only returns a rule that lifts a guarded one, such as "phpcs may be run directly"), and the next session start tells Claude to ask you whether to retire it. Each message is reviewed once, also across `--resume`. `nsit history` shows what it did, and the next session starts with the new rules. `NSIT_REVIEW_MODEL` picks the model (default `haiku`); `NSIT_SECOND_LOOK=0` turns it off.

## What it writes, and where

| Path | What | Committed? |
|---|---|---|
| `<project>/.claude/memory/<id>.md` | One Markdown file per shared memory: flat frontmatter (`id`, `kind`, `status`, `who`, `when`, `why`, `scope`, optional `source`, `until`, `anchors`, `guard`, `verify`, `strikes`, `supersedes`, `beside`, `retiredReason`) and the rule in one or two sentences. In a linked git worktree it stays in the worktree when tracked (so PRs include it), and routes to the main checkout when git ignores `.claude/memory/` so every worktree sees it and it outlives a throwaway worktree. | Yes, it is meant to travel with the repo. If git ignores the folder, `nsit remember` says so and names the ignore rule. |
| `<project>/.claude/memory.local/<id>.md` | Same format, for machine-only facts such as local paths (`nsit remember --private`). In a git worktree this folder lives in the main checkout so every worktree shares it. | No. |
| `<project>/.claude/memory.local/strikes.jsonl` | Guard strikes on this machine, one line per strike (memory id and time). Appended, never rewritten. With `NSIT_SHARED_STRIKES=1`, a watch guard's first two strikes go into the memory file's `strikes:` field instead (commit it so your other machines see it), and only later ones land here. | No. |
| `<project>/.claude/memory.local/history.jsonl` | What the plugin did, one JSON line per event: saved, recalled, retired, stale, warned, blocked, held, probable misses, the first-run hint and its starter rules. Ids, counts, relative paths and short redacted clips only. Kept under 512 KB. In a git worktree it lives in the main checkout, like the local memories. See "Seeing what it does". | No. |
| `<project>/.claude/memory.local/first-run` | A one-time marker holding only the time it was written: once it exists, the first-run hint (see Extensions) never comes again. In a git worktree it lives in the main checkout. | No. |
| `<project>/.claude/memory.local/lessons.jsonl` | Lesson candidates the hook wrote itself: for a failed command followed by a changed one that worked, the two command shapes, built only from words in the plugin's own vocabulary or names found in the repository when written (a well-known program, subcommand words, a `package.json` script, a make target, a script file that exists, a well-known tool after a runner, flag names from a fixed list; nothing you typed that is neither), a 12-character hash of the error (never its text) and the short ids of the sessions it was seen in. At most 100, dropped after 30 days unseen. In a git worktree it lives in the main checkout. | No. |
| `<project>/.claude/memory.local/reviewed.json`, `review.lock` | Second look bookkeeping: the ids of the transcript messages already reviewed (no message text), and a lock file that exists only while a review runs. | No. |
| `<project>/.claude/memory.local/failures.jsonl` | One line per real failure: time, short session id, tool, command shape, built the same way (for the Agent tool, `Agent <subagent type>` when the type is built in or defined in `.claude/agents/`; nothing from the prompt; a command too generic to tell apart, such as `node` with no script file, is not recorded) and a 12-character hash of the error (never its text). Used to spot the same failure across sessions; a command or Agent call that succeeds removes its lines, and entries older than 30 days do not count. Kept under 64 KB. In a git worktree it lives in the main checkout. | No. |
| `.git/info/exclude` | One line, `/.claude/memory.local/`, added once when the first local memory, strike, history line, lesson candidate, failure line or the first-run marker is written. | No. |
| `CLAUDE_PLUGIN_DATA/<session id>/events.jsonl` | Per-session scratch: which memories were already shown, recent failed commands (redacted), pending checks. Prompts are not stored. Each hook appends what it changed, so the hooks of parallel tool calls cannot overwrite each other; a `snapshot.json` beside it keeps long sessions fast. Removed at SessionEnd; a session that never ended is removed by a later SessionStart once untouched for 24 hours. Falls back to the OS temp folder. | Never inside the project. |

The plugin changes a memory file when its status changes (retired, stale) and when a memory is superseded. By default, a guard strike never changes it (only with `NSIT_SHARED_STRIKES=1`). It never edits your `CLAUDE.md` or rules files itself. When a new decision contradicts a line there, it tells Claude which `file:line` to replace, and Claude makes the edit in the same turn.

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

## Seeing what it does

Whenever the plugin saves, recalls, retires, blocks or holds something, Claude Code shows one dim line under the tool call or prompt. When nothing happened, nothing is shown.

```
⎿  SessionStart:startup says: memory: recalled 3 project rules, 1 need review
⎿  PreToolUse:Edit says: memory: recalled [checkout-integer-cents] for src/checkout/total.js
⎿  PostToolUse:Bash says: memory: saved [use-yarn-not-npm] "Use yarn, never npm.", replaced [use-npm-ci]
⎿  PreToolUse:Bash says: memory: retired [freeze-pushes] (until met: tag v2.0 exists)
⎿  PreToolUse:Bash says: memory: blocked by [use-yarn-not-npm], strike 3
⎿  PreToolUse:Write says: memory: blocked a secret (token pattern) from being written to CLAUDE.md
⎿  Stop says: memory: held the turn to check whether a rule should be saved
⎿  UserPromptSubmit says: memory: you restated [use-yarn-not-npm]; told Claude it was not followed
⎿  SessionStart:startup says: memory: 2 unsaved rules from earlier sessions: /never-say-it-twice:review
⎿  SessionStart:startup says: memory: 1 suggested rule is waiting: /never-say-it-twice:review
```

These lines go to you only. Claude never sees them, so they cost no context. Set `NSIT_QUIET=1` to turn them off. "Unsaved rules" are rules you stated; a "suggested rule" was inferred from the repository or learned from failures.

Three slash commands sum it up without reading files:

| Command | What it does |
|---|---|
| `/never-say-it-twice:status` | runs `nsit status`: active memories (global, scoped, guarded), stale ones, proposals waiting, lesson candidates, and how many rules were saved, recalled, warned, blocked and had to be said twice |
| `/never-say-it-twice:why <path, command or phrase>` | runs `nsit context` and explains which memory would come up there and what matched it, which guard would warn or block and at which strike, and which memories would not fire and why. It changes nothing: no strike, no history line |
| `/never-say-it-twice:review` | lists the waiting proposals and the memories that need review, asks you keep, edit or drop for each, and saves, dismisses or retires only what you answered |

Everything is also written to `.claude/memory.local/history.jsonl`, which you can browse later:

```bash
nsit history                     # the last 30 events, then a count by type
nsit history --missed            # only probable misses
nsit history --type blocked --since 2026-12-01
nsit history --id use-yarn-not-npm --json
```

```
12-04 15:20  blocked   [use-yarn-not-npm] strike 3  (PreToolUse, a1b2c3d4)
12-04 15:31  missed    possible rule not saved: "From now on we always deploy from the release branch."  (Stop, a1b2c3d4)
```

A miss is logged when the plugin probably should have acted and did not: a prompt that sounded like a rule, or a lesson check, ended the turn with no `nsit remember`; or a command failed even though a memory for that command had already been shown. For a weak signal the prompt text is not kept, only the fact. It cannot see a rule said in words that do not sound like one, or a memory that should have come up but had no matching scope. A crash of a hook is logged as an `error`.

The history never holds a secret, a full prompt or tool output: every detail is redacted and clipped, and a blocked secret is recorded only by its kind and the file it was meant for.

## Secrets

Nothing the plugin keeps or injects may hold a secret.

- `nsit remember` refuses a rule that holds one, and a PreToolUse guard denies any tool call that would write one into a memory, `CLAUDE.md`, `AGENTS.md` or `.claude/rules/`. The denial says to name the variable or file instead.
- Prompts and failed commands are redacted before they reach session scratch or Claude's context.
- Nothing kept between sessions holds a word you typed in a command, a tool name or an error unless it is in the plugin's fixed vocabulary or names something that exists in the repository: lesson candidates, failure lines, history entries and notices name commands by that strict shape, and an error only by a hash. `evals/learned-fuzz.mjs` puts 306 made-up secrets of nine kinds into 74 positions of commands, tool names, errors and a prompt, plays each through the real hooks across three sessions, and fails the suite if one is found in any kept file, notice or CLI output.
- Covered shapes: vendor token prefixes, JWTs, private key blocks, bearer and basic auth headers, URLs with a password, `KEY=value` pairs with a secret-looking key, secret values from the project's `.env*` and `.envrc` files (root and up to four folders down, while keeping ordinary non-secret settings such as `AWS_REGION` or `DB_USER=postgres` usable in project rules, and treating an ordinary setting that the repo already commits elsewhere, such as a site id in `config/site.json`, as public; a value under a secret-looking key stays a secret even if it was committed by mistake), and the forms with no prefix at all: `PGPASSWORD=... psql`, `mysql -p`, `sshpass -p`, `curl -u` (also glued), `redis-cli -a` and `AUTH`, `docker login -p`, a password piped or sent by a here-string to `--password-stdin`, the password inside a connection URL in `.env` said on its own, custom key headers, plain-word passwords/passphrases, numeric PINs/codes, and passwords in a sentence with words in between ("the password for staging is ...", "set DB_PASSWORD to ..."), also when the word for password is transliterated ("paroli aris ...", "parol eto ...") or the value is written in another script. Values split by a shell line continuation or escaped inside JSON are found too.
- Kept as written, because they are not secrets: a key's name, a path to a key file, git SHAs, UUIDs, hashes, ssh public keys, placeholders such as `your-key-here` or `user:password@localhost`.

## Network calls

Only the second look. The plugin reads and writes local files. It starts `git`, only to read (tags, merged branches and rename history), and after a session ends it starts `claude -p` once for the second look, which reaches Anthropic with your own login. `NSIT_SECOND_LOOK=0` leaves only `git`.

## The `nsit` command

Claude runs it; you can too.

```
nsit remember --kind decision|rule|lesson|fact --rule TEXT --why TEXT --who TEXT [--source TEXT]
              [--paths a,b] [--commands re] [--prompts k1,k2] [--scope global] [--until JSON]
              [--anchors path,path#symbol,dep:pkg@major[.minor]] [--guard JSON] [--verify CMD] [--private]
              [--supersedes ID] [--keep-both] [--proposal ID]
nsit proposals         rules you stated that were never saved, starter rules, and lessons from failures
nsit dismiss ID [--reason TEXT]           drop one of those
nsit list [--all]      nsit show ID       nsit find TEXT
nsit retire ID --reason TEXT              nsit strike ID
nsit check             retire met end conditions, flag broken anchors
nsit lint              duplicates, contradictions, files over 200 lines
nsit prune [--days N] [--sessions N] [--apply]   retire rules never recalled across sessions (guards are kept)
nsit verify [ID]       run executable --verify checks backing active rules
nsit history [--missed] [--type T] [--since YYYY-MM-DD] [--id ID] [--limit N] [--json]
nsit status            one screen: memories, proposals, lesson candidates, history counts
nsit context [--path P] [--command C] [--prompt TEXT]   what would fire there, and why (changes nothing); a prompt that names one tracked file also shows what guards that file
```

`docs/CONTRACT.md` is the full specification: file format, matching rules, what every hook reads and returns.

## Extensions

Beyond the six core jobs, the plugin ships:

- **Automatic error-to-lesson learning and loop breaker:** Detects when a failed command is followed by a changed working command and prompts Claude to record the project-specific difference, while ignoring normal red-green reruns. On the third identical failure in a session, injects a one-line steer to change approach (citing any matching memory).
- **Lessons the hook writes itself, and failures counted across sessions:** Asking Claude for a lesson mostly ended with nothing saved, so the hook now keeps each fail-then-fix pair on its own, as strict command shapes only (vocabulary words and names checked against the repository, so a password typed after `redis-cli auth`, after `git -C` or as an unknown `npm run` script is never kept), in `lessons.jsonl`, and the next session's first `npm test` gets one line such as ``Earlier here (2026-12-07) `npm test` failed and `pnpm test` worked.`` A pair seen in two sessions, or the same failure with the same error still failing at the end of two earlier sessions (`failures.jsonl`, which keeps only a hash of the error), is queued in `nsit proposals` for you to accept or dismiss; after that the memory takes over. A command or Agent delegation that works again clears its failures. Such a repeated failure is warned about before the call runs, including an Agent tool delegation, whose prompt also brings up the memories scoped to its keywords. All of it is context only: nothing here ever blocks a call.
- **A queue of rules that slipped through (`nsit proposals`):** When a turn in which you clearly stated a rule ends without `nsit remember`, the rule is not lost. The next 3 sessions tell you, in one dim line, that it is waiting; after that only `nsit proposals`, `nsit status` and the review show it. Run `/never-say-it-twice:review` (or ask Claude to review it): `nsit proposals` lists each one (the same words from several sessions count as one, with a count), and Claude saves it in full with `nsit remember --proposal ID` or drops it with `nsit dismiss ID`. A proposal also disappears once an active memory says the same thing, or after 30 days. It is built from the short redacted clip the history already keeps, so no extra prompt text is stored. Claude is told only that proposals exist and acts on them only when you ask.
- **A first-run hint inferred from the repo:** The first session in a project where the plugin has kept nothing yet shows one dim line of what it already does there, with no question and no model call: how many prohibitions in `CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/` it watches, and which package manager the lockfile in the repository root commits to (pnpm, yarn, bun, npm, poetry, uv or pipenv, the JavaScript and Python managers that have sibling tools; any other lockfile infers nothing, and two competing lockfiles of one ecosystem infer nothing). For a manager with sibling tools it queues one starter rule, such as `Use pnpm, not npm, yarn or bun: the lockfile is pnpm-lock.yaml.`, in `nsit proposals`; it is not saved or enforced until you accept it. With nothing to infer, the line is one example of how to use the plugin. It is shown once, never on a resume, and writes nothing to `.claude/memory/` or your instruction files.
- **A rule you had to say twice is treated as broken, not new:** When a prompt restates an active memory, Claude is told that the memory was not followed: follow it now, and fix its wording or scope with `--supersedes` instead of saving a copy. No Stop hold fires for it, and the history logs `repeated` so you can see which rules keep slipping. A prompt that flips a rule ("use npm instead of yarn") is still treated as a new decision.
- **Retiring instructions that never matter (`nsit prune`):** Uses the local recall history (`history.jsonl`) to surface active rules that were never recalled, warned, or blocked across sessions, and retires dead clutter with `--apply`. A memory with a guard is never pruned: a guard that never fired is doing its job, so it is listed as kept.
- **Rules backed by runnable checks (`--verify` + `nsit verify`):** Any memory can carry an executable `--verify` command (a lint rule, grep assertion, or test script) checked on demand with `nsit verify` to prove the codebase still obeys the rule.
- **Auto-enforced `CLAUDE.md` prohibitions and auto-`watch` guards:** Explicit file/command prohibitions already written in `CLAUDE.md`, `CLAUDE.local.md`, or `.claude/rules/` (such as *"Never edit files inside `migrations/` directly"*) and prohibitive memories saved without `--guard` enforce automatically in `watch` mode (warn on strike 1, block on strike 2).
- **Multi-ecosystem dependency and rename anchors:** `dep:<pkg>@<major>` anchors (or `@<major>.<minor>` for a rule that holds on one minor only) check manifests across Node (`package.json`), Python (`pyproject.toml`, `requirements*.txt`, `Pipfile`), Go (`go.mod`), Rust (`Cargo.toml`), Ruby (`Gemfile`), and PHP (`composer.json`). Missing file anchors trace git renames to report the new path.
- **Worktree and monorepo awareness:** Subfolder sessions resolve to the repository root store; linked git worktrees share the main checkout's `.claude/memory.local/` tier, read branch-tracked rules first with fallback to uncommitted rules in the main checkout, keep tracked shared writes in the worktree for PRs (never mutating `main`'s files from a branch), and route shared writes to the main checkout when git ignores `.claude/memory/` while naming the ignore rule.
- **Self-tamper protection for guards:** PreToolUse blocks Claude from editing or deleting an active guarded memory (in any letter case on a case-insensitive disk), from writing a second memory file that claims its id, and from retiring it (`nsit retire`) or replacing it via `--supersedes` with a dropped or weaker guard, unless the user's own prompt asks to lift that rule. A change of plan in plain words counts ("change of plan, pnpm is fine now"): Claude is told which memory it changes and that replacing or retiring it is allowed in that turn.
- **No permission prompts for its own calls:** PreToolUse approves a Bash call made only of this plugin's `nsit` subcommands that read or write only its memory store (`remember`, `retire`, `check`): bare `nsit` or its own `bin/nsit` spelled exactly, with no `..` or `.` segment, chained with `&&`, `||` or `;`. It does this only after every check has had its say: the secret guard, the guarded-memory check and guard blocks all deny first, and `nsit remember` itself still refuses a secret, a near duplicate or a contradiction. Anything with a redirect, pipe, substitution, a `$` or backtick outside one single-quoted word, an env prefix or a wrapper keeps the normal permission flow.
- **Slash commands that call the CLI:** `/never-say-it-twice:review` walks you through waiting proposals and stale memories (keep, edit or drop, nothing changes without your answer), `/never-say-it-twice:status` shows `nsit status`, and `/never-say-it-twice:why` explains with `nsit context` what would fire for a file, a command or a phrase, using the same matchers as the hooks and writing nothing. Each pre-approves only the `nsit` calls it needs, and every notice about waiting proposals points at the review command.
- **Offline replay suite with secret kill switch:** `evals/` replays 238 train and holdout cases directly against the real hooks and CLI with zero model calls, fails the entire suite if any generated fake secret reaches disk or context, and also runs `secret-corpus.mjs`, `learned-fuzz.mjs`, and `second-look.mjs`.

## How it was tested

The cases in `evals/` were built from real failure patterns (repeated explanations, stale instructions, rules leaking between folders, repeated tool mistakes, duplicated or conflicting lines, bypassed guards, and secrets in commands or prompts).

```bash
node evals/runner.mjs
```

- **238 scenario cases** in two tiers: 132 deterministic checks (`tier1/`) and 106 multi-session flows (`tier2/`), split into 205 train and 33 holdout cases. Each runs the real hooks and `nsit` CLI in an isolated temporary project with no model or network calls.
- **Secret kill switch:** fake secrets are generated deterministically at load time (`evals/lib/fakes.mjs`). Any fake secret written to disk or echoed by a hook fails the entire suite with exit code `4`.
- **`evals/secret-corpus.mjs`** (under a second): 326 in-process checks verifying 238 secret forms are caught and redacted and 88 ordinary rules are allowed.
- **`evals/learned-fuzz.mjs`** (~6 seconds in suite mode): 1,998 secret-and-position pairs played through the real hooks across three sessions each (`--full` plays all 22,644 pairs across 306 secrets and 74 positions). Any leak fails the suite.
- **`evals/second-look.mjs`**: 12 integration checks exercising the detached `SessionEnd` review, secret redaction, compaction-summary filtering, deduplication, and guard-reversal flagging using a stubbed model command (`NSIT_REVIEW_CMD`).
- **Context token tracking:** every run reports total and per-case `INJECTED_CONTEXT_TOKENS` (hook outputs plus static skill frontmatter) so regressions in verbosity stay visible.

All 238 cases, 326 secret-corpus checks, 1,998 fuzz pairs, and 12 second-look checks pass with zero secret leaks.

## Repository layout

```
solution/          the plugin: hooks/, src/, bin/nsit, skills/memory/, commands/
docs/CONTRACT.md   what the plugin promises
evals/             offline test runner, scenario cases, secret corpus, fuzz and second-look tests
.worklog/          the build log
try-plugin, check  helpers from the challenge starter
```

## Limits

- Capture depends on Claude running `nsit remember`. The hooks nudge and the Stop hook insists on clear cases, but a rule said in an unusual way can still be missed.
- Duplicate and contradiction checks compare words and code tokens. They catch paraphrases that share a command, a file name or a setting name, not two sentences that mean the same thing in different words.
- Secret detection is pattern based. Not recognised: a short password with no keyword next to it, a password separated from its keyword by a comma clause ("the key, for the record, is ..."), and a plain-word password after a lower-case name (`password=sunshine` inside a connection string). Password sentences in other languages (German, Spanish, French, Portuguese, Russian, Georgian and a few more) are caught only when the value mixes letters and digits and is at least 8 characters long: "Das Passwort ist Sonnenblume" is not caught, a plain dictionary word is caught only after the English words. Spanish "clave" alone is read as any key, not a password. A value in another script is caught when it mixes letters and digits and is at least 8 characters long; a plain word in another script is not.
- File guards follow a write through nested shells, `eval`, variables, `for` loops, folders, globs, `find -delete`, `find -exec`, `find | xargs` and a shell script the command runs. They do not see `patch`, or a file written by an interpreter one-liner (`python -c`, `node -e`). The secret write guard does cover a one-liner that names the instruction file.
- Guards are not a sandbox. A guard holds a rule you stated against the ordinary ways a command gets written: behind `cd`, `env` or `sudo`, by full path, through a variable or a loop, or from a shell script. A command disguised on purpose (base64 piped into a shell, a `make` recipe, inline interpreter code) is not chased: stopping that is the job of Claude Code's own permission system and auto mode, and the plugin does not repeat it.
- A guard tests the path, the command, or one pattern in the text an edit adds. A rule about meaning ("amounts keep full precision") is recalled where it applies but cannot be blocked, and a file guard with no `content` that would match most of the project is refused at save.
- A branch that was squash merged and deleted leaves no trace in git. Its memory stays active and is listed for review at session start instead of being retired.
