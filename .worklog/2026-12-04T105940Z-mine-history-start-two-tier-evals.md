# Started the four-phase eval plan: mining history, two-tier runner being built

## Their words

> [pasted: a four-phase plan, about 60 lines. Phase 1: mine historical Claude Code transcripts, shell history, the work log and git history for real failure modes. Phase 2: build a two-tier eval suite of about 75 to 80 tests in `evals/` (Tier 1 fast deterministic: secret leakage 12, scoped application 8, rule expiration 8, cleanup and deduplication 10, enforcement gates 7; Tier 2 multi-turn mock sessions: decision preservation 8, error learning 7, behavioural integration 12) with a one-line scoreboard. Phase 3: baseline against the current `solution/`. Phase 4: hill-climb to 100%, then cut injected context tokens, with `./check` and `./try-plugin` clean.]

> do the work in a wortree so we do not compite with other seassion ok

## What I did

- I told them this session already runs in its own git worktree on its own branch, so it does not touch `main` or the other session's tree.
- I linked this session to the existing hackathon task on their local board.
- I read the plugin (hooks, secret detection, scope matching, text heuristics, the skill), the contract, the existing 31-case harness and every earlier work log entry. I ran the existing suite: 31/31 in 7.6 seconds.
- I recovered the three history reports and my summary from the earlier session's transcript, so the six jobs did not have to be mined again.
- I wrote a small script (kept outside this repo, in a temporary folder) that pulls the messages they typed (9,241) and the failed tool calls (6,704) out of their local session history, so helpers can search them. Nothing from it is in this repo.
- I started three helper agents (Sonnet), read-only, for what the earlier pass did not cover: which shapes of secrets show up and through which channel; repeated tool failures, bad edits and rules that were only warned about; and drift in instruction and memory files (duplicates, contradictions, stale references, scoping). They report shapes and counts only, with invented stand-ins. Still running when I replied.
- I started one helper agent (Opus) to turn the existing harness into the two-tier runner: new folder layout, the 31 existing cases moved into the new categories, parallel runs, the scoreboard line, session-style steps that route through the plugin's own hook registration, a wider set of fake secrets, an automatic "any secret on disk fails the suite" check, and a compare mode for catching regressions. I told it not to change `solution/`. Still running when I replied.
- I wrote no cases and no plugin code myself.

## Files changed

- `.worklog/` (this entry)
- The Opus helper is editing `evals/`; not finished, not reviewed, not committed.

## Where it stands

Not finished. Phase 1 is partly done (earlier findings recovered, three scouts running). Phase 2 has started (runner build running). The roughly 48 new cases, the baseline and the hill-climb come after the scouts and the runner report. One open point for them: the per-category counts in the plan add up to 72, not 75 to 80; I plan 79 by keeping all 31 existing cases and giving every category at least the count asked for.
