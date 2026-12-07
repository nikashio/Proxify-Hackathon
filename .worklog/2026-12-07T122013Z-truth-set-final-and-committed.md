- **Their words:**
  - agreed on lableas

- **What I did:**
  - I took this as accepting all 31 suggested labels. I built `~/.nsit-flywheel/truth/truth.jsonl` (1,073 lines, 91 rule, 982 not): the 1,042 lines the two models agreed on plus the 31 settled ones, and split files for the random and rule-worded pools.
  - I scored the current plugin with `evals/flywheel/truth.mjs score`. Whole batch: any nudge precision 0.18, recall 0.59; strong only precision 0.26, recall 0.25. Random 200: 4 rules; any nudge precision 0.27 (3 of 11), recall 0.75; no strong nudge fired. Rule-worded 867: any nudge 0.18 / 0.59, strong 0.27 / 0.26.
  - I added these numbers and how the set was made to `evals/flywheel/README.md`.
  - The plugin's own hook gave a nudge on this very message ("agreed on lableas"), a false alarm of the kind the numbers show; I did not record a memory for it.
  - I committed the README change and this session's worklog entries on `t3/adversarial-review-test-signal`. Not pushed.

- **Files changed:** evals/flywheel/README.md; label files in `~/.nsit-flywheel/truth/` (outside the repo).

- **Where it stands:** done for this round. Both fix branches are merged and committed on this branch, not pushed. Next real work is the rule detector, judged against `truth.jsonl`.
