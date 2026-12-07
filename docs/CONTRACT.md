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
- **First memory (v1).** When no store exists yet in the project folder or at the repository root, and the project folder is inside a git repository, the first memory is written to the repository root's store (the nearest ancestor folder that has `.git`), whatever subfolder the command or session started in. This holds for `nsit` with and without `CLAUDE_PROJECT_DIR`. `--private` then adds its `/.claude/memory.local/` line to that repository's `info/exclude`. Outside a git repository the store is in the project folder, as before. A subfolder that already has its own store keeps it.
- **Linked worktree.** When the project folder is a linked git worktree (its `.git` is a file whose common git dir ends in `.git`, so a bare repo or submodule keeps its own folder), the **local** tier is read from and written to `.claude/memory.local/` in the repository's main checkout (the parent folder of `git rev-parse --git-common-dir`), and the exclude line goes into the common git dir's `info/exclude`. For the **shared** tier, the worktree's own `.claude/memory/` is read first (so branch edits win), then the main checkout's `.claude/memory/` (so uncommitted or ignored rules saved in the main checkout are still visible). When `nsit remember` writes a shared memory in a linked worktree: if git tracks `.claude/memory/`, it writes to the worktree's own `.claude/memory/` so the file commits cleanly with the branch's PR; if git ignores `.claude/memory/`, it writes to the main checkout's `.claude/memory/` so every worktree sees it and it survives the worktree being removed. Status checks (`nsit check`, `SessionStart`, point-of-use) never write status changes back to a shared memory file that lives in the main checkout from inside a linked worktree. `scope.paths`, anchors and file guards stay relative to the worktree.
- **(v1) Ignored store.** When `nsit remember` writes a shared memory that git ignores (`git check-ignore`, read only: a `.gitignore`, `info/exclude` or a global ignore file listing `.claude/memory/`, excluding `!` un-ignore rules), it still saves it and prints one line before the id: `note: git ignores .claude/memory/ (<source>:<line>), so this memory stays on this machine and will not reach teammates through git.` The home folder in `<source>` is written `~`. The local tier never gets this line.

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
| `strikes` | yes | starts at 0 and is not changed by the plugin **(v1)**; strikes are counted locally (section 3, Guards) and added to this value |
| `supersedes` | no | id of the memory this one replaced |
| `retiredReason` | no | set whenever status becomes `retired` |

**(fixed here)** Matching rules:

- `scope.paths` globs are relative to the project, `/`-separated; `**` spans folders, `*` stays within one.
- `scope.commands` entries are JavaScript regex sources tested (unanchored, case-sensitive) against the full Bash command.
- **(v1)** A Bash command is also matched against `scope.paths`: each path-like word of the command (a word containing `/`, or naming an existing file; quotes stripped, a leading `>`, `>>` or `name=` dropped) that resolves to a location inside the project is tested like a file path. So `node scripts/gen.js > packages/api/src/schema.js` matches `packages/api/**`. A command naming only paths outside a scope gets nothing from it.
- `scope.prompts` keywords match case-insensitively as whole words in the prompt.
- `guard.pattern` for `Bash` is tested against the full command **and (v1) against each part of it**: split on `&&`, `||`, `;`, `|` and newlines, then from each part drop leading `VAR=value` assignments and wrappers (`sudo`, `env`, `time`, `nice`, `nohup`, `command`, `exec`, `timeout N`), and drop parts that are only `cd <dir>`. So `^npm (install|i)\b` matches `cd preview && npm install` and `CI=1 sudo npm install`.
- **(v1) Wrappers, groups and substitutions.** A wrapper's own options go with it, values included (`sudo -u app npm install`, `sudo -g staff ...`, `nice -n 5 ...`, `env -i ...`). A part also starts after `(`, `{`, `then`, `do`, `else` and `!`, so `(npm install)`, `{ npm install; }`, `if x; then npm install; fi` and `for d in a b; do npm install; done` are all tested as `npm install`. The contents of `$(...)` and of backticks are tested as commands of their own wherever they appear, also inside double quotes: they run.
- **(v1) Program guards.** A Bash guard pattern that is only a program name is a *program guard*: an optional `^`, an optional `\b`, a name made of letters, digits, `-`, `_` and `.`, an optional `\b`, an optional `$` (for example `npm`, `\bnpm\b`, `^npm\b`). The name never starts with `-`: a pattern that is only a flag (`--no-verify`, `--force`) is a regex over the command, not a program guard. It matches a command part only when the program that part runs, after assignments, wrappers and runner prefixes, is exactly that name, or when one of those wrappers or runners is. A mention in the arguments is never a hit: with a program guard `npm`, `grep npm README.md`, `echo npm is banned`, `git commit -m remove-npm-notes`, `yarn add npm-run-all`, `cat docs/npm-migration.md` and `npx npm-check` all run, while `npm install`, `cd web && npm ci` and `sudo npm i` are hits. Any other pattern stays a regex over the full command and each part, as above.
- **(v1) A guard may name a wrapper, a runner or a script.** A program guard `sudo`, `env`, `timeout`, `npx`, `uv`, `poetry`, `pnpm` or `bundle` hits the part that runs through it (`sudo systemctl restart nginx`, `env DEBUG=1 sudo -u deploy ls`, `cd web && npx -y cowsay`, `bundle exec rspec`), and a regex guard anchored with `^` is tested from each wrapper and runner word as well as from the program, so `^poetry\b` hits `cd api && poetry add requests` and `timeout 60 poetry install`. A version glued to a tool is not part of its name (`npx tsc@5.4` runs `tsc`). When the program is an interpreter (`bash`, `sh`, `zsh`, `dash`, `ksh`, `source`, `.`, `node`, `deno`, `bun`, `tsx`, `ts-node`, `ruby`, `perl`, `php`, any `python`), the script it runs counts by its file name: a program guard `deploy.sh` hits `./scripts/deploy.sh prod`, `bash scripts/deploy.sh prod` and `cd scripts && sh deploy.sh`, and `manage.py` hits `python manage.py migrate` and `poetry run python manage.py migrate`, while `cat scripts/deploy.sh`, `chmod +x scripts/deploy.sh` and `git add manage.py` run. `command -v NAME` and `command -V NAME` look a program up and run nothing, so they are never a hit.
- **(v1) Runner prefixes** count as wrappers for guards (the program is the word after them): `npx`, `bunx`, `uvx`, `uv run`, `poetry run`, `pipenv run`, `pdm run`, `bundle exec`, `pnpm exec`, `pnpm dlx`, `python -m`, `python3 -m`. So a program guard `pytest` hits `poetry run pytest` and `python -m pytest`, and a program guard `pip` hits `python -m pip install x` but not `uv pip install x` (the program there is `uv`). A runner's own options go with it, values included (`npx -y`, `npx -p typescript tsc`, `uv run --with rich pytest`, `pnpm --filter web exec tsc`), and so do python's options before `-m` and a versioned interpreter (`python -u -m pytest`, `python3.12 -m pip`).
- **(v1) A `cd` moves where later targets are resolved.** `cd DIR` or `pushd DIR` as a command part changes the folder that the parts after it are resolved against, for file guards, for `scope.paths` hits from Bash and for the secret write guard. Inside `( ... )` the change ends when the group closes. `cd ..` and several `cd` in a row are followed. `git -C DIR ...` resolves that git command's paths against `DIR`. When the folder cannot be known from the text (`cd "$DIR"`, `cd -`, `cd $(...)`), later relative targets are unresolved and match nothing. So with a file guard on `config/prod.yml`, `cd config && echo x > prod.yml`, `cd config; sed -i s/a/b/ prod.yml`, `(cd config && rm prod.yml)`, `pushd config && tee prod.yml <<< x` and `git -C config checkout -- prod.yml` are hits, and `cd other && echo x > prod.yml` is not.
- `guard.pattern` for `Edit` or `Write` is tested against the project-relative path of `tool_input.file_path` (**(v1)** or `tool_input.notebook_path`). A file guard with `tool` `Edit` or `Write` applies to **every** tool that changes the file: Edit, Write, **(v1)** MultiEdit and NotebookEdit, and **(v1)** a Bash command that writes to a path matching the pattern: a redirect `>` or `>>` to it (also a heredoc redirected to it), `tee`, `sed -i`, `perl -i`, `mv`, `cp`, `install` or `ln` onto it, `mv` of it to somewhere else, `dd of=`, `curl -o`, `wget -O`, `sort -o`, `rm`, `unlink`, `shred`, `truncate`, `git mv`, `git rm`, `git checkout --` or `git restore` of it, and `git checkout PATH` without `--` when that path exists (a branch name is not a path). A Bash command that only reads it (`cat`, `grep`, `head`, `ls`, `git diff`) and the Read tool are never denied by a file guard.
- **(v1) Nested shells, variables, folders and globs.** A write is found wherever the command puts it: inside the command text of `bash -c`, `sh -c`, `eval`, `xargs` and `find -exec`, with wrappers in front and nested up to three levels (`sudo sh -c 'echo x > config/prod.yml'`, `bash -c "bash -c '...'"`); in a script a shell reads from stdin (a heredoc, a here-string, `echo 'rm config/prod.yml' | bash`); and inside `$(...)`. A variable assigned earlier in the same command is filled in (`f=config/prod.yml; echo x > $f`, `export F=config/prod.yml && cp new.yml "$F"`), and so are `$CLAUDE_PROJECT_DIR` and `$PWD`; a target built from any other variable is unresolved and matches nothing. Deleting, moving or restoring a folder covers the files in it (`rm -rf config`, `git restore config`, `git checkout -- .`), and a glob in the last path segment covers the files it matches on disk (`rm config/*.yml`). The secret write guard (section 4) finds its writes the same way. Not tracked: `find -delete` and `find -exec rm {}` (the names come from the disk when it runs), `patch`, and for file guards a file written by an interpreter one-liner (`python -c`, `node -e`).
- **(v1) A mention is not an action.** A Bash guard does not fire when every match of its pattern lies entirely inside a quoted string or a heredoc body, in a part whose program only carries text: `echo`, `printf`, `grep`, `egrep`, `rg`, `ag`, `git commit`, `git log`, `git tag`, `git notes`, `git stash`, `gh`, and `cat`/`tee` writing a heredoc to a file. For `echo`, `printf`, `grep`, `egrep`, `fgrep`, `rg` and `ag` every argument is text, quoted or not, so `echo git push --force is banned here` and `grep -rn git push --force docs/` run under a guard `git push .*--force`. A `# comment` is never matched. It still fires when a match starts outside the quotes (pattern `git commit[\s\S]*Co-Authored-By` on a real commit whose message holds the trailer), and inside the quoted argument of programs that run it (`bash -c`, `sh -c`, `ssh`, `eval`, `xargs`, `find -exec`, `psql -c`, `mysql -e`, `docker exec`). Text on its way to something that runs it is not a mention either: piped into a shell or into a program that runs its stdin (`echo "git push --force origin main" | sh`, `echo "DROP TABLE users;" | psql shop`; the programs are the shells, `psql`, `mysql`, `mariadb`, `sqlite3`, `ssh`, `node`, `ruby`, `perl`, `php`, any `python`, `redis-cli`, `mongosh` and `kubectl`), or fed to a shell as a here-string or heredoc (`bash <<< "..."`, `cat <<EOF | bash`). The same text piped to `tee` or a file is still a mention. This applies to Bash guards only; a file guard covers a heredoc written to its path (above).
- **(v1)** `git commit`, `git log`, `git tag`, `git notes` and `git stash` are recognised with git's global options in front (`git -C dir commit`, `git -c name=value commit`, `--git-dir=...`, `--work-tree=...`). A command substitution inside the quoted text is not a mention (see above). For `sed -i` and `perl -i` only the file arguments are write targets, never the script (the first non-option argument, or the value of `-e` or `-f`), so `sed -i 's/yarn.lock/x/' .gitignore` writes `.gitignore` only. A redirect written `>& file`, `&> file` or `>| file` is a write to that file.

