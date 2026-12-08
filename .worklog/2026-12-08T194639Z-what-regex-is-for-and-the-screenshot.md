# What regex is used for, and what the screenshot shows

- **Their words:**

  > were or what for is regex used for ? do not like regex for some reason feel like old scool in the age of ai
  >
  > [image: a screenshot of the main chat, showing a thought about fixing the ids for `never-use-yarn-pnpm-repo-npm`, a failing case `j6-nsit-read-only-auto-allowed`, a `sed` command and a note about renaming "wip" to "scratch"] what is this optimizing i feel like at least what i read here this is fixing a rule specific rule that i have explain this in the iamge

- **What I did:**
  - This was a side chat next to the running judge loop. I changed no code.
  - I searched the eval cases for the id in the screenshot. It is in one new test file, `evals/cases/tier2/BEHAVIORAL_INTEGRATION/flip-of-a-guarded-rule-in-plain-words.json`, which uses two made-up example rules (npm only, no git stash) said by a made-up person. It is not one of their own rules.
  - I checked the uncommitted plugin changes for the words of that example rule. They appear only in three code comments, so the fix is not written for that one rule.
  - I counted the regex patterns per source file of the plugin (about 575 in total, most in the text, secrets, match and rule guard files) and checked that the plugin itself makes no model calls.
  - I explained the three things regex does in the plugin (the guard test before a command runs, the secret check before a save, and reading plain sentences), said which two I think are right for regex and which one is the weak spot, and that I would not change it tonight.

- **Files changed:** none besides this entry.

- **Where it stands:** done. It was a question.
