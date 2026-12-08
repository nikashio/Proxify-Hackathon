# Are opposites detected by a hardcoded list or by a model

- **Their words:**

  > Or is it like to classify hardcoded list of opposites, or is it not using LLM intelligence to detect that?

- **What I did:** I answered from the code I read last turn: the save-time check is fixed word rules with no model, and the only model use is the end-of-session review, which flagged the snake_case rule as outdated in the Job 5 test but does not refuse or retire anything. I laid out the option of having Claude itself judge contradictions at save time. I changed no code.

- **Files changed:** this entry only.

- **Where it stands:** done. The 4 fixes are still waiting for their go.
