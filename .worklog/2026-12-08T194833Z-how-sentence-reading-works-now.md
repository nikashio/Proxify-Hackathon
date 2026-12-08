# How the plugin reads plain sentences today

- **Their words:**

  > how does thrid works now

- **What I did:**
  - This was a side chat next to the running judge loop. I changed no code.
  - I took "third" to mean the third row of the table in my last reply: the part of the plugin that reads plain sentences.
  - I read the function that grades a prompt (`durableSignal` in `solution/src/text.mjs`) and looked up where it and the compare functions are called in `events.mjs` and `cli.mjs`.
  - I explained the three checks: is this prompt a rule (word patterns per sentence, then a note to the model, which decides and writes the save), is this the same as or the opposite of a saved rule (word overlap, decided by the plugin alone), and did a command fail and get fixed (output patterns, then a note to the model).
  - I pointed out that the second check is the only one where patterns have the final say, and that this is where round 2's worst findings came from.

- **Files changed:** none besides this entry.

- **Where it stands:** done. It was a question.
