# README cut to one page

**Their words:**

> Read me, the README file is fucking huge, man. No one's gonna read that. We need, it's just a big wall of text. We just need a high-level description how the plugin works and whatever is requested from the product. This is massive. No one's gonna read it. Sure, make it shorter, way shorter. Describe it on a higher, higher level. And yeah, it's just a wall of text, so I hate that, you know, this.

**What I did:**

- I read the challenge brief in the first commit to see what the README must hold: what the plugin does, how to install it, what it writes where, and any network call explained.
- I rewrote README.md from 225 lines (35 KB) to 101 lines: a one-line pitch, a small flow diagram, the six jobs as one table with one short sentence each, install, the three slash commands, what it writes where, the one network call, five extras, how to run the tests, three limits, and a link to docs/CONTRACT.md for the full detail.
- I dropped the env switch table, the per-file detail, the notice examples, the history examples, the full CLI reference and the long secret list from the README. That detail is still in docs/CONTRACT.md.
- I ran ./check: no FAIL, the same one WARN about an older worklog entry.
- I committed on the branch t3/code-cleanup. I did not merge, push or reinstall the plugin.

**Files changed:**

- README.md
- this worklog entry

**Where it stands:**

Done on the branch t3/code-cleanup. Waiting for them to say whether to merge into main and push.
