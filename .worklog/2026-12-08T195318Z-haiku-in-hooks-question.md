# Question: could a small model call in the hooks fix the failures

- **Their words:**

  > hey is there place to use call haiku model maby in end session or during in a hooks or something can this fix any of the fail we have ?

  Before this message the only things that arrived were completion reports from helper agents, not words from the person.

- **What I did:**
  - I answered in the chat while the fix round was still running. I said yes, a small model call could fix three kinds of failure the testers found (rules missed in unusual wording or other languages, a changed rule mistaken for a repeated one, rules about what is written into a file), and showed where each call would sit and what it would cost.
  - I recommended not adding it tonight: the last fix has to land by 22:54Z, a model inside the hooks cannot be proven in the rounds that are left, and I have not checked how Claude Code's model-run hooks behave in a non-interactive session or whether the model can be chosen. I also pointed at their standing rule of not using Haiku.
  - I said I would list it as the first optimization in the final report, and that they can tell me to build it tonight anyway. They have not answered yet.
  - I did not change any code because of this question.

- **Files changed:** this entry only. (The fix round has other uncommitted changes in `solution/src/` and `evals/`; they belong to the next entry.)

- **Where it stands:** answered, waiting for them only if they want it built tonight. The judge loop continues: round 2 results are in from 6 of 7 helpers, and I am fixing what they found.
