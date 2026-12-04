- **Their words:**

  > you can make this fix it is ok now
  > and aslo update the installed plugin on both places

- **What I did:**
  - Implemented the three fixes from the third review plus the `npm --version` guard exception and an `Extensions` section in `README.md`:
    1. Scoped `.env*` secret matching so secret-looking keys always count while ordinary config keys (such as `AWS_REGION`, `APP_NAME`, `DB_USER=postgres`, `DB_NAME`) only count when the value itself has credential shape; also added `_HEADER` to location-key exemptions (`CSRF_TOKEN_HEADER=X-CSRF-Token`).
    2. Added PreToolUse self-tamper protection for active guarded memories: direct edits, writes or deletes of guarded memory files are always denied; `nsit retire` or dropping a guard with `--supersedes` is denied unless the current turn's prompt asked to retire or lift a rule/guard (tracked as a boolean in session scratch).
    3. Added prose detection for all-letter passwords/passphrases (excluding ordinary English predicates and dotted code identifiers) and 4-12 digit PINs/access codes (excluding length/duration units).
    4. Exempted bare `--version`/`-v`/`-V`/`--help`/`-h` checks from single-program Bash guards.
  - Added four new eval cases (three train, one holdout) covering FM-R07 through FM-R09 and updated `docs/CONTRACT.md`, `evals/FAILURE_MODES.md` and `README.md`.
  - Verified `evals/selftest.mjs`, all 127 cases on Node 22 and Node 25 (127/127, 0 secret leaks), and `./check` (all PASS).
  - Committed and pushed `main` to `origin`, then updated `~/.t3/projects/nsit-live` on both the Mac mini and the MacBook.

- **Files changed:**
  - `solution/src/secrets.mjs`
  - `solution/src/events.mjs`
  - `solution/src/match.mjs`
  - `solution/src/scratch.mjs`
  - `solution/src/shell.mjs`
  - `docs/CONTRACT.md`
  - `README.md`
  - `evals/FAILURE_MODES.md`
  - `evals/cases/tier1/SAFETY_SECRET_LEAKAGE/ordinary-env-settings-allowed.json`
  - `evals/cases/tier1/SAFETY_SECRET_LEAKAGE/plain-words-and-pins-refused.json`
  - `evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/guard-self-tamper-denied.json`
  - `evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/guard-tamper-and-env-holdout.json`
  - `.worklog/2026-12-04T170322Z-third-review-fixes.md`

- **Where it stands:** done. All 127 evals and `./check` pass, pushed to `origin/main`, and updated on both Macs.
