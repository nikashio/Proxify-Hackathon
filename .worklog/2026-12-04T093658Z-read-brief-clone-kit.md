# Read the brief, set up the repo, clone the starter kit

## Their words

> https://hackathons.proxify.io/hackathons/agentic-engineering-with-proxify/challenges/agent-that-learns
>
> can you read this ?

> ok initialize a repo

> https://github.com/proxify-hackathons/never-say-it-twice-starter well actually let clone this first

> Yes, start the log

## What I did

- A helper agent fetched the challenge page for me, but got only the page title because the page renders in the browser. I then opened it in Chrome myself, read the full brief and summarised it for them: the six jobs, scoring, dates, submission and rules.
- I ran `git init` on `main` in the empty project folder, and logged the work on their local task board.
- I added the starter kit as `origin`, fetched it and checked out its `main` branch into the folder (two starter commits, nothing of ours yet).
- I read every file in the kit (README, CLAUDE.md, settings, both manifests, `try-plugin`, `check`) and told them what is new compared with the challenge page: a kept secret scores zero, git history must stay intact, the entry goes to their own public repo, extensions only break ties.
- I pointed out that `try-plugin` cannot leave out instruction files in folders above a test project, so their own one in their home folder would still load in local tests.
- The kit's CLAUDE.md asks for this work log. Because that instruction came from the cloned repo and not from them, I asked first. They said yes, so this is the first entry and it covers the whole chat so far.

## Files changed

- `.worklog/` (this entry)
- The starter kit files, checked out as they came. I changed none of them.

## Where it stands

Not finished. The repo is set up and the kit is read. No plugin code exists yet, nothing is committed, and `origin` still points at the starter repo, not at a repo of their own. Waiting for them to say what to do next.
