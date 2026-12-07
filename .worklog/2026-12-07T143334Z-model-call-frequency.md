**Their words:**
but this mean we have to run haiku on every singe promt ?

**What I did:**
I answered the question, no code changes. I explained that the model would not run on every prompt: the judge runs only when the existing regex detector flags a prompt, and the miner runs once per session. I corrected my earlier suggestion: a `prompt` hook in hooks.json would fire on every Stop, so the gate has to live in hook.mjs, which then calls `claude -p` itself.

**Files changed:**
none (besides this log entry)

**Where it stands:**
Waiting for them to say whether to build it.
