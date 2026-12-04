# Critique of the six jobs, started mining their history for real cases

## Their words

> ok now let review each Job and critic it like i want to know what is the need for each job. consider few of this rule is already done by claude code correct me if i am wrong. i want to really understa tne real life requirment for each job. can you find real example in my claude project histories 2 -3 example for each job were if i had this plugin would saved me time and effort

## What I did

- I measured their local Claude Code session history and wrote a small script (kept outside this repo, in a temporary folder) that pulled out only the messages they typed, so the history can be searched.
- I started three helper agents (on Sonnet), two jobs each, to find real incidents in that history for each of the six jobs and to confirm each one in the full transcript. They were still running when I replied.
- I gave them my own critique of each job in chat: what Claude Code already does by itself, and what is left for a plugin to do. This came from the guide notes of the earlier reply.
- I wrote no plugin code.

## Files changed

- `.worklog/` (this entry)

## Where it stands

Not finished. The critique is given; the real examples per job are still being collected by the helper agents. No client details go into this repo.