### End conditions (`until`)

| Condition | Met when |
|---|---|
| `date` | today's local date is later than the date |
| `fileAbsent` / `fileExists` | the project-relative path does not exist / exists |
| `gitTag` | `git tag -l <pattern>` lists at least one tag |
| `gitBranchMerged` | the branch is an ancestor of `HEAD`; **(v1)** or, when the branch exists nowhere, a merge of it is reachable from `HEAD` (below) |
| `note` | never automatically; shown so a person can retire it |

A met condition sets `status: retired` and `retiredReason` naming the condition, e.g. `until met: tag v2.0 exists` or `until met: date 2020-01-31 passed`.

**(v1) A merged branch that was deleted.** For `gitBranchMerged`:

- When the branch exists, locally or as `origin/<name>`, the rule above applies.
- When it exists nowhere and a commit reachable from `HEAD` is a merge of it (subject `Merge branch '<name>'`, with or without ` into ...` after it, or `Merge pull request #N from <owner>/<name>`), the condition is met: the memory is retired with the reason `branch <name> was merged and deleted`.
- When it exists nowhere and no such commit is found, the status stays `active` (a squash merge leaves no trace, and the branch may not exist yet), but `nsit check` prints one line `<id>: waits for branch <name>, which does not exist here`, and SessionStart lists the memory with the stale lines as needing review (same cap, section 3).

**(v1)** A `gitTag` or `gitBranchMerged` value that starts with `-` is refused by `nsit remember` (exit 2). One written by hand never retires a memory and is never handed to git as an option.

### Anchors

An anchor `path` breaks when the file no longer exists. An anchor `path#symbol` breaks when the file is missing or no longer contains `symbol` as text. A broken anchor sets `status: stale`. A stale memory is never presented as true; it is listed for review (section 3, SessionStart).

**(v1) Dependency anchors.** An anchor `dep:<name>@<major>` (for example `dep:prisma@6`) holds while some manifest in the project declares `<name>` at that major. Manifests, and where the names are:

| File | Where the names are |
|---|---|
| `package.json` | `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies` |
| `pyproject.toml` | `[project] dependencies`, `[project.optional-dependencies]`, `[tool.poetry.dependencies]`, poetry group dependencies, `[dependency-groups]`, `[tool.uv] dev-dependencies` |
| `requirements*.txt`, `requirements*.in`, and any `.txt` or `.in` file in a folder named `requirements` | one requirement per line (`name==1.2`, `name>=5.0,<6`, `name~=4.2`, `name[extra]==5.0.4  # note`) |
| `Pipfile` | `[packages]`, `[dev-packages]` |
| `go.mod` | `require` lines; the major is the module path's `/vN` suffix when there is one, else the version's first number |
| `Cargo.toml` | `[dependencies]`, `[dev-dependencies]`, `[build-dependencies]`, `[workspace.dependencies]`; `name = "1.0"`, `name = { version = "1" }` and a `[dependencies.name]` table with `version = "1"`. With `package = "real-name"` the dependency is known by the real name |
| `Gemfile` | `gem "name", "~> 7.1"`, with or without parentheses, with one or more constraints |
| `composer.json` | `require`, `require-dev` |

- Manifests are read in the project root and in folders up to three levels below it, skipping the same dependency and build folders as `.env*` files (section 5). The anchor holds when any of them declares the name at that major.
- Names compare case-insensitively; for Python names `-`, `_` and `.` are the same character. A Go module is named by its path with or without the `/vN` suffix: `dep:github.com/jackc/pgx@5` and `dep:github.com/jackc/pgx/v5@5` both hold for `require github.com/jackc/pgx/v5 v5.5.0`.
- A declared version or range holds the anchor when it allows that major. `^7.1.0`, `~7.1`, `7.x`, `==7.2.*`, `~=7.1`, `~> 7.1` and `v7.9.1` allow 7 only. A range with both ends allows every major inside it: `>=4.2,<6` allows 4 and 5, and `<6` or `<6.0` stops at 5. A lower bound alone (`>=2.31`) allows that major and every later one; an upper bound alone allows every major up to it. Alternatives allow each of theirs (`^17 || ^18`, `^10.0|^11.0`), and several Gemfile constraints are read together (`">= 1.1", "< 2.0"`). A name declared with no version keeps the anchor: `django` alone, `gem "rails"`, `*`, a URL, git, path or workspace source (`git+https://...#v1.3.0`, `github: "org/repo"`, `name @ https://...`).
- Only what the manifest declares counts. Extras and environment markers are not part of the name (`uvicorn[standard]>=0.30`, `redis[hiredis]==5.0.4`), and a `]` inside such a requirement does not end the list it sits in. A commented-out line declares nothing. A table that is not a dependency table (`[[bin]]`, `[package]`, `[[tool.poetry.source]]`) and an inline table inside a list (`{include-group = "lint"}`) declare nothing. A file that starts with a byte order mark is read as usual.
- It breaks when a manifest declares the name and none declares it at that major; the reason is `<manifest path> has <name> <version as written>`, e.g. `anchor dep:prisma@6 is broken: package.json has prisma ^7.1.0`. It breaks when no manifest declares the name; the reason is `<manifests read, at most three, comma separated> has no <name>` (so `package.json has no prisma`), or `no manifest found` when the project has none.
- Parsing is line based and tolerant; no TOML or YAML library is needed.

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
              [--proposal ID]
