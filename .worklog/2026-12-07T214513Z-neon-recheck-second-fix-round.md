**Their words:**
(no new message; the Neon re-check finished and I was called back)

**What I did:**
- The Gemini 4 Neon re-check of the fix commit came back DO NOT SHIP again. It confirmed the first round's fixes (error text, red-green, the empty-project hot path, the path trick, the lockfile claims, wrapper flags), and found three more ways a secret reaches a kept file: the older lesson-check history entries quote the redacted failed command and part of its error (it ran realistic unprefixed keys and plain-word passwords through that path), a word after a flag is kept as a name (`docker compose --password X up`), and MCP tool names skip the token check. It also reported two should-fix items (a flag name that is a key; shapes so short that two different scripts merge into a false "do not retry" warning) and two minor ones.
- I did not reproduce these myself this time; the reviewer listed the exact inputs it ran.
- I decided to stop patching positions and wrote a second fix brief that closes it by construction: a kept word must come from a built-in vocabulary, be verified against the repository, or be a program or flag name under narrow rules; history entries use the same strict shape and no error text; a fuzz test with at least 300 secrets in every position runs with the suite. The brief also covers the stale scratch cleanup and the remaining review items.
- I am starting one Opus helper agent with that brief now. A last Neon pass follows.

**Files changed:**
none in the repo besides this log entry (the brief is in my scratch folder)

**Where it stands:**
Not finished. Second fix round starting; then a final Neon check. Nothing is pushed and the installed copy is not updated.
