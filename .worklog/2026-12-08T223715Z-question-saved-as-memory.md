# A question was saved as a memory

- **Their words:**

  > [screenshot of the "memory: saved [plugin-detection-must-stay-language-agnostic]" notice] So here, this was a question, right? And it, it was saved as a memo.

- **What I did:**
  - I checked `src/events.mjs:529-549`. Their previous message got the weak-signal note ("If this states a lasting project rule or decision, record it ... otherwise ignore this note"), not the strong one, so the plugin did not save anything by itself.
  - The decision to run `nsit remember` was mine; I read their question as a rule. I retired the memory with `nsit retire` and gave the reason.

- **Files changed:** `.claude/memory/plugin-detection-must-stay-language-agnostic.md` (now retired; ignored by git on this machine).

- **Where it stands:** done. The 4 fixes are still waiting for their go.
