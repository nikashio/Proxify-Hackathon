- **Their words:**
  - ok build it

- **What I did:**
  - I logged the work on the task board as T-527.
  - I built the queue of unsaved rules. When a turn with a clearly stated rule ends without a save, the next session tells the user in one dim line that it is waiting, and tells Claude to act on it only when the user asks. `nsit proposals` lists them (the same words from several sessions count as one, with a count), `nsit remember --proposal ID` saves one, `nsit dismiss ID` drops one. A proposal also goes away once an active memory says the same thing, or after 30 days. It is read from the short redacted clip the history already keeps, so no new prompt text is stored.
  - I built the "said twice" fix. A prompt that restates an active memory now tells Claude the memory was not followed and to fix its wording or scope, instead of asking it to save a copy. It logs `repeated`, shows the user a dim line and holds no turn. A prompt that flips a rule ("use npm instead of yarn") still gets the normal nudge. My first matcher missed rules that carry their reason inline and counted "never" as a content word; I fixed both after testing it on example prompts.
  - I added 4 eval cases. The full suite passes 165 of 165 with no regressions. The plugin as it was before fails all 4 new cases. Tokens moved only on one existing case (42 to 76, the longer steer). A TypeScript check shows the same 7 errors as before the change and no new ones. `./check` has no FAIL.
  - I updated docs/CONTRACT.md, README.md, the memory skill, evals/FAILURE_MODES.md (new FM-J1-06) and the case counts.
  - I found that "neon agents" in their first message meant Gemini 4 Neon, which T3 offers. The research had used Opus instead. Codex is disabled here, so I started one Gemini 4 Neon reviewer on the uncommitted change, read only. It has not reported yet.
  - Nothing is committed.

- **Files changed:** solution/src/proposals.mjs (new), solution/src/text.mjs, solution/src/events.mjs, solution/src/cli.mjs, solution/src/history.mjs, solution/src/types.mjs, solution/skills/memory/SKILL.md, docs/CONTRACT.md, README.md, evals/README.md, evals/FAILURE_MODES.md, 4 new cases in evals/cases/tier2/JOB_1_DECISION_PRESERVATION/, this entry.

- **Where it stands:** not finished: built and tested, waiting for the Gemini Neon review before reporting done.
