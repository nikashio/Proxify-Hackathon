**Their words:** Okay, yeah, pixel this, all of these 3 things then, and commit and merge domain and push domain.

**What I did:** I read it as "fix all three, commit, merge to main, push main". I did all of it myself, with no helper agents.
- Lint no longer counts a package manager named inside a reason as an instruction. That covers a parenthetical aside, text after because/since/why:, and "the bun workspace" style mentions. This removes the false "says npm here but bun" contradiction.
- A line that only names the new tool negated ("Use pnpm, never npm") is now flagged when the rule flips to npm, along with the side line that runs pnpm.
- The CLI's two "opposite rule" refusals now use the same wording.
- I added an eval case for these fixes. The evals now pass 252/252.
- I added an MIT LICENSE at the repo root and "license": "MIT" in plugin.json. `claude plugin validate` no longer reports a directory refusal.
- I updated the case count in the README and evals/README, and ./check passes.
- During the work the plugin's own Lesson check paired two unrelated commands of mine. It was a one-off, so I did not save it.

**Files changed:** solution/src/lint.mjs, solution/src/cli.mjs, solution/.claude-plugin/plugin.json, LICENSE, evals/cases/tier1/JOB_5_CLEANUP_DEDUPLICATION/flipped-manager-flags-the-opposite-line.json, README.md, evals/README.md

**Where it stands:** done, once the merge and push below land on main.
