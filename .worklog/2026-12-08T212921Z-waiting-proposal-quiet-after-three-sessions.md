# Waiting proposal goes quiet after 3 sessions (side chat)

**Their words:**

> 4 that matter, and roughly 120 minor ones on the list.** . can you give me real numers filter not not relevant and ducapltes

> suggested rule is waiting tell me more about this

> ok fix it show 3 sessions then go quiet

**What I did:**

- This was a side chat beside the main thread.
- I listed the open minor findings and grouped them: 113 raw, about 49 distinct once human-language items, fixed ones, repeats of open P1s, machine-only items and duplicates were taken out. I did this from the titles and did not re-run them.
- I explained where the "suggested rule is waiting" line comes from and what testers disliked about it.
- I changed SessionStart so a waiting proposal is mentioned in 3 sessions, then not again; `nsit proposals`, `nsit status` and the review still list it. A new history type, `reminded`, counts the sessions. I wrote an eval case and saw it fail before the fix and pass after.
- I ran the four gates: runner 286 of 286, no FAIL in check. That run also included another session's uncommitted cleanup edits in the same tree (an unused function removed from match.mjs, old files under evals/results deleted).
- I committed only my own files as 0dde9f0 and left the other session's uncommitted changes untouched. Not pushed.

**Files changed:**

- solution/src/events.mjs, history.mjs, proposals.mjs, types.mjs
- README.md, docs/CONTRACT.md
- evals/cases/tier2/JOB_4_ERROR_LEARNING/waiting-proposal-goes-quiet-after-three-sessions.json (new)
- this worklog entry

**Where it stands:**

Done and committed locally, not pushed. Another session's cleanup is still uncommitted in this tree.
