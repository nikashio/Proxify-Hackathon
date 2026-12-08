# The four fixes with Claude making the judgement calls

- **Their words:**

  > Yeah, let's build this way, but now describe how each of these fixes will work, if keep the Claude Claude involve the Claude in this decision making, and what are the pros and cons, and how this simplifies the rest of the code.

- **What I did:** I listed the exported functions in `solution/src/learned.mjs`, `shell.mjs`, `lint.mjs` and `text.mjs` on the fresh clone to see which parts are judgement written as word rules. I then described each of the four fixes redesigned so the plugin spots the moment and Claude (or the user) makes the call, with pros, cons and what code this could replace later. I said Job 6 blocking must stay in code, because Claude is the one being guarded. I recommended adding the new paths tonight and not deleting the old checks before hand-in. I did not start the fixers yet, because this description changes the design of all four and they asked to see it first.

- **Files changed:** this entry only.

- **Where it stands:** waiting for their OK on this design, then I start the 4 fixers.
