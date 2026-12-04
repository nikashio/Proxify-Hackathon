# Real examples per job from their history, and what they change in the design

## Their words

None since the last entry. This reply was triggered by the last helper agent finishing. It answers their earlier request for a critique of each job with real examples.

## What I did

- The third helper agent (Sonnet) reported incidents for jobs 3 and 4. All three helpers said they opened the full transcripts to confirm what they reported, and marked the few items they took from message text only.
- I spot-checked the strongest counts myself with a search over the raw history. My counts came out higher than the helpers' (they collapsed forked sessions), so I quoted theirs as "at least".
- I gave them the result per job: how real the need is in their own history, two or three incidents each, and what the plugin would have done. Details of client work stay in chat and out of this repo.
- I said which jobs their history supports strongly (learning from failures, remembering decisions) and which only weakly (scoping, expiry), and listed four changes this makes to the design: a private tier for machine-only facts, guarding destructive rules at once, checking written text against rules, and not storing progress notes.
- I wrote no plugin code.

## Files changed

- `.worklog/` (this entry)

## Where it stands

Waiting for them. The design changes are proposed, not approved.
