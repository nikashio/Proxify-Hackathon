- **Their words:**
  - 1. are we not alreayd doing this ?

- **What I did:**
  - I read the UserPromptSubmit handler in `solution/src/events.mjs`, the duplicate refusal in `solution/src/cli.mjs` and the repeat detection in `evals/flywheel/collect.mjs` to check what already happens when the user says a saved rule again.
  - Answer: partly. The daily flywheel report already finds the same rule said in two sessions, after the fact. During a session, a repeated rule only gets the general "record it" nudge. If Claude tries to save it, `nsit remember` refuses it as a duplicate and logs that. Nothing tells Claude that the rule already existed and was not followed, and nothing is logged when Claude does not try to save it.
  - I told them the gap is smaller than the report made it sound and gave my recommendation. No helper agents were used.

- **Files changed:** this entry only.

- **Where it stands:** waiting for them to decide whether to build the narrowed version or start with the proposal queue.
