# How the session-end review works and how it was tested

**Their words:**

> ad how does end seassion review call work was it test the one that we jsut build ?

**What I did:**

- I explained the flow from what is in the code and this chat: the SessionEnd hook starts a detached process, which sends the typed messages (secrets redacted) and the saved rules to one `claude -p` call and saves up to 3 rules through `nsit remember`.
- I said how it was tested: with a stand-in for the model in the selftest, one live run by me, the builder's 9 live sessions, and the round 3 testers' sessions. I said plainly that no live session has yet shown it saving a rule the session itself missed.
- I changed no code and ran no tests.

**Files changed:**

- this worklog entry

**Where it stands:**

Done as an answer. Four worklog commits are not pushed; the Mac mini update is still blocked.
