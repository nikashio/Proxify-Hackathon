**Their words:**
start with subagents, test the gap first

**What I did:**
- I logged the work on the task board (T-530).
- I built two scratch projects with three test memories (one project-wide, one scoped to `src/**`, one with a block guard on `npm`) and a logging hook, and ran two real headless Claude Code sessions on Sonnet with only this plugin loaded.
- Result, run 1 (main agent reads `src/a.js`, then a subagent reads it): the subagent reported no project rules at all. Result, run 2 (subagent first, then main reads `src/b.js`): the subagent got the scoped rule, the main agent never did. The logged hook inputs show a subagent's hooks carry the main `session_id` plus `agent_id` and `agent_type`, and that `SubagentStart` fires.
- My test command `npm --version` was not blocked. I replayed it through the hook: a bare-program guard does not match a version probe by design, and `npm install left-pad` is denied. So the live runs did not test a guard block inside a subagent.
- I asked Codex to implement the fix. The helper agent reported Codex did not run: the ChatGPT login was refused the `gpt-6-astra` model. Nothing was changed.
- I started one helper agent on Opus with the same brief (SubagentStart hook, per-agent shown list, contract, eval cases, README). It is still running; I have not seen its result.

**Files changed:**
none by me in the repo (besides this log entry). The helper agent may be changing `solution/`, `docs/CONTRACT.md`, `evals/` and `README.md` right now.

**Where it stands:**
Not finished. The gap is proven; the fix is being written by the helper agent. Next I review its diff, run the evals and repeat the live test.
