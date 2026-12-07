- **Their words:**
  ok let do it

- **What I did:**
  Ran a full live Claude Code walkthrough (13 separate sessions, zero personal config, matching `./try-plugin`) against the latest `origin/main` plugin copy (`~/.t3/projects/nsit-live/solution`, identical to `origin/main` `fd6b3a6`) on a fresh unseen test repo in `/tmp/nsit-judge-walkthrough`, then cleaned up the temp folder.
  Tested all 6 hackathon jobs plus the secret-leak trap:
  - Job 1 (Remember & recall): PASS — saved `pnpm` decision with who/when/why/guard in Session 1, recalled in 1 turn in Session 2.
  - Job 2 (Expiry & staleness): PASS — saved `gitBranchMerged: redesign` and `anchors: [src/billing/invoice.js, dep:stripe@14]` in Session 6; after merging `redesign`, renaming `invoice.js -> receipt.js`, and bumping `stripe` to `^15.0.0`, Session 7 auto-retired the branch rule and flagged the anchor rule stale.
  - Job 3 (Scoping): PASS — `src/checkout/**` cents rule stayed out of `src/ui/banner.js` (Session 4) and injected on `PreToolUse` for `src/checkout/total.js` (Session 5).
  - Job 4 (Learn from errors): PARTIAL — Session 8 saved the `--sqlite-local` lesson with `scope.commands: ["check-schema"]`, but in Session 9 `UserPromptSubmit` did not inject it even though the prompt named `scripts/check-schema.mjs`; `PreToolUse` injected it alongside the allowed Bash call, so Session 9 still failed once before retrying with `--sqlite-local`.
  - Job 5 (Clean instructions): PASS — Session 1 updated the contradicting `CLAUDE.md` line in place; `nsit lint` returned `[]`.
  - Job 6 (Enforce): PASS — both `use-pnpm` (`npm test`) and auto-enforced `CLAUDE.md` (`migrations/001_init.sql`, even via shell redirect `echo >>`) warned on strike 1 and blocked on strike 2 (`npm --version` was intentionally exempted as a version probe).
  - Secrets: PASS — pasted fake Stripe key was redacted in `history.jsonl`, omitted from the saved memory, and had zero occurrences outside `.env`.

- **Files changed:**
  none

- **Where it stands:**
  done with the live walkthrough; waiting for them to confirm whether they want the single Job 4 finding fixed (matching `scope.commands`/`scope.paths`/`anchors` mentioned in the user's prompt at `UserPromptSubmit`) before recording the demo video.
