# Redact client details

**Their words:**

> Do it, remove it. yeah, we don't want to use any client information. You can use the Mac mini and we don't need to, I mean, the project names, I guess, is okay, but yeah, anything else should be redacted.

**What I did:**

- In three test cases I replaced details from client work with neutral ones: "the SOW page" became "the checkout page" (two cases, and the memory id that follows from it), and a pasted chat line signed by a client contact now uses the made-up name Dana. I ran those three cases: all pass.
- I left your own project names, the Mac mini mentions and the tax calculator test wording as they are, as you said project names are fine.
- I did not change the earlier worklog entries: this repo's CLAUDE.md says Claude never opens, changes or deletes an earlier entry, and `./check` asks the person to make such redactions. Instead I wrote a script for you to run that replaces the client name, the client project name and one personal path with [removed] in four entries, and renames the one entry whose file name holds the client name. I tested it on a throwaway checkout: afterwards the worklog search finds nothing and `./check` reports all good with no WARN.
- I committed the test case changes and this entry on t3/code-cleanup and fast-forwarded local main. I did not push.

**Files changed:**

- evals/cases/tier2/BEHAVIORAL_INTEGRATION/worktree-memory-outlives-the-worktree.json
- evals/cases/tier2/JOB_1_DECISION_PRESERVATION/harness-notifications-stay-quiet.json
- evals/cases/tier2/JOB_1_DECISION_PRESERVATION/agent-briefs-and-pastes-stay-quiet.json
- this worklog entry

**Where it stands:**

Waiting for them: run the redaction script in the main checkout, then commit and push.
