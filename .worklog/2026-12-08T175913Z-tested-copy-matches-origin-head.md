# Tested copy checked against origin head, watcher started

- **Their words:**

  > ok dude make sure plugin up to date while testing othorwise not point. use latest origin head

- **What I did:**
  - I fetched origin and compared the frozen copy the round 1 helpers test with origin/main. They are identical: plugin, README and contract, all at 8f4846a. All 7 helpers were started after I took that copy.
  - I wrote a small check script in my scratchpad that repeats this comparison, and started it in the background. It looks at origin/main every 2 minutes and tells me if origin moves past the tested copy while a round runs.
  - I decided how to handle later rounds: before each round I fetch, bring local main up to origin head, rerun the gates and take a new frozen copy. After a fix round the tested copy is origin head plus my local fix commits, because I was told not to push.
  - I did not save their message as a lasting rule: I read it as an instruction for this test run.

- **Files changed:** none in the repo besides this entry.

- **Where it stands:** not finished. Round 1 is still running with 7 helpers on the copy that matches origin head.
