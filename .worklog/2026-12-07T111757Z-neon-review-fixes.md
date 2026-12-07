- **Their words:**
  - (no new message; the Gemini 4 Neon review I started finished)

- **What I did:**
  - The Gemini 4 Neon reviewer told me it found 10 problems in the new code and that the 24 Job 1 cases passed. I checked each against the code, and all 10 were real:
    - a malformed history line could crash SessionStart and drop every memory;
    - a rule that flips an active one ("use npm instead of pnpm") was settled as already saved by the opposite rule;
    - an expired or stale memory could still count as restated;
    - a short label before a colon ("Database rule:") matched unrelated prompts;
    - negation was compared on the whole text, so "No, I told you, always ..." was missed and "Don't worry, we decided to edit migrations" was taken as a repeat;
    - numbers and code tokens were matched as substrings ("80" inside "180", `.env` inside `.env.example`), and one shared folder was enough;
    - "Never use X, always use Y" flips were not seen for tools other than package managers;
    - `nsit proposals --json` skipped redaction;
    - the steer could pass the 80-token limit with a long id;
    - the 30-day expiry dropped old misses before grouping them.
  - I fixed all 10:
    - a shared `contradicts()` check in lint.mjs;
    - a stricter `restates()`: the first clause counts only with 3+ words or a code token, negation is compared per clause and conversational negations are ignored, numbers and code tokens must match whole, and every code token must appear;
    - a hardened `pendingProposals()`, redacted JSON output, and a length cap on the steer.
  - I ran each of the reviewer's 18 example inputs and they all come out right now. I added 2 eval cases (the lookalike prompts with a long-id steer, and a flipped proposal with malformed history lines) and tested the expiry with a fixed clock outside the suite.
  - Full suite: 167 of 167, no regressions, selftest passes. TypeScript shows the same 7 errors as before the change. `./check` has no FAIL. The contract, README counts and failure-mode catalog are updated. Board T-527 is marked agent-tested.
  - Nothing is committed.

- **Files changed:** solution/src/lint.mjs, solution/src/text.mjs, solution/src/proposals.mjs, solution/src/events.mjs, solution/src/cli.mjs, docs/CONTRACT.md, README.md, evals/README.md, evals/FAILURE_MODES.md, 2 new cases in evals/cases/tier2/JOB_1_DECISION_PRESERVATION/ (restate-lookalikes-get-normal-nudge.json, flipped-rule-stays-proposed-despite-bad-history.json), this entry.

- **Where it stands:** done and tested, waiting for them: not committed until they say so.
