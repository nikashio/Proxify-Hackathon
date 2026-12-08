**Their words:**
(no new message; the Neon reviewer and then a helper agent finished and I was called back)

**What I did:**
- The Gemini 4 Neon review of the five commits came back DO NOT SHIP with nine findings. Two were blockers: a password typed as a plain argument, and a secret echoed in an error message, could reach the new `failures.jsonl`, `lessons.jsonl` and `history.jsonl`.
- I reproduced the first blocker myself: `redis-cli auth <password>` failing wrote the password into `failures.jsonl` and `history.jsonl`. This came from item 3, which I had specified and accepted.
- I wrote a fix brief aimed at the root cause (the stores must hold no free text) and one Opus helper agent fixed all nine findings. It took about 100 minutes. It reported two older paths it left alone because a locked holdout case depends on them: the history detail of the lesson check quotes the redacted failed command, and the per-session scratch keeps it until the session ends.
- I verified the fixes myself: suite 241/241; over three sessions, three test secrets (a mixed password, a user:pass pair, a plain-word password, including in error text and past 1,500 characters) reached no file; a test that fails, passes, and fails again in a later session no longer gets a "do not retry" line.
- I committed the fixes (89a01b9), not pushed, and started a focused re-check with Gemini 4 Neon, including the two older paths. It is still running; I have not seen its result.

**Files changed:**
- solution/src/learned.mjs, events.mjs, inspect.mjs, match.mjs, first-run.mjs, scratch.mjs
- docs/CONTRACT.md, README.md, evals/lib/engine.mjs
- 9 edited and 6 new case files under evals/cases/

**Where it stands:**
Not finished. Waiting for the Neon re-check. Nothing is pushed and the installed copy of the plugin is not updated.
