**Their words:**

[pasted: 21 screenshots of the Proxify #hackathon-2026 Slack channel and its threads, organiser answers about the Never say it twice challenge] here is all info what we learnd from here does this change anythign read all this

**What I did:**

I read all the screenshots. Two organiser answers changed things:
- The scoring run works like `./try-plugin` with no auto-approve, and a plugin should not depend on a tool call being approved.
- No runtime is guaranteed on the scoring machine; a hook should check Node.js is there and fail gracefully, with the requirement in the README.

I tested the latest code the way they score: a new empty folder, no git, default permissions. The save of a stated rule was denied, so nothing was kept. That would have broken job 1 and everything that builds on it.

Fixes I made:
- PreToolUse now approves the plugin's own `nsit remember` and `nsit retire`, as it already did for read-only calls. Every deny (secret, guarded memory, guard block) is still decided first. A `$` or backtick outside single quotes, a redirect, a pipe, an env prefix or another chained command still gets no decision. I checked 14 command shapes by hand and updated the train case that pinned the old rule.
- Every hook now exits 0 when node is missing, and SessionStart says the plugin is off and why. I ran the full suite on Node 18.20.8 (downloaded from nodejs.org into my scratchpad): 255/255. So the README now says Node 18 or later.
- A real two-session test showed Claude saving "use pnpm, never npm" scoped to npm commands only, so the next session didn't know it. I changed the save hint and the skill: such a rule stays global, with the banned command in a guard. Retested: the next session answered pnpm without reading any file.
- The save hint now says to run the save on its own. The last real session saved on the first try with no denial.

When I pushed, main had moved: another session had pushed 3 commits (anchor checks in `cli.mjs` and `text.mjs`, two new cases). I replayed my unpushed commit on top. On the combined code: suite 257/257, selftest passes, secret corpus 282/282, `./check` no FAIL. Then I pushed to main.

**Files changed:**

solution/src/match.mjs, solution/src/events.mjs, solution/hooks/hooks.json, solution/skills/memory/SKILL.md, README.md, docs/CONTRACT.md, evals/cases/tier1/JOB_6_ENFORCEMENT_GATES/nsit-read-only-auto-allowed.json, this entry and the four earlier uncommitted entries from this conversation

**Where it stands:**

Done and pushed to main. Still open for them: another session is also pushing to main right now, the demo video, and their installed plugin copy.
