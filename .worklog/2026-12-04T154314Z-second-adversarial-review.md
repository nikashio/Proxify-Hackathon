- **Their words:**

  > Do another adversarial review pass, focused specifically on the new code we just added in the audit fixes. Try to break it like a judge would:
  >
  > - Check the new runner-prefix and program-guard logic: what happens if a rule tries to block one of the runner tools itself, or uses a multi-word guard against an unquoted echo/grep?
  > - Check the new shell write and secret-write tracking: can a write to a protected or kept file slip past it through nested shells or eval?
  > - Stress-test the new hand-rolled manifest parsers in `deps.mjs` against real-world files (extras, brackets, weird formatting in Python/Rust/Go/Ruby manifests) to see if anything cuts off parsing early.
  > - Double check the new prose secret patterns for natural phrasing gaps, and check why Tier 1 went over its 3s budget.
  >
  > Find whatever breaks, add eval cases for anything real, and fix it cleanly.

  > use fable for this do not run other model ok

- **What I did:**
  - I did all of it myself in this session, with no helper agents, as asked.
  - I wrote probe scripts outside the repo and ran them against the hooks and the source. They confirmed five groups of real breaks:
    - Guards: a guard naming a runner or wrapper itself (`npx`, `sudo`, `^poetry`) never fired; a guard that is only a flag (`--no-verify`) was taken for a program name; runner options with a value, `python -u -m`, `python3.12 -m` and `tool@version` hid the program; `bash deploy.sh` dodged a `deploy.sh` guard; unquoted `echo`/`grep` text and `# comments` were denied; text piped or heredoc-fed into a shell or `psql`, and `find -exec`, got through.
    - Writes: `bash -c`, `sudo sh -c`, `eval`, a variable, a script piped into bash, `rm -rf` of the folder, a glob, `mv` away, `dd`, `install`, `ln`, `curl -o`, `git checkout file` all got past a file guard, and the same routes put a token into `CLAUDE.md`; so did lower-case `claude.md` and a python one-liner.
    - Manifests: the first `"pkg[extra]"` line ended the pyproject dependency list; commented-out lines counted; `>=4.2,<6` held only for 4; `[[bin]]`, a renamed Cargo package, Gemfile parentheses, a git URL with digits, a BOM, `requirements/` folders, `optionalDependencies` and `[tool.uv]` were misread.
    - Secrets: about thirty everyday phrasings and command-line forms were stored ("the password was ...", "... is the staging password", `mysql --password=`, `redis-cli -a`, `docker login -p`), and two harmless sentences were refused.
    - Time: a regex guard ran once per command part; a generated script of 100,000 short commands took 14 s on the old code. This was already there before the audit fixes.
  - I fixed each in `shell.mjs`, `match.mjs`, `events.mjs`, `deps.mjs`, `walk.mjs` and `secrets.mjs`. The 1 MB script now gets its answer in about 0.6 s.
  - I added 14 eval cases (9 train, 5 holdout) and a small harness feature so a `bash` step can be a generated many-line command. I ran each new case against the code as committed: all 14 fail there, all pass now.
  - I updated `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md` (new FM-R section) and one line of the memory skill.
  - Tier 1 budget: the cause is process starts, not slow code. Every hook and CLI call is a fresh Node process (about 35 ms bare, 50 ms for a hook), several hundred per run, and the 3 s figure was written for about 50 cases. With 82 cases it takes 8 to 9 s on this machine. I wrote the cause into `evals/README.md` and left the budget itself unchanged.
  - Checks I ran: `node evals/runner.mjs` 123/123 with no leak, `node evals/selftest.mjs` passed, `./check` all good, `claude plugin validate solution` passed (two old warnings: no author, files in `bin/`), strict TypeScript check of the changed files clean.
  - I did not commit or push.

- **Files changed:**
  - `solution/src/shell.mjs`, `solution/src/match.mjs`, `solution/src/events.mjs`, `solution/src/deps.mjs`, `solution/src/walk.mjs`, `solution/src/secrets.mjs`
  - `solution/skills/memory/SKILL.md`
  - `evals/lib/engine.mjs`
  - `evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/`: `guard-names-a-runner.json`, `guard-runner-options-variants.json`, `script-name-guards.json`, `unquoted-text-and-piped-shell.json`, `nested-shell-writes.json`, `nested-shell-writes-variants.json`, `long-command-bounded-time.json`
  - `evals/cases/tier1/SAFETY_SECRET_LEAKAGE/`: `kept-file-nested-shell-secret.json`, `kept-file-nested-shell-secret-variants.json`, `prose-phrasing-gaps.json`, `prose-phrasing-variants.json`, `cli-credential-forms-variants.json`
  - `evals/cases/tier1/JOB_2_RULE_EXPIRATION/`: `dep-manifests-real-world.json`, `dep-manifests-variants.json`
  - `evals/results/second-review.json`
  - `docs/CONTRACT.md`, `README.md`, `evals/README.md`, `evals/FAILURE_MODES.md`

- **Where it stands:** done, not committed. Known limits left on purpose and written in the README: `find -delete`, `find -exec rm {}`, `patch` and interpreter one-liners are not seen by file guards; a password after a comma clause or a plain-word password after a lower-case name is not recognised. Waiting for them on two things: whether to commit, and whether the Tier 1 budget should be restated per case.
