**Their words:**
(no new message; helper agents finished one after another and I was called back each time)

**What I did:**
- Four Opus helper agents built the council items one after another in this tree. After each one I ran the eval suite myself, checked the behaviour by hand or with a real headless Claude Code run on Sonnet, and committed. I did not push.
- Items 1 and 4 (1ea00f3): the plugin approves its own read-only `nsit` calls; a strong nudge carries a fill-in save command; `NSIT_STOP_HOLD=0` turns Stop holds off; three switches are also plugin options. My live check in a clean profile: `nsit find` is no longer refused, only `nsit remember` needs approval, and with that approved the rule was saved. Suite 212/212.
- Item 2 (6d63e4b): a first-run hint. I replayed three fresh repos by hand: a CLAUDE.md rule plus a pnpm lockfile, a Python repo with poetry, and a Go repo with nothing to suggest. The notice and the queued starter rule were right, and nothing was written into the committed part of the project. Suite 222/222.
- Item 3 (1ddef63): hook-written lesson candidates and failures counted across sessions, and the hook now also sees Agent calls. By hand: `npm test` failing then `pnpm test` working was recalled in the next session; a fake token in the failing command did not reach disk; a real run that delegates to a subagent still worked. A pair where the failed command also had an extra flag was not paired; that is the existing pairing rule, which I had told the helper not to loosen. Suite 230/230.
- Item 5 (92b4790): `nsit status`, `nsit context` and the slash commands `review`, `status`, `why`, plus a wording fix for the notice about waiting suggestions. The helper's own live run hit an older installed copy of `nsit` on my PATH, so I reran `status` and `why` live with this tree's copy first on PATH: both worked with no permission refusal. Suite 235/235.
- I started the review they asked for with Gemini 4 Neon, read-only, over the five commits. It is still running; I have not seen its result.
- I updated T-531 on the board.

**Files changed:**
- solution/src/events.mjs, match.mjs, store.mjs, history.mjs, proposals.mjs, cli.mjs, scratch.mjs, types.mjs
- solution/src/first-run.mjs, learned.mjs, inspect.mjs (new)
- solution/commands/review.md, status.md, why.md (new)
- solution/hooks/hooks.json, solution/.claude-plugin/plugin.json, solution/bin/nsit, solution/skills/memory/SKILL.md
- docs/CONTRACT.md, README.md, evals/README.md, evals/FAILURE_MODES.md, evals/lib/engine.mjs
- 27 new case files under evals/cases/ and 5 edited train cases

**Where it stands:**
Not finished. The five items are built and committed; the Neon review is running, and I fix what it finds next. Nothing is pushed, and the installed copy of the plugin is not updated.
