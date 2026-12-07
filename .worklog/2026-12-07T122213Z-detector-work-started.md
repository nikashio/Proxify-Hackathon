- **Their words:**
  - start once done ask for cousli review

- **What I did:**
  - I read this as: start the rule detector work, and when it is done, run the council review (the four-model panel used earlier).
  - I split the labelled set into a tuning half (`~/.nsit-flywheel/truth/truth-dev.jsonl`, 550 prompts, 47 rules) and a sealed half (`~/.nsit-flywheel/truth/sealed/truth-holdout.jsonl`, 523 prompts, 44 rules), split by a hash of each id. Baseline on the current plugin: dev any nudge precision 0.21 recall 0.66, strong 0.34 / 0.34; sealed any nudge 0.15 / 0.52, strong 0.18 / 0.16.
  - I started one Opus 5.5 agent in its own worktree to improve `durableSignal`, with targets (strong precision at least 0.6 without losing strong recall; any nudge precision up with recall not below 0.60), told to tune only on the dev half and never open the sealed half, keep real prompt text out of the repo, leave holdout cases locked, update the contract, and report dev, detector table, suite and replay numbers.

- **Files changed:** none in this checkout (this worklog entry only).

- **Where it stands:** not finished. The detector agent is running; when it reports I score the sealed half, merge, and start the council review.
