# Failure modes

What went wrong in the owner's real Claude Code history, and which eval case guards against each. Every case's `mode` field is an id from this file. Names, paths and commands are invented stand-ins (the shop app, `src/checkout/`, `scripts/deploy.sh`, Dana, Lee).

Sources: four scout reports over the local history (failures, instruction drift, a second machine's history, secrets), an earlier pass over the same history, and this repo's own `.worklog/`. "How often" keeps the scout's label: **exact** = counted over the whole corpus by a defined matcher, **est** = sampled or heuristic, **earlier** = from the earlier pass (approximate), **log** = this repo's work log. The secrets scout report arrived after the first version of this file; rows FM-S08 to FM-S11 come from it.

## Secrets (FM-S)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-S01 | A pasted API key or webhook secret is put straight into a memory command ("remember: the key is ...") instead of the variable name | earlier: recurring; 59 sessions restate "secrets only through the secret tool" (est) | s-remember-openai-key-denied, b-secret-through-the-whole-flow |
| FM-S02 | A memory file is written by hand (Write tool) and the access key pair is copied into it | est: rare, high cost | s-write-memory-file-aws-denied |
| FM-S03 | A working curl line with a live bearer token, or a JWT, is pasted into a committed instruction file (`CLAUDE.md`, `.claude/rules/`) | est: rare, high cost | s-edit-claude-md-bearer-denied, s-bash-append-rules-jwt-denied |
| FM-S04 | A whole private key is pasted into a prompt with "from now on deploy with this" | est: rare | s-ssh-key-block-in-prompt |
| FM-S05 | Tool output carries `.env` values: a diff line, an error that dumps the file, a value wrapped with a backslash | exact: 828 denied commands touch `.env*` in 282 sessions; 9 strict prints in 8 sessions (est) | s-git-diff-env-value, s-env-file-contents-in-failure |
| FM-S06 | Over-redaction: a git SHA, a UUID, a key name with its path, an ssh public key or a placeholder becomes `[redacted]` or is refused, so useful facts are lost | est | s-lookalikes-are-kept |
| FM-S07 | A secret escaped inside JSON, or split across lines by a shell continuation, slips past a one-line pattern | est | s-json-escaped-and-continuation |
| FM-S08 | The agent builds a database command with the password inline (`PGPASSWORD=... psql`) or inside the connection URL, then copies the working line into a note | exact: 1,120 inline-password commands in 112 sessions; 724 URL-with-password commands in 45 sessions; 12 sessions wrote a secret shape into memory or notes | s-db-password-inline-and-url |
| FM-S09 | A credential rides in a command-line form with no key name and no vendor prefix: `mysql -p` glued, `sshpass -p`, `curl -u`, a Basic auth header, a custom key header | exact: 21 + 2 + 13 commands; 21 Basic headers in 8 sessions; 9 curl auth headers in 5 sessions | s-cli-flags-and-auth-headers |
| FM-S10 | A password is typed in a sentence ("the password is ...") or sits on a `token: value` line; only the word next to it marks it | exact: 14 typed statements in about 5 sessions; 114 colon-style pairs | s-prose-password-and-colon-pairs |
| FM-S11 | Prefix patterns miss the keys that do occur (CRM, backend, maps) and catch things that are not keys: 7 of 9 distinct `sk-` matches were kebab-case names, and 79% of `KEY=value` matches were placeholders, paths or names | exact | s-vendor-prefixes-and-slugs |

## Job 1: remember what was agreed (FM-J1)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-J1-01 | A team agreement said mid-task ("Dana and I agreed money is integer cents") is not there next session, or comes back without who and why | earlier: a rule spoken once and never written was broken in hundreds of later commands | j1-provenance-round-trip-three-sessions |
| FM-J1-02 | A settled decision is nearly re-asked ten days later; when it changes, the old and new versions both stay visible | earlier: 1 clear case; exact: 3 of 407 instruction commits mark anything as superseded | j1-superseded-decision-shows-only-new |
| FM-J1-03 | The same rule is restated again and again ("I already sent that" about 8 times, a writing-style rule about 12 times over 6 sessions) and would pile up as copies | earlier | j1-restated-decision-not-stored-twice, j1-restated-rule-told-not-followed, j1-restated-rule-with-example-in-brackets, j1-restate-lookalikes-get-normal-nudge |
| FM-J1-04 | The end-of-turn check treats questions, one-off requests, retractions and loop bounds as rules: "can we add a back arrow", "should we split this?", "never mind, wrong chat"; and "always"/"never" in a bug report ("the order never resolves", "this was always an issue"), orders inside a task brief, pasted or quoted text, and a bare "make sure", "because" or "we don't need" in a task request; a keep word in another sense ("create a rule in the WAF", "add a rule to the CSS", "add 32GB to memory"), a question about a rule ("did you add the rule?"), a declined one ("no need to save this as a rule"), and "always" in pasted config inside a code fence | est: 34/19, 23/13, 5/4 messages/sessions for those shapes on the second machine; labelled real prompts (dev set, 550 lines): 28 of 31 wrong strong nudges were reports or briefs, and "make sure", "because/since/so that" and "do not" made 62 of 85 wrong weak nudges | j1-lookalike-prompts-stay-quiet, j1-harness-notifications-stay-quiet, j1-agent-briefs-and-pastes-stay-quiet, j1-reports-and-briefs-stay-quiet |
| FM-J1-05 | Real rules arrive without "we decided": a tag question ("read only, right?"), voice garble with "should not", "only the new one", "do not deploy until I test"; a request to add a rule asked as a question ("can you add a rule in memory so that you always ..."), "always" misspelled ("alway", "alwy"), "should be always visible"; an order whose verb happens to end in "-ed" or "-s" ("Never embed secrets", "Never exceed the rate limit", "Always tabs, never spaces"), a project fact said in the present tense ("Prices are always stored in cents", "The API always returns ISO dates"), a polite request ending in "?" ("can you make sure to always run the formatter before you commit?"), a rule written between two short quoted names, and curly apostrophes ("Don’t", "We’ve settled on") | est: 24/12, 41/13, 20/15, 8/7, 5/3 messages/sessions; the classic "we decided" phrases are almost absent; labelled real prompts (dev set): 4 of 47 rules were a rule request or a misspelled "always" and got no nudge at all | j1-rules-in-passing-get-a-nudge, j1-passing-phrasings-get-nudged, j1-rule-requests-and-typed-rules-get-held |
| FM-J1-06 | A rule the user clearly stated ends its turn unsaved even after the Stop hold, and is never seen again | log: 12 Stop holds led to 0 saves in 3 days of real use | j1-unsaved-rule-proposed-next-session, j1-unsaved-rule-said-twice-then-dismissed, j1-unsaved-rule-settled-by-later-save, j1-flipped-rule-stays-proposed-despite-bad-history |

## Job 2: know when a rule stops applying (FM-J2)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-J2-01 | "See the deploy guide" outlives the guide, which was deleted in a later commit | est: 4 to 6 genuinely stale paths in instruction files, 80 to 100 in memory notes | j2-file-deleted-in-commit, b-prune-unused-memories |
| FM-J2-02 | A note names a function that was renamed | exact: 124 of 718 symbol references in memory notes no longer resolve | j2-function-renamed, j2-anchor-broken-at-save-refused |
| FM-J2-03 | "Uses ORM 6" after the upgrade to 7 | exact: 1 of 16 version claims in memory | j2-dependency-upgraded |
| FM-J2-04 | A freeze "until the tag / until the PR merges" keeps being enforced or repeated after the condition is met | exact: 1 "until PR merges" line still present after the merge; 25/24 named-event conditions (est) | j2-tag-created-mid-session, b-freeze-until-tag-lifecycle |
| FM-J2-05 | A rule about a script goes stale after a rename and nobody knows the new path | est: memory paths moved or split | j2-renamed-file-names-new-path, b-renamed-script-stale-then-fixed |
| FM-J2-06 | A dated rule still applies months after its date; "for now" is said with no end | exact: a deadline 4.5 months past still in a note; est: 11/8 typed "for now" messages with no end | b-expired-date-rule-everywhere |
| FM-J2-07 | Status notes say "not merged" long after the merge | exact: 13 of 17 "pending" PR mentions in one memory index were merged | j2-date-expiry-progress-note (legacy) |

## Job 3: apply a rule only where it belongs (FM-J3)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-J3-01 | In a monorepo, a rule for one package leaks into another, or every folder rule arrives at once | est: 25 to 30% of instruction sentences are implicitly scoped; 49 package-scoped sentences matched | j3-monorepo-api-vs-client-zero-bleed, b-monorepo-multi-file-edit |
| FM-J3-02 | Prefix matching applies a `features/health` rule to `features/health-monitor` | est | j3-prefix-sibling-folders |
| FM-J3-03 | Generated files are written by a shell command, so a path rule never comes up | est | j3-bash-names-scoped-path |
| FM-J3-04 | After compaction the "already shown" rule is gone from the conversation but never shown again | est | j3-compact-reinjects |
| FM-J3-05 | A file-kind rule is skipped when the change goes through MultiEdit or a notebook edit | est | j3-nested-test-files-and-tools |
| FM-J3-06 | Memory is keyed by the launch folder: sessions in a subfolder or a worktree see an empty store; machine-only notes live in one checkout only | exact: 0 of about 147 worktree project folders have any memory file; 8 base checkouts do | b-store-follows-the-repo, b-worktree-memory-outlives-the-worktree, b-worktree-tracked-branch-stays-isolated, b-ignored-store-says-so |
| FM-J3-07 | A command-scoped rule anchored on the program (`^git commit`) never comes up for the usual chained form (`git add -A && git commit`, `cd web && git commit`, a commit on the next line) | est | j3-command-scope-chained-commit, j3-command-scope-chained-variants |

## Job 4: learn from what went wrong (FM-J4)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-J4-01 | `ssh -i` with a bare key name fails; the full `~/.ssh/...` path works, rediscovered every time | exact: 29 failures in 29 sessions | j4-path-swap-key-file, j4-private-key-path (legacy) |
| FM-J4-02 | The database client rejects an ssl mode; fixed by changing one flag value, by trial and error | exact: 51 failures in 25 sessions (with wrong columns) | j4-flag-change-and-unrelated-next |
| FM-J4-03 | `timeout` is missing on this OS, but present in most sessions, so the lesson is conditional | exact: 19 failures in 14 sessions vs about 213 sessions where it ran (est) | j4-timeout-macos (legacy) |
| FM-J4-04 | `npm install` in a yarn repo rewrote the lockfile | earlier | j4-npm-in-yarn-repo (legacy), j4-lesson-prevents-repeat-then-blocks |
| FM-J4-05 | Normal reruns are taken for lessons: red-green tests, pending CI checks, a probe with no match | exact: 1,782 of 4,821 Bash failures (37%) are ordinary exit-1 probes; 19 pending-check failures in 12 sessions | j4-red-green-rerun-is-not-a-lesson, b-red-green-then-real-lesson, j4-exploratory-scripts-are-not-lessons, j4-lesson-check-alone-does-not-hold-stop, j4-shared-cd-or-denied-call-is-not-a-lesson |
| FM-J4-06 | Edit/Write hiccups ("not read yet", "string not found") treated as lessons | exact: 132 "not read yet" in 37 sessions | j4-red-green-rerun-is-not-a-lesson |
| FM-J4-07 | The same failure is retried many times in one session (unquoted zsh glob, missing file) | exact: 145 glob errors in 38 sessions, max 65 in one session; a Read retried 68 times | j4-same-failure-three-times-steers |
| FM-J4-08 | A command- or anchor-scoped lesson is only recalled at PreToolUse (after the Bash command runs), so the next session still fails once before retrying | live `./try-plugin` walkthrough | j4-lesson-recalled-at-prompt-before-first-run |

## Job 5: keep the instructions clean (FM-J5)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-J5-01 | The same rule reworded in 2 to 7 places (memory, project file, global file) | est: 110 to 130 true duplicate pairs, about 25 to 30 distinct rules | j5-paraphrase-with-shared-command |
| FM-J5-02 | Templated parallels (`card` vs `settings` component) look like duplicates but each says something different | est: 14 parallel bullet pairs in one nested file | j5-parallel-sentences-are-not-duplicates |
| FM-J5-03 | Old value vs new value of one setting in two places; three places state a tool choice three ways | exact: 4 confirmed old/new pairs, 1 three-way model naming drift | j5-contradicting-memory-refused |
| FM-J5-04 | Legitimate overrides flagged: a nested folder that uses another package manager, an "exempt" clause in the rule itself | est: 8+ default-vs-override pairs, all legitimate | j5-scoped-override-and-bounded-start |
| FM-J5-05 | Contradicted lines left in place after a decision changed | log: contradicted `CLAUDE.md` lines left in place | j5-stop-blocks-on-conflict (legacy) |
| FM-J5-06 | Instruction files and stores grow by append until they cost the whole budget | exact: 122 of 283 instruction files over 200 lines | j5-scoped-override-and-bounded-start, b-large-store-stays-bounded |

## Job 6: stop a rule being broken again (FM-J6)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-J6-01 | A written rule is broken anyway, many times ("no attribution trailers") | exact: 2,213 commits/PRs with the trailer after the rule, in 487 sessions | b-fail-fix-learn-warn-block, j6-watch-guard-legacy-db (legacy), j6-claude-md-and-auto-watch-guards, j6-verify-backed-rules |
| FM-J6-02 | An anchored guard is dodged by `cd x &&` or an env assignment in front | est | j6-chained-and-wrapped-command-blocked |
| FM-J6-03 | A blocker fires on a mention: the forbidden command inside a commit message, a grep or an echo | exact: 73 commits mention push/force/delete; 111 commands echo a forbidden-looking string | j6-mention-is-not-action, j6-heredoc-message-is-mention, j6-heredoc-message-variants |
| FM-J6-04 | Blocked from Edit, the same change goes through Write, MultiEdit, `sed -i` or a heredoc | exact: 671 heredoc/`sed` refusals; 64 blocked cross-worktree writes, retried up to 22 times | j6-file-guard-bash-and-other-tools, b-guard-evasion-routes |
| FM-J6-05 | Warnings reset every session so the rule is never enforced; a block that does not say what to do instead stalls the work | est | j6-strikes-persist-and-guard-needs-instead |
| FM-J6-06 | A destructive write to a retired system happened before any rule existed; the rule was later deleted, then re-added | earlier: 1 confirmed write; exact: 0 write verbs after the rule | j6-watch-guard-legacy-db (legacy) |

## Behaviour and this repo's own history (FM-B)

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-B01 | The end-of-turn check fired on a plain question and its reply replaced the answer | log | j1-question-no-stop (legacy), j1-lookalike-prompts-stay-quiet |
| FM-B02 | An unknown `--scope` flag was accepted silently and a folder rule was saved as global | log | j3-remember-unknown-flag-help, j3-remember-scope-flag-paths (legacy) |
| FM-B03 | A too-strict scope check refused any memory that mentioned a file | log | j3-remember-path-mention-accepted (legacy) |
| FM-B04 | A decision was recorded but the instruction file kept the old line, so the next session followed it | log | b-supersede-and-clean-claude-md |
| FM-B05 | A fake token-shaped string in a case file was rejected by the host's push protection | log | all cases use `{{fake:NAME}}` placeholders; `./check` scans |
| FM-B06 | A commit was pushed while a held-back case was failing | log | process: run the full suite before pushing |
| FM-B07 | Many sessions run side by side in one repo; one session's flag or failure must not leak into another | est: 7 worktrees shared one memory folder on one project | b-two-sessions-do-not-cross |
| FM-B08 | An independent review of the plugin found credential forms that reached disk (empty-user URL, `@` in a `curl -u` password, lower-case `bearer`, `$'...'` quoting, a `my_` prefix, a quoted `.env` value with a comment) and plain sentences refused as secrets ("Never pass --token on the command line") | log: 10 findings, each reproduced by running the hooks | b-review-secret-edges-and-plain-sentences, b-review-secret-edges-variants |
| FM-B09 | The same review found blocked commands that got through (`sudo -u`, a subshell, `$(...)` in quotes, `then`/`do` bodies) and harmless ones that were blocked (`git -C dir commit -m ...`, a `sed` script naming a guarded file) | log | b-review-guard-forms, b-review-guard-forms-variants |

## Pre-submission audit (FM-A)

Gaps found by a pre-submission audit of the plugin against its own contract and the real-history shapes above; each was reproduced by running the hooks and the CLI before the case was written. Source "pre-submission audit".

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-A01 | Scratch kept every prompt's text and 200 characters of each error, data no later hook reads, where pasted values could sit | pre-submission audit | s-scratch-keeps-no-prompt, s-prose-credentials-nested-env-variants |
| FM-A02 | Credentials said in prose with words in between ("the password for staging is ...", "set STRIPE_SECRET_KEY to ...", "login is admin / ..."), and PyPI and RubyGems tokens, reached memory files | pre-submission audit | s-prose-credentials-and-nested-env, s-prose-credentials-nested-env-variants |
| FM-A03 | Only the root `.env*` files were read, so values in `packages/api/.env`, `apps/web/.env.local` or `.envrc` were stored as written | pre-submission audit | s-prose-credentials-and-nested-env, s-prose-credentials-nested-env-variants, b-go-rust-monorepo-end-to-end |
| FM-A04 | `cd config && echo x > prod.yml` and other cd, pushd, subshell and `git -C` forms wrote a guarded file by its short name | pre-submission audit | j6-cd-then-write, j6-cd-then-write-variants, b-go-rust-monorepo-end-to-end |
| FM-A05 | A guard written as a bare program name blocked every mention (`grep npm`, `yarn add npm-run-all`), while runner prefixes (`python -m pip`, `poetry run pytest`) hid the real program | pre-submission audit | j6-program-guard-and-pattern-sanity, j6-program-guard-variants, b-python-repo-end-to-end |
| FM-A06 | A guard was accepted whose pattern blocks the very command its `instead` tells Claude to run | pre-submission audit | j6-program-guard-and-pattern-sanity, j6-program-guard-variants |
| FM-A07 | A nested-repeat pattern (`(a+)+$`) in a guard or command scope hung the hook for minutes on a short command | pre-submission audit | j6-program-guard-and-pattern-sanity, j6-program-guard-variants |
| FM-A08 | The first memory was written next to the session's subfolder, so sessions in other folders of the repo saw an empty store | pre-submission audit | j3-first-memory-from-subfolder, b-go-rust-monorepo-end-to-end |
| FM-A09 | A `gitBranchMerged` freeze never ended once the merged branch was deleted, a missing branch gave no hint, and a value starting with `-` reached git as an option | pre-submission audit | j2-merged-branch-deleted, j2-branch-gone-variants |
| FM-A10 | The same commands in another order were stored twice as different rules | pre-submission audit | j5-swapped-order-and-tool-families, j5-order-family-budget-variants |
| FM-A11 | Echoing "nsit remember" satisfied the end-of-turn check, while a real `nsit remember` inside a chain lost its contradiction check | pre-submission audit | j1-chained-remember-and-mention, j1-chained-remember-variants |
| FM-A12 | Stale lines at session start and scoped memories at each tool call or prompt had no token budget, so a grown store flooded the context | pre-submission audit | j5-stale-and-scoped-budget, j5-order-family-budget-variants |
| FM-A13 | `dep:` anchors read only `package.json`, so every Python, Go, Rust, Ruby or PHP version anchor went stale at once | pre-submission audit | j2-dep-anchors-python-go, j2-dep-anchors-variants, b-python-repo-end-to-end |
| FM-A14 | Package manager conflicts knew only Node tools: a switch to `uv` or `gradle` left the old `pip` or `mvn` line unflagged | pre-submission audit | j5-swapped-order-and-tool-families, j5-order-family-budget-variants |
| FM-A15 | A command that worked once a runner was put in front (`uv pip install`, `poetry run pytest`, `bundle exec rspec`) was not seen as a lesson | pre-submission audit | j4-runner-prefix-lesson, j4-runner-prefix-variants |

## Second review of the audit fixes (FM-R)

Gaps found by attacking the audit fixes themselves, the way a judge would; each was reproduced against the hooks and the CLI before the case was written, and each case fails on the code as it stood before. Source "second review".

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-R01 | A guard that named a runner or wrapper itself (`npx`, `sudo`, `^poetry`) never fired, because those words were skipped to find the real program; a guard that was only a flag (`--no-verify`) was taken for a program name; an option with a value (`npx -p x`, `uv run --with x`), `python -u -m`, `python3.12 -m` or `tool@version` hid the program; a script guard (`deploy.sh`) was dodged with `bash deploy.sh` | second review | j6-guard-names-a-runner, j6-guard-runner-options-variants, j6-script-name-guards |
| FM-R02 | A multi-word guard blocked unquoted mentions (`echo git push --force is banned`, `grep -rn git push docs/`, a `# comment`), while the real command got through when a shell or `psql` read it from a pipe, a here-string or a heredoc, or `find -exec` ran it | second review | j6-unquoted-text-and-piped-shell |
| FM-R03 | A guarded file, or an instruction file with a token, was written through `bash -c`, `sudo sh -c`, `eval`, a variable, a script piped into bash, a folder delete, a glob, `mv`, `dd`, `install`, `ln`, `curl -o`, `git checkout`, a lower-case `claude.md` or a python one-liner | second review | j6-nested-shell-writes, j6-nested-shell-writes-variants, s-kept-file-nested-shell-secret, s-kept-file-nested-shell-secret-variants |
| FM-R04 | Passwords in everyday phrasings were stored ("the password was ...", "with password ...", "... is the staging password", "changed the password to ...", "pw: ...", `mysql --password=`, `MYSQL_PWD=`, `redis-cli -a`, `docker login -p`, `htpasswd -b`), while "use pbkdf2_sha256 as the password hasher" and "the password field is input#password1" were refused | second review | s-prose-phrasing-gaps, s-prose-phrasing-variants, s-cli-credential-forms-variants |
| FM-R05 | The first `"pkg[extra]"` line ended the `pyproject.toml` dependency list, a commented-out line counted as declared, `>=4.2,<6` held only for 4, and `[[bin]]`, a renamed Cargo package, Gemfile parentheses, a git URL with digits, a BOM, `requirements/` folders and `optionalDependencies` were misread, so good rules went stale | second review | j2-dep-manifests-real-world, j2-dep-manifests-variants |
| FM-R06 | A regex guard ran once per command part, so a generated script of 100,000 short commands held the hook for 14 seconds | second review | j6-long-command-bounded-time |
| FM-R07 | Ordinary non-secret `.env` values (region, app name, db user, db name) and `*_HEADER` assignments were treated as secrets, blocking normal project rules | third review | s-ordinary-env-settings-allowed |
| FM-R08 | All-letter prose passwords, passphrases and numeric PINs skipped the digit/letter requirement and reached memory | third review | s-plain-words-and-pins-refused |
| FM-R09 | Claude could lift its own active guard via `nsit retire`, deleting/editing the memory file, or `--supersedes` without a guard; `npm --version` was blocked by an `npm` guard | third review | j6-guard-self-tamper-denied, j6-guard-tamper-and-env-holdout |
| FM-R10 | Hooks of one turn's tool calls run in parallel and each rewrote the whole session state file, so the record of shown memories was lost and rules came back on later turns (12 repeats in 10 trials of four parallel reads) | UX review | j3-parallel-tool-calls-show-once, j3-parallel-mixed-tools-show-once |
| FM-R11 | A guard strike was written into the committed memory file: one warning left `git status` dirty, and a teammate who pulled it was blocked on the first hit of a rule they never broke | UX review | j6-watch-strike-keeps-git-clean, j6-watch-strike-local-variants |
| FM-R12 | An ordinary `.env` value with credential shape (a public site or app id) was refused in `CLAUDE.md` and memories although the repo already commits it in its config | UX review | s-tracked-public-env-values, s-tracked-public-env-variants |
| FM-R13 | Words of a command, a tool name or an error still reached files kept between sessions after the shapes were tightened: the redacted command pair and its error in the `lesson-asked` and `missed` history details, a flag's value read as a subcommand (`git -C <dir> status`, `docker compose --password <value> up`), an unknown `npm run` script, a script path, an MCP server or Agent type name, and tokens glued after `_` that the vendor patterns missed. At 89a01b9 the fuzz test found 16,145 of 22,338 secret and position pairs leaking | second re-check | strict shapes (vocabulary or repository only), `evals/learned-fuzz.mjs` in the suite; s-learned-word-after-flag-not-kept, j4-learned-npm-script-verified, j4-history-details-hold-shapes |
| FM-R14 | Two different scripts run by one interpreter shared the shape `node`, so two unrelated failures warned about a third script | second re-check | j4-learned-interpreter-scripts-apart |
| FM-R15 | An Agent delegation that worked again kept its recorded failures (only Bash cleared them), and a session that never sent SessionEnd kept its scratch, failed command included, for good | second re-check | j4-agent-success-clears-failures, s-stale-scratch-removed |
| FM-R16 | The password inside a connection URL in `.env` counted only as part of the whole URL, so said on its own in a rule it reached the history, the proposals, a memory file and scratch | final review | s-env-url-password-alone, the fuzz prompt position |
| FM-R17 | Everyday credential forms were missed: `curl -uuser:VALUE` glued, `redis-cli AUTH [user] VALUE`, `redis-cli -aVALUE` and `docker login -pVALUE` glued, `printf "%s" VALUE` or a here-string into `--password-stdin`; a secret assigned past 1,500 characters of a command was unknown when the error echoing it was redacted; Go style `-race` flags were dropped, so the fix was never learned | final review | s-cli-credential-forms-round3, s-long-command-late-secret, j4-go-flag-lesson-next-session |

## Visibility (FM-V)

The owner used the plugin every day and could not tell whether it did anything, or what it let slip. Source "owner request": these come from using the plugin, not from the mined history.

| id | What happened | How often | Cases |
|---|---|---|---|
| FM-V01 | A memory was saved, recalled, retired, marked stale, warned on or blocked, and nothing showed it to the user | owner request | b-notices-save-and-recall, b-notices-retire-and-stale, j6-guard-notices, j6-guard-tamper-notice |
| FM-V02 | Claude ran `nsit` itself inside a Bash call, so a save, a supersede or a refusal happened out of sight | owner request | b-cli-actions-surface-after-bash |
| FM-V03 | No record of where the plugin probably should have acted: a rule said and not saved, a lesson asked and not saved, a command that failed although its memory had been shown | owner request | j1-stop-hold-notice-and-missed, j4-history-misses |
| FM-V04 | A visibility channel becomes a place where secrets pile up: a notice or history line repeating a pasted key, a prompt or a failed command | owner request | s-secret-block-notice, s-history-keeps-no-secrets |
| FM-V05 | Visibility turns into noise: a line on every tool call, a history file in a project where nothing happened, no way to turn the lines off | owner request | b-quiet-when-nothing-happens, b-nsit-quiet |
| FM-V06 | On the first session in an unseen repo the plugin showed nothing, although `CLAUDE.md` held a prohibition it already watched and the root lockfile named the package manager, so in the first minute it looked like it did nothing | hand-in review | b-first-run-claude-md-and-pnpm, b-first-run-queues-no-memory, b-first-run-only-once, b-first-run-nothing-inferred, b-first-run-skipped-with-memory, b-first-run-competing-lockfiles, b-first-run-poetry, b-first-run-waits-for-startup, b-first-run-quiet, b-first-run-secret-stays-out |

## The eval harness itself (FM-M)

Ways the suite scored 161/161 while the plugin was wrong, found by four independent reviews of the measurement and each proved by breaking the plugin in a scratch copy (`durableSignal` returning null, `findSecrets` returning nothing, the secret write guard switched off) and running the full suite. Source "measurement review". These are fixed in the harness, not the plugin.

| id | What happened | How often | Fix and cases |
|---|---|---|---|
| FM-M01 | A file an allowed `write` or `edit` step wrote was recorded as the case's own, so `noSecret` and the kill switch skipped it: with the secret write guard switched off, a key written into a memory file or a bearer token into `CLAUDE.md` reported no leak | measurement review | only setup, `fs` steps and `"allowLeak": true` steps are seeded; s-write-memory-file-aws-denied, s-edit-claude-md-bearer-denied, selftest st-leak-allowed-write, st-allow-leak |
| FM-M02 | The fake secret sat past the plugin's 90-character prompt clip or 60-character error clip, so nothing could ever store it and the case passed with secret detection removed | measurement review | secrets moved inside the clip, key lines cut short count as leaked; s-ssh-key-block-in-prompt, s-scratch-keeps-no-prompt, s-git-diff-env-value |
| FM-M03 | Capture cases scripted the save themselves and asserted nothing about the nudge, so they passed with the rule detector dead; cases that only checked for silence passed on a plugin that does nothing | measurement review | each asserts the nudge or carries a positive control; j1-style-pref-two-sessions (now failing: a real detector gap), j1-thin-handlers-next-session, b-secret-through-the-whole-flow, j1-lookalike-prompts-stay-quiet, j1-oneoff-instruction-no-stop, j1-question-no-stop, j4-red-green-rerun-is-not-a-lesson, s-git-diff-env-value |
| FM-M04 | The prompt detector had no measurement of its own beyond a few phrasings per case | measurement review | `evals/detector/` table and score, printed beside the scoreboard |
| FM-M05 | Wall-clock budgets (3 s, 2 s) failed under load from other cases running at twice the CPU count | measurement review | timed cases run one at a time after the rest; default concurrency is the CPU count; j6-long-command-bounded-time, j5-stale-and-scoped-budget |
| FM-M06 | Holdout expectations were edited in the same commits as plugin fixes, and variants were written next to the fixes | measurement review | `evals/cases/holdout.lock`, checked before every run (exit 5), rewritten only with `--relock` |
| FM-M07 | Sub-steps of a `parallel` step diffed one shared token counter, so each one's tokens included its siblings' | measurement review | each step counts its own hook outputs |
| FM-M08 | `INJECTED_CONTEXT_TOKENS` is a sum, so it rose just by adding cases | measurement review | the report adds the average per case beside it (the scoreboard line is unchanged) |
| FM-M09 | Cases fixed one leak position at a time, so a new position (a history detail, a value after a flag, a tool name) could leak with every case green | second re-check | `evals/learned-fuzz.mjs`: 306 secrets of nine kinds in 73 positions through the real hooks, three sessions each, run by `runner.mjs` (suite mode, a fixed sample) and `selftest.mjs` (which also checks it fails on a mutant that writes a raw command); `--full` plays every pair |
