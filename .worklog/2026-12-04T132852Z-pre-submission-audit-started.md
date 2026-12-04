# Pre-submission audit started

- **Their words:** [pasted: a request for a strict pre-submission audit of the plugin from a judge's point of view on an unseen, possibly non-JS repo, about 25 lines. Four areas: secret leaks and scratch files; shell and guard edge cases; repo, lifecycle and matching edge cases; JS/Node assumptions. It asks to confirm with real repros first, add eval cases for every confirmed gap, fix them, and re-run the full suite and `./check`.]

- **What I did:**
  - I started one auditor agent (Opus, read-only) with every item from the request as a probe to run against the real hooks and CLI in temp folders, and asked it to mark each one confirmed or sound with the exact repro. It has not reported yet.
  - I started a background watcher for a stalled agent.
  - I searched the plugin source for JS-specific names myself. I found three places: the `npx` wrapper in the command normalisers, `dep:` anchors reading only `package.json`, and the lint rule that knows only npm, yarn, pnpm and bun.
  - I have not changed the contract, the cases or the plugin yet.

- **Files changed:** this entry only.

- **Where it stands:** not finished. Waiting for the auditor's report; then I write contract promises and cases for the confirmed gaps, have them fixed, and re-run the suite and `./check`.