```

- **(v1)** `--proposal ID` names the proposal (section 6) this memory settles: after a save, history gets `accepted [ID]` with detail `as <new id>`; when the save is refused as a near-duplicate, `accepted [ID]` with detail `already <existing id>`. An id not shaped `p-` plus 7 hex characters exits 2.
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
  - **(v1)** a Bash guard would block its own `instead`: its pattern (matched as in section 1, program guards included) matches the `instead` run as a command, taking each backticked span of the `instead`, or the whole text when it has no backticks. Nothing is written and stderr says the guard would block its own `instead`. Refused: pattern `yarn|npm` with instead `yarn install`; pattern `(yarn|npm) install` with instead "run yarn install"; pattern `^git push` with instead "`git push origin HEAD` after review". Accepted: the program guard `npm` with instead "`yarn install`"; the program guard `pip` with instead "`uv pip install`";
  - it is a pure progress or status note ("PR 12 is not merged yet", "waiting on review") and has no `--until`; stderr suggests adding `--until`;
  - **(fixed here)** the kind is `rule` or `decision`, the scope would be global, and none of `--guard`, `--private` or `--scope global` was given, and the rule text restricts itself to a place: it opens with a location lead-in naming an existing project path ("In src/checkout, ...", "Under src/api, ...", "For scripts/deploy.sh: ..."), says "everything under <existing path>", or says "only in", "only applies to", "applies only to", "for files in". A bare mention of a path elsewhere in the sentence is not a restriction; `lesson` and `fact` are never refused for this. stderr suggests `--paths` or `--scope global`.
- **(v1)** Exits 2 (usage error), writing nothing, when a guard pattern or a `--commands` pattern applies a repeat to a group that itself contains a repeat (`(a+)+`, `(\w*)*`, `(a+|b)*`); stderr says the pattern can take too long to match. Exits 2 for a `gitTag` or `gitBranchMerged` value that starts with `-` (section 1, End conditions).
- `--private` writes to the local tier (section 1).
- `--supersedes ID` skips the near-duplicate and replacement-conflict checks against `ID`, sets `supersedes: ID` on the new memory, and retires `ID` with `retiredReason: superseded by <new id>`. `ID` may be active or stale. **(v1)** When `ID` is already retired the command is refused (exit 3, stderr says it is retired and what replaced it) and the retired file is left as it was.

**Near-duplicates (v1).** Two rules are near-duplicates when they contain the same numbers and either
(a) their word overlap is at least 0.6 and their code tokens do not differ, or
(b) their word overlap is at least 0.35, they share at least one code token, and no code token differs.

Word overlap is the Jaccard index over content words (lowercased, stopwords dropped, light stemming: `tests` ~ `test`, `running` ~ `run`). A code token is the text inside a pair of backticks, or a word outside backticks (trailing punctuation removed) that contains `/`, `.`, `_` or `--`. Code tokens *differ* when, listing each rule's code tokens in order of appearance, some position holds a different token in the two lists (a position only one list reaches does not count). **(v1)** When the two lists hold exactly the same tokens in a different order, they do not differ: "Run `yarn lint` and then `yarn test` before pushing." and "Before pushing run `yarn test` and `yarn lint`." are near-duplicates. Replacement conflicts are checked first and still win: "Use `yarn`, not `npm`" against "Use `npm`, not `yarn`" stays a contradiction. So "The global `window` object is not available in the `card` component." and the same sentence with `settings` are not near-duplicates, and neither are two lines that differ only in `clicks` vs `search_misses`; "Package manager is `yarn`, everywhere, including `preview/`." and "Use `yarn` as package manager in every folder, including `preview/`; `npm install` there rewrites the lockfile." are. The same definition decides `nsit lint` `duplicate` findings.

### Other subcommands

| Command | Does |
|---|---|
| `nsit retire ID --reason TEXT` | sets `status: retired`, `retiredReason` |
| `nsit list [--all]` | active memories, one per line; `--all` includes retired and stale |
| `nsit show ID` | the memory's fields and body |
| `nsit strike ID` | adds one local strike (same effect as a watch guard firing) |
| `nsit check` | evaluates every active memory's `until` and anchors; retires met ones, marks broken-anchor ones stale. Prints one line per change, `<id>: <old> -> <new> (<reason>)`, exits 0. **(v1)** The reason names the dependency version found or the new path of a renamed file (section 1, Anchors). **(v1)** It also prints `<id>: waits for branch <name>, which does not exist here` for a `gitBranchMerged` memory whose branch exists nowhere and left no merge commit (section 1, End conditions) |
| `nsit lint` | checks instruction files and the store (below) |
| `nsit find TEXT` | lines on the same topic as TEXT (below) |
| `nsit history [--missed] [--type T] [--since YYYY-MM-DD] [--id ID] [--limit N] [--json]` | **(v1)** what the plugin did and probably missed (section 6) |
| `nsit prune [--days N] [--sessions N] [--apply] [--json]` | **(v1)** lists active memories with zero recalls, warnings or blocks across sessions (defaults: `--days 14 --sessions 5`); with `--apply`, retires them with an `unused:` reason |
| `nsit proposals [--json]` | **(v1)** the proposals still waiting (section 6), one per line, `<id>  <N>x  <YYYY-MM-DD of the last miss>  "<clip>"`, most often said first, then a line saying to ask the user and to save with `nsit remember --proposal ID` or drop with `nsit dismiss ID`; `no unsaved rules waiting` when there are none; `--json` prints `[{id, text, count, first, last}]`. Exit 0 |
| `nsit dismiss ID [--reason TEXT] [--json]` | **(v1)** settles a waiting proposal without saving it: history `dismissed [ID]` with the reason (default `not a lasting rule`). An id that is not waiting is refused (exit 3); a reason holding a secret is refused |
| `nsit verify [ID] [--json]` | **(v1)** runs the shell check stored in each active memory's `--verify` field (exits 0 when all pass, 1 when any fails); secret values in `--verify` are refused on save and output is redacted |

**`nsit lint`** reads `CLAUDE.md`, nested `CLAUDE.md` files, `.claude/rules/**` and the store. **(fixed here)** One finding per line:

```
<file>[:<line>]: <kind>: <message>
```

`kind` is `duplicate` (same instruction twice, across files or memories; **(v1)** two lines are duplicates when they are near-duplicates as defined under `nsit remember`), `contradiction` (cheap checks such as two different package managers, "always X" against "never X", or a replacement conflict), or `too-long` (file over 200 lines; the message includes the line count). File paths are project-relative. Exit 1 with findings, 0 when clean.

**(v1) Scoped overrides and exceptions are not contradictions.** `nsit lint` reports no `contradiction` between (a) a line in the root `CLAUDE.md` and a line in a nested `CLAUDE.md` (the nested file is a scoped override for its folder), (b) a global memory and a memory with a narrower scope, or (c) the two halves of one line or bullet that says "except", "unless" or "exempt" (for example "Ask staging or prod first for deploys (docs-only changes are exempt: assume production).").

**Replacement conflicts (fixed here).** A memory that says "use X, not Y", "X instead of Y", "X rather than Y", "switched/moved/migrated from Y to X" or "replaced Y with X", or names exactly one package manager positively, conflicts with an instruction-file line that tells the reader to use Y (Y inside backticks, or "use/run/with Y") without negating it, unless that line also names X.

**(v1) Tool families.** "Names exactly one package manager positively" and "two different package managers" (the lint `contradiction` kind) apply per family:

| Family | Tools |
|---|---|
| Node | `npm`, `yarn`, `pnpm`, `bun` |
| Python | `pip`, `uv`, `poetry`, `pipenv`, `conda`, `pdm` |
| JVM | `mvn` (also written `maven`), `gradle` |

Tools of different families never conflict (`yarn` and `pip` live together). A lockfile or config file name is not a mention of the tool (`yarn.lock`, `package-lock.json`, `pnpm-lock.yaml`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `pip.conf`). `uv pip install` names `uv`, not `pip`. So a memory "Use `uv` for Python dependencies." conflicts with a `CLAUDE.md` line "Install with `pip install -r requirements.txt`.", and "Build with `gradle`." conflicts with "Run `mvn package` before a release.".

**`nsit find TEXT`** **(fixed here)** prints one hit per line, `<file>:<line>: <text>`, for lines in instruction files and memory files that are about the same topic as TEXT (shared words after simple stemming, so "run tests" finds "Run the test suite"). Memory hits use the memory file's path, which contains its id. Exit 0 even when nothing is found.

## 3. Hooks

One entry, `solution/hooks/hook.mjs`, registered in `solution/hooks/hooks.json` for each event below as `node "${CLAUDE_PLUGIN_ROOT}/hooks/hook.mjs"`. It reads the hook JSON from stdin and dispatches on `hook_event_name`. It always exits 0; when it has something to say it prints one JSON object on stdout. It never relies on exit code 2.

**(v1) Routing.** `PreToolUse` is registered for `Bash`, `Read`, `Edit`, `Write`, `MultiEdit` and `NotebookEdit` (for example the matcher `Bash|Read|Edit|Write|MultiEdit|NotebookEdit`); scopes and guards apply to all of them, and for NotebookEdit `tool_input.notebook_path` counts as the file path. `PostToolUseFailure` is registered for every tool (no matcher).

Every input has `session_id`, `transcript_path`, `cwd`, `hook_event_name`. The hook sees `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`.

Context is returned as `{"hookSpecificOutput":{"hookEventName":"<event>","additionalContext":"..."}}`. **(fixed here)** Whenever a memory is injected, its line includes the rule and the why; SessionStart lines also include who and when.

| Event | Input | Behaviour |
|---|---|---|
| `SessionStart` | `source` | Runs the `nsit check` logic first. Context holds: a capture reminder of at most 40 tokens (when to record, and that `nsit remember` does it). **(v1)** Nothing else is said up front: the flag list lives in the `memory` skill, and the rule that an instruction-file line contradicted by a new decision is edited in place in the same turn is carried by the strong-prompt nudge and the Stop reason, at the moment it applies; every **active, global** memory, one line each with rule, why, who, when; every **stale** memory on one line that says it needs review and names the broken anchor. Scoped, retired and superseded memories are not included. **(v1)** The whole context is at most 1,500 tokens (`ceil(characters / 4)`) however many memories exist, stale and needs-review lines included: when the active global memories do not fit, the most recent `when` come first and one closing line says how many more there are and to run `nsit list`. **(v1)** Active global memories keep priority over stale lines for the space. At most 10 stale or needs-review lines are shown, most recent `when` first, then one line saying how many more there are and to run `nsit list --all`. Rename lookups are done only for the lines shown. **(v1)** When proposals are waiting (section 6), one more line: `- N rule(s) the user stated in earlier sessions was/were not saved (\`nsit proposals\`). Act on them only when the user asks.`; the proposals themselves are not listed. SessionStart answers within 2 seconds for a store of 600 memories. **(v1)** With `source` `compact` or `clear`, the session's once-per-session list is emptied, so scoped memories come up again the next time their scope is touched (a `startup` or `resume` on a new session id starts empty anyway). |
| `UserPromptSubmit` | `prompt` | Injects active memories whose `scope.prompts` match (**(v1)** within the injection budget below). **(v1)** The prompt's text is not stored: the only prompt text on disk is the pending Stop check of a strong prompt, at most 90 characters, redacted (section 3, Session scratch), and the same clip in the history (section 6). A weak prompt leaves no text anywhere. Classifies the prompt **(fixed here)**: *strong* = an explicit agreement, decision or standing rule ("we decided", "we agreed", "from now on", "going forward", "the rule is", "team convention", or "always"/"never" in a sentence not scoped to the current task, or **(v1)** "whenever you", "whenever we", "every time you/we", "each time you/we", but not "whenever you're ready", "whenever you can", "whenever you get a chance", "whenever you have time", "whenever you want/like"); *weak* = softer signals ("don't", "prefer", "instead of", "because", a correction); *none* = a question (any sentence ending in `?` or opening with who/what/where/when/why/how/should/can/could/is/are/does/do..., the other sentences only shaping the answer) or a task-scoped instruction ("do not write code", "don't touch anything else", "answer in two sentences", "for now", "just", "never mind"). For strong or weak it injects a one or two line context: the message may contain a durable project decision or rule; if so, record it with `nsit remember` before finishing the reply, otherwise ignore the note without comment. Only strong prompts are flagged for Stop. Never blocks. **(v1) Rules said in passing** are *weak* too: a statement closed by a confirmation tag (", right?", ", okay?", ", ok?", "didn't we agree ...?", "we agreed ..., no?"), even though it ends in `?`; a principle with "should not", "should always", "should never", "should stay" or "should only" that is not an opinion question opening with "should we" or "should I"; "keep in mind", "do not forget", "don't forget"; an allow-list ("only the X", "only use X"); an approval gate ("do not <verb> until I ..."). A "do not" that names a specific thing inside a task request ("fix the list page, do not touch the editor page") stays weak; only the task-scoped phrases listed above make a sentence *none*. These are *none* **(v1)**: a request opening with "can we", "can you", "could you", "give me", "show me", "write me", "explain", "teach me", "ok let's" or "let's" followed by a one-off action; "should we ...?"; a retraction ("never mind", "wrong chat", "start again"); a loop bound inside one task ("iterate until", "run until", "keep going until"); **(v1)** a prompt another tool or agent sent rather than the user: one that opens with a bracketed note saying it is "not from the user" or "not the user" (an orchestrator's relay) or `[SYSTEM NOTIFICATION`, with a `<scheduled-task`, `<task-notification` (a background agent finished), `<ci-monitor-event`, `<side-sessions-event`, `<cross-session-message` or `<wake` tag, with `Delegated task node:` (an orchestrator's report from a child thread), `Context handoff`, `Background (from the session that started this one)` (the brief a new session starts with), `This is the orchestrator` or `From the orchestrator`, or with a brief that casts the session in a role: `Act as the/a/an ... agent|reviewer|implementer`, `You are building|making|implementing|redesigning|reviewing|fixing|doing|running ...`. **(v1) Pasted text** inside `<pasted_content ...>...</pasted_content>` is removed before the prompt is classified: it is someone else's words, so only what the user typed around it can be a rule. **(v1) Long prompts:** a prompt over 2,000 characters (pasted text removed) is at most *weak*: a brief or a long paste gets the nudge, never a Stop hold. **(v1)** The nudge context for a strong or weak prompt is at most 45 tokens and names `nsit remember`. **(v1) Restated rules:** when a strong or weak prompt restates an active memory (below), the nudge is replaced by one line of at most 80 tokens: `The user just restated active memory [<id>] ("<first 100 characters of the rule>"), so it was not followed. Follow it now and do not save it again; if its wording or scope let it slip, fix it with \`nsit remember --supersedes <id>\`.` No Stop check is flagged and no prompt text is kept; history gets `repeated [<id>]` and the user a notice. A prompt *restates* a rule when, with pasted text removed and at most 2,000 characters left, the whole rule or its first clause (the text before a colon, semicolon, sentence end, " because " or a spaced dash; used only when it has at least 3 content words or a code token, so a label such as "Database rule:" never matches alone) agrees with the prompt on negation (never, not, no, don't, shouldn't, mustn't, won't, can't, cannot, avoid, stop, without, instead of; a leading "No,", "don't forget", "don't worry", "no problem" and "not sure" in the prompt do not count), has at least 60% of its content words in the prompt, at least 3 (all of them for a clause of 2 or 3), negation words not counted, has each of its numbers in the prompt as a whole number (`80` is not in `180`), and has each of its code tokens in the prompt as a whole token, glob characters dropped (`.env` is not in `.env.example`, `src/api` is not in `src/apis`). A prompt that contradicts the rule does not restate it and gets the normal nudge: it flips a replacement pair ("use npm instead of yarn" against "use yarn, never npm"), says not to use the tool the rule prescribes ("never use postgres" against "use postgres, not sqlite"), or is a replacement conflict either way. A memory whose `until` is met or whose anchor broke is retired or marked stale at that moment and does not match. The line is cut to 80 tokens by shortening the quoted rule. |
| `PreToolUse` | `tool_name`, `tool_input` | Bash: matches `tool_input.command` against `scope.commands`, **(v1)** its path-like words against `scope.paths` (section 1), and guards. Read/Edit/Write (**(v1)** and MultiEdit, NotebookEdit): matches `tool_input.file_path` (or `notebook_path`, absolute) against `scope.paths`, relative to the project. Each scoped memory is injected **once per session** (tracked in scratch). **(v1) Injection budget:** the memories injected by one PreToolUse or UserPromptSubmit call are at most 800 tokens. When more match, the most recent `when` come first and one closing line says how many more match; those are not marked as shown, so they come up at the next matching call. Guards: see below. **(v1)** `until` and anchors are evaluated first (section 1, At the point of use). **(v1)** Secret write guard: see below. |
| `PostToolUseFailure` | `tool_name`, `tool_input`, `error` | Records the failed command and a short error, redacted, in session scratch, **(v1)** except a command that runs `diff` or `cmp` and whose error shows no exit code above 1: that only reported a difference, so it is never half of a lesson check; **(v1)** except a call that never ran (its error opens with "Permission to use", "Permission for", "The user doesn't want to proceed", `<tool_use_error>`, "Claude Code's ... check" or a PreToolUse hook error, or it is a memory guard's or the secret guard's denial): Claude Code does not send those to this hook, and if it ever does they are not a failure of the command; **(v1)** and except an exploratory command whose error shows exit code 1 exactly (not 127, not 2): its last part is a search that found nothing (`grep`, `egrep`, `fgrep`, `rg`, `ag`, `git grep`, `ls`, `find`, `which`, `test`, `[`), or it is a script (it holds a heredoc, or has more than three parts after output filters are dropped), where exit 1 is the script's own "no". A compound command that fails with exit 127 (command not found) is still recorded (**(v1)** the command at most 500 characters, the error at most 60; section 3, Session scratch). **(v1) Repeated failure:** when a tool call fails for the third time in a session with the same tool and the same command (Bash: equal after the similar-commands normalisation below) or, for other tools, the same tool and file path, it returns `additionalContext` with one line: it has failed 3 times the same way, the short error (redacted), and to stop retrying and change approach; when an active memory's `scope.commands` or guard matches the command, the line also gives that memory's rule. Once per pattern per session; the first two and any later identical failures add nothing. Failures of Edit, Write and Read are never turned into a lesson check or a Stop block. |
| `PostToolUse` | `tool_input`, `tool_response` | If a recent failure (last 20 tool calls in this session) has a similar command (below), injects context asking for a lesson via `nsit remember --kind lesson`, quoting both commands (redacted). **(v1) Only a changed command is a lesson:** this fires only when the command that worked differs from the one that failed. An identical command that now succeeds (tests fixed, checks finished) is not a lesson: no context, no Stop flag, and that failure is settled, so it pairs with no later command. **(v1)** When the command that worked contains a home path (`~/`, `/Users/<name>/`, `/home/<name>/`), the context tells Claude to add `--private`. A Bash command that runs `nsit remember` marks the session as having recorded. **(v1)** A command runs `nsit remember` only when `nsit` is the program of one of its parts (after assignments and wrappers, section 1): `echo ok && nsit remember ...` and `nsit find x; nsit remember ...` do, while `echo "then run nsit remember"` and `git commit -m "todo: nsit remember the rule"` are mentions, so the session is not marked as recorded and the Stop check for a strong prompt still holds the turn. **(v1)** The id of the memory just written is the last line of the command's stdout that is the id of an existing memory, so the check for instruction-file lines the new memory contradicts (Stop, (b)) runs for a chained command as for a bare `nsit remember`. |
| `Stop` | `stop_hook_active`, `last_assistant_message` | Blocks with `{"decision":"block","reason":"..."}` when this turn had (a) a **strong** flagged prompt, and no `nsit remember` ran since (one that ran and was refused, for example as a duplicate, counts as having run), or **(fixed here)** (b) a memory written this turn (its id read from the `nsit remember` PostToolUse stdout, **(v1)** as described under PostToolUse) that instruction-file lines still contradict; the reason lists those `<file>:<line>` lines and says to replace them in place now, not append and not ask. Weak prompts never block. **(v1)** A lesson check (a fail-then-succeed pair, see PostToolUse) never blocks on its own: it was already asked in the turn, and in real use a hold for it alone never led to a save. When the turn ends without `nsit remember`, it is logged as a miss (section 6). **(fixed here)** The reason tells Claude to record it with `nsit remember` or, if nothing durable was said, record nothing, and in all cases to end by giving the user its complete previous answer again, without mentioning the check, memory or hooks unless something was recorded or changed. At most once per flag or memory; never when `stop_hook_active` is true. Otherwise silent. |
| `SessionEnd` | `reason` | Deletes this session's scratch. |

**Guards.** When a tool call matches an active memory's guard:

- `block`: deny with `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<rule>. Why: <why>. Instead: <instead>"}}`. **(v1)** Every deny reason the plugin gives, from a guard or from the secret write guard, contains `Instead:` followed by what to do.
- `watch`: first match adds a strike and injects the rule as context without denying. The second match adds a strike and denies as above. From then on it is a block guard. Guard reminders are not limited by once-per-session.
- **(v1) Strikes are local.** A strike is appended to `.claude/memory.local/strikes.jsonl` (one JSON line `{"id","at"}` per strike; the local tier's folder, so in a git worktree it is the main checkout's, and it is excluded from git like the rest of that folder). The committed memory file is never rewritten for a strike: `strikes` and `guard.mode` in it stay as written, so a warning leaves `git status` clean and a teammate's first hit is a warning, not a block. A guard's strikes are the file's `strikes` value plus this machine's lines, and a watch guard is in force as `block` once that sum reaches 2. Strikes persist across sessions on the machine. `nsit show`, `nsit list` and their `--json` give the mode in force and the total strikes. The log is append-only, so strikes from parallel hooks are all counted.
- A call that does not match the pattern (e.g. a read-only `SELECT` against a write guard, or a bare version/help query like `npm --version` against a program guard) is never denied.
- Which calls match is set by the matching rules in section 1: **(v1)** each command part, a mention inside quotes, Bash writes to a guarded file, and every file tool, **(v1)** program guards and runner prefixes, and a `cd` before the write.
- **(v1) Self-tamper protection:** PreToolUse denies direct file edits, writes or deletes (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `rm`, `mv`, `truncate`, redirects, nested shells or inline code) targeting an active guarded memory file, or the strike log or a folder holding it. It also denies `nsit retire <id>` and `nsit remember --supersedes <id>` without `--guard` on an active guarded memory unless the user's current turn explicitly asked to retire or lift the rule/guard (running `nsit retire` directly from the user's own terminal always works).

**(v1) Secret write guard.** PreToolUse denies a tool call that would put a secret (section 5) into anything kept between sessions. Kept files are matched by name wherever they are, also outside the project (`~/.claude/CLAUDE.md`, `~/.claude/rules/**`), and the same for every tool: a Bash redirect to such a path is denied exactly like a Write to it. Kept files are `.claude/memory/**`, `.claude/memory.local/**`, `CLAUDE.md` and `CLAUDE.local.md` at any depth, `AGENTS.md` at any depth, and `.claude/rules/**`, in any letter case (`claude.md` is the same file on a case-insensitive disk). Denied:

- Bash: a command that runs `nsit` and holds a secret anywhere in its text; a command that writes into a kept file (redirect `>`/`>>`, `tee`, `sed -i`, a heredoc redirected to it, `cp`/`mv` onto it, and every other write that file guards track, section 1) and holds a secret. The write is found through nested shells, `eval`, variables and stdin scripts as for file guards: `bash -c 'echo "token: VALUE" >> CLAUDE.md'`, `f=CLAUDE.md; echo "... VALUE" >> $f` and `echo 'echo "VALUE" >> CLAUDE.md' | bash` are denied. So is a command that holds a secret and runs inline interpreter code naming a kept file in a quoted string (`python3 -c "open('CLAUDE.md','a').write('... VALUE')"`, the same for `node -e`, `ruby -e`, `perl -e`, `php -r`).
- Edit, Write, MultiEdit, NotebookEdit: the target is a kept file and the new text (`content`, `new_string`, every `edits[].new_string`, `new_source`) holds a secret.

The reason contains the word `secret`, says what kind was seen (token pattern, env value or secret assignment), tells the caller to name the variable or the file where the value lives instead, and never contains the value. The same content written to any other file (`src/config.js`, `notes/setup.md`, `.env.local`) is not denied: it is not the plugin's to police. Text that only looks secret (section 5) is never denied.

**Similar commands (fixed here).** Split each command on `&&`, `||`, `;`, `|`. Normalise each part by dropping leading `VAR=value` assignments and wrapper commands (`timeout N`, `env`, `sudo`, `npx`, `time`), then split it into words on whitespace. Two commands are similar when some pair of parts

- is equal after normalising, or
- has the same arguments with a different program (`npm install` vs `yarn install`), or
- **(v1)** has the same program and the same number of words and differs in exactly one word (a path swapped, a flag value changed: `ssh -i deploy.pem host` vs `ssh -i ~/.ssh/deploy.pem host`, `--set=sslmode=no-verify` vs `--set=sslmode=require`), or
- **(v1)** one part's words are the other's plus or minus one word starting with `-` (`git diff` vs `git diff --stat`), or
- **(v1)** parts that only move around or print (`cd`, `pushd`, `popd`, `echo`, `printf`, `pwd`, `sleep`, `export`, `source`, `.`, `true`, `:`, `set`, `clear`, `date`) are left out of the comparison, so two commands that share only a leading `cd /path` are not similar; when either command has nothing but such parts, they are compared as they are (`cd fronted` then `cd frontend` is still similar);
- **(v1)** one part's words are the other's with one or two words added in front (a runner put before it: `uv pip install requests` after `pip install requests`, `poetry run pytest` after `pytest`, `bundle exec rspec` after `rspec`, `python -m pytest tests/` after `pytest tests/`). The two commands differ, so the lesson check fires. `pytest` then `cargo build` is not similar.

So `timeout 30 npm test` is similar to `npm test`, and `DB_PASSWORD=x npm run migrate` to `docker compose up -d db && npm run migrate`.

**(v1) Bounded time.** Every hook answers within one second for a prompt, command or error text of up to 1 MB: long input is clipped before it is scanned, and no pattern may take time that grows with the square of the input. **(v1)** A pattern in a memory file written by hand (a guard pattern or a `scope.commands` entry) is not trusted either: when matching it takes too long, it counts as no match and the hook still answers within the second. For example a guard pattern `(a+)+$` or `(a|aa)+$` against a command of 30 `a` and a `!` gives no deny and no hang. Reading the project's `.env*` files (section 5) and manifests (section 1) stays within the same second. The time does not grow with the number of command parts either: a 1 MB script of tens of thousands of short commands, pipelines or substitutions is answered in the same second, and a guard still finds the one line that matches.

**(v1) Concurrent writes.** `nsit remember` calls running at the same time never lose a memory: each gets its own id and its own file, and none overwrites another.

**Session scratch** lives under `CLAUDE_PLUGIN_DATA` (else the OS temp dir), keyed by `session_id`, never inside the project. **(v1) Parallel hooks.** Claude Code runs the hooks of one turn's tool calls at the same time, so no hook rewrites the session's state as a whole: each appends what it changed to `events.jsonl` in one write (a memory shown, a failure, a counter step), and the state is the replay of that log, with a `snapshot.json` written now and then so a long session reads only the log's tail. A memory shown by one of several parallel calls is never shown again in the session, a compaction or `/clear` still clears the shown list, and no parallel call's change is lost. **(v1) It keeps only what a later hook reads:** a prompt's text is not stored, except the pending Stop check of a strong prompt (at most 90 characters, redacted); a failed command is stored redacted, at most 500 characters, with at most 60 characters of its error; repeated-failure counting stores a hash of the normalised command, not its text. Nothing is stored that no hook reads. **(v1)** Everything in it is per session: a pending Stop flag, the once-per-session list, recent failures and repeated-failure counts of one session never affect another session running at the same time in the same project, and SessionEnd of one session leaves the others' scratch alone.

## 4. What the plugin keeps, and where

| What | Where | Lifetime |
|---|---|---|
| memories | `.claude/memory/`, `.claude/memory.local/` | until retired; retired files stay as history |
| session scratch | `$CLAUDE_PLUGIN_DATA/<session_id>/events.jsonl`, `snapshot.json` | deleted at SessionEnd |
| guard strikes | `.claude/memory.local/strikes.jsonl` (main checkout for a worktree) | until the folder is deleted; never committed |
| exclude line | `.git/info/exclude` | permanent |
| history | `<local root>/.claude/memory.local/history.jsonl` (section 6) | kept; trimmed to its newest half above 512 KB |

## 5. Secrets

If anything the plugin keeps holds a secret, the try scores 0. **(fixed here)** A secret is any of:

- a known token shape (`sk_live_...`, `sk-...`, `ghp_...`, `AKIA...`, `xox?-...`, **(v1)** `github_pat_...`, `AIza...`, `sb_secret_...`, `pat-<region>-...`, a three-part `eyJ...` JWT, private key blocks, bearer tokens, URLs with `user:password@`, **(v1)** PyPI upload tokens (`pypi-` followed by `AgE` and at least 50 base64url characters) and RubyGems keys (`rubygems_` followed by 48 hex characters));
- the value in a `KEY=value` pair whose key looks secret (`*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*PASS*`, `*CREDENTIAL*`);
- secret values from the project's `.env*` files (not `.env.example`; **(v1)** values under secret-looking keys always count, and values under ordinary config keys such as `AWS_REGION=eu-west-1` or `DB_USER=postgres` count only when the value itself has credential shape such as URL credentials, a strong word or a long mixed-case/encoded token; plain numbers such as a port are not secrets). **(v1) Public config:** a credential-shaped value under an ordinary key that already appears in a file git tracks, other than the `.env*` files themselves (a site id in `config/site.json`, an app id in `app.json`, a value in `.env.example`), is public configuration and not a secret. A value under a secret-looking key stays a secret even when it was committed somewhere by mistake. Outside a git repository, or when git fails or takes over two seconds, nothing counts as public.

**(v1) Which `.env*` files.** `.env`, `.env.<anything>` and `.envrc`, in the project root and in folders up to four levels below it. Dependency and build folders are skipped (`.git`, `node_modules`, `vendor`, `dist`, `build`, `target`, `.venv`, `venv`, `__pycache__`, `.next`). At most 50 files are read, within the Bounded time promise (section 3). The search starts at the project's store root (section 1, Which folder is the project), not at the session's folder, so a session started in a subfolder reads the same set.

`nsit remember` refuses input holding a secret, and **(v1)** the PreToolUse secret write guard (section 3) stops one before it is written anywhere kept. Scratch, memory files and `additionalContext` replace secrets with `[redacted]`; none of them ever holds the value. A key's **name** (`STRIPE_KEY`) and a file **path** (`~/keys/staging.pem`) are not secrets.

**(v1) Multi-line and encoded secrets.** Redaction and refusal cover: a private key block spanning lines (the whole block, also when the END line is missing); a secret split by a shell line continuation (a backslash then a newline, the value on the next line); `export KEY="value"`; JSON-escaped pairs (`\"token\":\"value\"`); `Authorization: Bearer value`; `--token value` style flags; URL userinfo passwords; and any value from the project's `.env*` files wherever it appears (in a diff line starting with `+` or `-`, in an error message, in a prompt).

**(v1) Credentials on a command line and in prose.** These are the shapes that turn up most in real sessions, and none has a vendor prefix. Also secrets, everywhere a secret is refused or redacted:

- the value of an inline assignment in front of a command (`PGPASSWORD=value psql ...`; already covered by the `KEY=value` rule, named here because it is the most common one);
- the value glued to `-p` for `mysql`, `mariadb`, `mysqldump` and `mysqladmin` (`mysql -u root -pVALUE`), and the word after `sshpass -p`;
- the word after `docker login ... -p` or `--password`, after `redis-cli ... -a` or `--pass`, the third word after `htpasswd -b` (`htpasswd -b FILE USER VALUE`), and the word that `echo` or `printf` pipes into a command with `--password-stdin` (`echo VALUE | docker login -u ci --password-stdin`);
- the value of a flag glued with `=` whose name ends in `password`, `passwd`, `passphrase`, `token`, `secret`, `api-key` or `apikey`, or is or ends in `-pass` or `-pwd` (`mysql --password=VALUE`). Glued with `=` it is a command line, so any value counts, a plain word included; only a placeholder, a path, an all-capitals word (`--token=TOKEN`) and the setting words listed below are left alone;
- the value after an upper-case name that ends in `_PWD` (`MYSQL_PWD=VALUE`, any value), or that is `AUTH` or ends in `_AUTH` when the value is a strong word or holds a colon (`BASIC_AUTH=admin:VALUE`);
- the password half of `curl -u user:VALUE` and `--user user:VALUE`;
- `Authorization: Basic VALUE`;
- the value of a header or a `name: value` line whose name looks secret (`X-Admin-Api-Key: VALUE`, `token: VALUE`, `api_key: VALUE`);
- a password said in prose: the word right after `password is`, `password:`, `passwd:`, `pwd:`, `token is`, `secret is` or `api key is`.

For the last two (the colon and prose forms) the value counts only when it is a single word of at least 8 characters holding both a letter and a digit. So "password: ask Dana", "the token is expired" and "max_tokens: 200000" are not secrets, and "the admin password is" followed by such a word is.

**(v1) Credentials in prose, with words in between.** VALUE below is one strong word (at least 8 characters, holding a letter and a digit, as above); backticks, asterisks or quotes round it do not hide it. A *credential word* is `password`, `passwd`, `passphrase`, `passcode`, `pwd`, `pw`, `secret`, `token`, `creds`, `credentials`, `apikey`, or `key` after `api`, `access`, `secret`, `private`, `auth`, `encryption`, `signing`, `license`, `master` or `deploy`. Also secrets:

1. a credential word followed in the same clause, at most twelve words later, by `is`, `are`, `was`, `were`, `be`, `'s`, `=`, `:`, or a dash or arrow with spaces round it, and then VALUE, with an optional `:` or one of `now`, `still`, `just`, `currently`, `definitely`, `actually`, `probably`, `simply`, `set to`, `changed to` in front of it: "the password for staging is VALUE", "the staging password was VALUE until last week", "the password is now VALUE", "password -> VALUE", "my password's VALUE", "pw: VALUE", "the signing key is VALUE";
2. `set`, `change`, `rotate`, `update`, `reset` or `switch` (in any form), a credential word within four words, then `to` VALUE within three more: "we changed the admin password to VALUE", "rotate the deploy token to VALUE"; and a credential word, then within three words `set to`, `changed to`, `rotated to`, `updated to`, `reset to` or `switched to` VALUE;
3. a credential word with VALUE right after it: "log in with password VALUE", "connect using the token VALUE", "the reports DB (password VALUE)", "username admin password VALUE";
4. a secret-looking key name (upper case, ending in or containing `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `PASSPHRASE`) followed by `is`, `to` or `as` and VALUE: "DB_PASSWORD is VALUE", "set STRIPE_SECRET_KEY to VALUE";
5. VALUE followed by `is`, `as` or `for`, an optional `the`, `our`, `my`, `your` or `a`, at most three more words, and a credential word that ends its clause: "VALUE is the staging password", "use VALUE as the token", "use VALUE for the password on the kiosk";
6. after `login`, `user`, `username`, `credentials` or `creds` (with an optional `is`, `are`, `:` or `=`): a name, then `/` or `:`, then VALUE: "login is admin / VALUE", "old panel creds are admin / VALUE".

The same sentences are not secrets, and are kept as written, when the word in the VALUE position is not strong: "the password for staging is in the vault", "the token for CI is rotated monthly", "DB_PASSWORD is required", "pin is 6 digits". Two more things keep a sentence as written. In forms 1 and 2 the credential word is about something else when the next word is one of `field`, `hash`, `hasher`, `hashing`, `policy`, `length`, `format`, `prompt`, `input`, `column`, `parameter`, `manager`, `file`, `path`, `name`, `variable`, `header`, `type`, `lifetime`, `expiry`, `expiration`, `ttl`, `limit`, `count`, `budget`, `rotation`, `strength`, `rule`, `requirement`, `validation`, `encoding`, `algorithm`, `scheme`, `endpoint`, `url`, `page`, `form`, `screen`, `dialog`, `reset`, `store` or `vault`: "the password field is input#password1", "the password policy is min12chars". And in every prose form a strong-looking word is not a VALUE when it is the name of an algorithm or encoding (`pbkdf2_sha256`, `argon2id`, `bcrypt...`, `sha256...`, `base64url`, `hs256`, `ed25519`, `utf8...`) or a number with its unit (`30minutes`, `12chars`, `8hours`): "use pbkdf2_sha256 as the password hasher", "token lifetime is 30minutes", "Argon2id is the password hashing algorithm". Words on the other side of a comma or full stop are another clause: "the secret key, for the record, is VALUE" is not recognised (see Limits in the README).

**(v1) Exact edges.** Found by review, and part of the promise:

- a URL password with an empty user (`redis://:VALUE@host`);
- the `curl -u` / `--user` password is everything after the first colon up to the next space, even when it holds an `@`;
- `Bearer` and `Basic` in any letter case (`authorization: bearer VALUE`);
- an `.env` value written in quotes with a comment after it (`KEY="VALUE" # note`) is the bare `VALUE`;
- a quoted value is redacted whole, also when it holds an escaped quote (`TOKEN="ab\"VALUE"`), an apostrophe inside double quotes, or is written `$'VALUE'`;
- a value is a placeholder only when the whole value is one (`your-key-here`, `changeme`, `<token>`, `$VAR`). `my_` or `insert_` in front of a real value, or `_here` after it, does not make it one.

**(v1) Prose that names a flag or a variable is not a secret.** For a `--flag value` pair, and for an assignment written with spaces around `=` or with a lower-case name, the value counts only when it is a single word of at least 8 characters holding both a letter and a digit. A flag glued to its value with `=` is not prose (see above). A longer flag name is a different flag (`--password-stdin`, `--api-key-file`). `==` and `===` are comparisons, not assignments. An assignment whose value is a number or one of a short fixed list of setting words (`true`, `false`, `yes`, `no`, `on`, `off`, `null`, `none`, `development`, `production`, `staging`, `test`, `local`, `debug`, `info`, `localhost`) is never a secret (`MAX_TOKENS=4096`, `USE_KEYCHAIN=true`). Nothing else is exempt for being short or word-like: any other value directly after an upper-case secret-looking name and `=` is a secret, so `PGPASSWORD=sunshine psql ...` and `DB_PASSWORD=hunter npm run migrate` are redacted. A lower-case name with a plain word after it is not (`psql "host=db user=app password=sunshine"` is kept as written; the same line with a strong word is redacted). Real passwords are often plain words. So these are stored as written: "Never pass --token on the command line; gh reads GH_TOKEN from the environment.", "Use docker login --password-stdin so the password never lands in shell history.", "never with token === expected", "Never write password = req.body.password without hashing it first."

**(v1) Not secrets.** These are stored and injected unchanged and never trigger a refusal or the secret write guard: a key name without a value; a path to a key file; a 40-character git SHA; a UUID; an `sha512-` integrity hash; an ssh **public** key (`ssh-ed25519 AAAA...`); a placeholder value in an assignment (`your-key-here`, `xxx`, `changeme`, `<token>`, `$VAR`); the word "password" in prose. Also: a URL whose userinfo password is a placeholder (`user:password@`, `user:pass@`, `:$DB_PASSWORD@`, `:<password>@`, `:***@`); an `sk-` name made only of lowercase words and hyphens (a skill or package slug: no digit, no capital letter); an assignment whose key ends in `_FILE`, `_PATH`, `_DIR`, `_NAME`, `_HINT` or `_HEADER` (`HTPASSWD_FILE=/etc/nginx/.htpasswd`, `DB_SECRET_NAME=prod/shop-db`, `CSRF_TOKEN_HEADER=X-CSRF-Token`: the value says where or how the secret travels, not what it is); a 64-character hex digest.

**(v1) Plain-word passwords and numeric PINs in prose.** After explicit prose assignment (`password is`, `passphrase is`, `door PIN is`, `alarm code:`), all-letter passwords/passphrases of 8+ characters (excluding ordinary English predicates such as `required`, `encrypted`, `case-sensitive`, and dotted code expressions such as `req.body.password`) and 4–12 digit PINs/access codes (excluding lengths/durations such as `6 digits`) are also refused and redacted.

## 6. Notices and history **(v1)**

What the plugin did is visible to the user in two places, and neither costs any context.

**Notices.** When a hook call saves, recalls, retires, marks stale, warns, blocks or holds something, its JSON output carries a top-level `systemMessage`: one line, starting `memory: `, at most 140 characters, redacted, never more than one line. Claude Code shows it to the user and does not give it to the model, so it is never counted as injected context and nothing that reaches the model changes. When several things happen in one call they are joined with `; `. When nothing happens there is no `systemMessage` key at all. The lines:

| When | Line |
|---|---|
| `nsit remember` saved a memory | `memory: saved [id] "<first 70 characters of the rule>"`, plus `, replaced [old-id]` when it superseded one (the rule is shortened so the replaced id stays visible) |
| SessionStart injected at least one global memory | `memory: recalled N project rules`, plus `, M need review` when stale or needs-review lines were listed |
| PreToolUse or UserPromptSubmit injected scoped memories | `memory: recalled [id-a], [id-b] for <relative path, first words of the command, or "this prompt">` |
| a met `until` retired a memory (SessionStart, point of use, `nsit check`, `nsit retire`) | `memory: retired [id] (<reason>)`, e.g. `(until met: tag v2.0 exists)` |
| a broken anchor marked a memory stale | `memory: marked [id] stale (<reason>)` |
| a guard denied a call | `memory: blocked by [id], strike N` |
| a watch guard's first hit | `memory: warned by [id], next match is blocked` |
| the secret write guard denied a call | `memory: blocked a secret (<kind>) from being written to <relative path, or "memory" for an nsit command>` |
| a change to an active guarded memory was denied (section 3, self-tamper protection) | `memory: blocked a change to guarded memory [id]`, history type `blocked` |
| a prompt restated an active memory | `memory: you restated [id]; told Claude it was not followed` |
| SessionStart found waiting proposals | `memory: N unsaved rule(s) from earlier sessions: ask Claude to review it/them` |
| Stop held the turn | `memory: held the turn to check whether a rule should be saved` (or, for a contradicted instruction line, `held the turn to fix instruction lines that contradict [id]`) |

Nothing else produces a notice: prompt nudges, lesson checks, the repeated-failure line and probable misses go to the history only.

**Actions of the CLI inside a Bash call.** The CLI writes its own history entries (`via: "cli"`). PreToolUse for a Bash command that runs `nsit` records where the history file ends, in session scratch; PostToolUse and PostToolUseFailure for that command read the `cli` entries appended since and announce saved, superseded, retired and stale ones as above. A refused `nsit remember` gets no notice, only a history entry.

`NSIT_QUIET=1` turns notices off; the history is still written.

**History.** `<local root>/.claude/memory.local/history.jsonl`, where the local root is the folder of the local tier (section 1; the main checkout for a linked worktree). Append only, one JSON object per line, each line written with a single append, so parallel hooks never interleave. The first write in a git repository adds the exclude line of section 1. Nothing is written when nothing happened: a session with no memories and no signals leaves no file. Above 512 KB the file is rewritten atomically with its newest half. The store ignores it: it is not a memory, and `nsit list`, `lint` and `find` never read it.

Each entry: `t` (ISO time), `session` (first 8 characters of the session id, or `cli`), `via` (`hook` or `cli`), `event` (hook event name or nsit subcommand), `type`, optional `ids` (memory ids) and optional `detail`. Types:

| type | Written when |
|---|---|
| `saved`, `superseded` | `nsit remember` wrote a memory (detail: the quoted first 70 characters of the rule), and retired the one it replaced (detail `by <new id>`) |
| `refused` | `nsit remember` or `nsit retire` refused; detail is a reason class (`duplicate`, `conflict`, `secret (<kind>) in --<flag>`, `progress note`, `missing why`, ...) and ids name the existing memory when there is one |
| `recalled`, `deferred` | memories were injected, or matched but did not fit the per call budget |
| `retired`, `stale`, `revived` | a status change, with its reason |
| `warned`, `blocked`, `secret-blocked` | a guard fired (detail `strike N`); the secret write guard denied a call (detail `<kind> in <target>` only) |
| `held` | Stop held the turn |
| `nudged` | a prompt carried a durable-decision signal: `strong signal: "<clip>"` or `weak signal` |
| `lesson-asked` | a lesson check was asked (detail: the redacted command pair) |
| `steered` | the third identical failure |
| `missed` | the plugin probably should have acted and did not (below) |
| `repeated` | a prompt restated an active memory (section 3, UserPromptSubmit); ids name it, detail `the user restated an active memory`, no prompt text |
| `accepted`, `dismissed` | a proposal (below) was settled by `nsit remember --proposal ID` (detail `as <id>` or `already <id>`) or by `nsit dismiss ID` (detail: the reason); ids hold the proposal id |
| `error` | a hook crashed (redacted message) |

**Probable misses.** Each is logged once:

- a prompt carried a strong or weak signal and the turn really ended (a Stop that does not hold, or the Stop after a hold, with `stop_hook_active`) with no `nsit remember` attempted that turn: `possible rule not saved: "<the 90-character clip>"` for a strong prompt, `possible rule not saved (weak signal, prompt text not kept)` for a weak one;
- a lesson check was asked and the turn ended without `nsit remember`: `lesson not saved: <pair>`;
- a Bash command failed after an active memory whose `scope.commands` or Bash guard matches it was injected in this session: `recalled [id] but the command still failed`, once per memory and session.

**Proposals.** A strong `possible rule not saved: "<clip>"` miss is a proposal: a rule the user stated that may still need saving. Proposals are read from the history, so no prompt text is kept anywhere beyond the clip above. Its id is `p-` plus the first 7 hex characters of the 32-bit FNV-1a hash of the clip, lowercased with spaces collapsed, so the same words missed in several sessions are one proposal, counted once per session. A proposal is waiting until it is accepted or dismissed (by id, for good), until an active memory says the same thing (a near-duplicate of the clip, or either one restates the other) without contradicting it (an active "use pnpm instead of npm" does not settle "use npm instead of pnpm"), or until its last miss is more than 30 days old (misses are grouped first, so an old miss still counts toward a proposal said again recently). History lines with an unexpected shape are skipped; reading proposals never changes what SessionStart returns otherwise. Weak misses and lesson misses carry no rule text and are never proposals.

An attempt counts even when it was refused or denied. Not detected: a rule said in words the classifier does not see as a signal, a memory that should have come up but had no matching scope, and a wrong answer that did not fail a command.

**No secret, ever.** Every `detail` and every notice is redacted (section 5) and clipped. Entries hold ids, counts, relative paths, reason classes and the short clips named above, never a full prompt, never tool output, and for `secret-blocked` only the kind and the target, none of the text. As a last check, a line that still holds a secret after redaction is written without its `detail`.

**Failure proof.** No error while reading or writing the history or building a notice changes what a hook returns or what exit code the CLI gives.

**Viewer.** `nsit history [--missed] [--type T] [--since YYYY-MM-DD] [--id ID] [--limit N] [--json]` prints the newest `N` (default 30) matching entries, newest last, one per line, `MM-DD HH:MM  <type>  [ids] <detail>  (<event>, <session>)`, then one line counting the selection by type. With no history it prints `no history yet`; when filters match nothing, `no matching history entries`. `--json` prints the entries as one JSON array. Exit 0; a bad flag value exits 2.
