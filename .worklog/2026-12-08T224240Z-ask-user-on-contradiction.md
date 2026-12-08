# Ask the user on a contradiction, and where review flags show up

- **Their words:**

  > Yeah, I, I don't like this. I think we should like ask user. I mean, plugging is already in the loop, so most of these issues can be solved just by getting the cloud in loop and maybe even asking the user, but I'm unsure if it is a good good idea. But also, if it only flags the end session review, then what's the point? Like, it, it, how do user knows and verifies it and sees the flags, unless it opens and reads the cloud end or wherever the flag is?

- **What I did:** I read `solution/src/events.mjs` around line 301 to see where a review flag goes: it is put into the next session's start context for Claude. In the Job 5 test, by the tester's report, Claude then asked the user and retired the old rule after a yes. I explained that, agreed the user gets no direct notice, and recommended asking the user at save time through Claude when a related rule exists. I changed no code.

- **Files changed:** this entry only.

- **Where it stands:** waiting for their go on the fixes, with Job 5 now proposed as "show related rules at save, Claude asks the user which holds".
