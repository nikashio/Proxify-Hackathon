**Their words:**

we have end seassion review should tlak about it right. ?

ok come up with good real life example as a senior engier would have com up[ with. and encautner in real life do not use stupid thing that not devleoper who would have comne up with or rule that can be emberesing ok

**What I did:**

- I agreed the session-end review needs its own scene and tested how to show it. The first take failed because the folder trust prompt defaults to "No, exit". The second take interrupted too late, so Claude saved the rule itself. The third take worked: a migration rule typed, the turn interrupted, the session closed, and `nsit history` showed "session review ... saved [d1-migrations-must-additive-only-never]".
- I swapped the expiry rule for a code freeze on the billing folder while a billing-v2 branch is open, ending when the branch is merged. I checked on a copy that the plugin retires it after the merge.
- I rewrote the script with these rules and generated it in Rex (2:40 preview).

**Files changed:** none in the repo apart from this entry. Outside the repo: trial copies under /Users/Shared, test tapes and the new narration under demo-shots/nsit-video2.

**Where it stands:** waiting for them to approve the script before I record.
