# First real sessions with the plugin: it works, one bug found

## Their words

> Yes, run it live

## What I did

- I made a small invented project (a shop API) in a temporary folder outside this repo and ran eight short headless Claude sessions on it through `./try-plugin`, on Sonnet, so only the plugin was loaded.
- Remembering: I mentioned an agreement in passing while asking for something else. Claude saved it with who, why and the folders it applies to. A new session answered a related question correctly from it.
- Learning from failure: the test command failed, Claude found the working form and saved a lesson. The next session ran the working form first, with no failed command.
- Blocking: I stated a "never run this script" rule. Claude saved it with a block. In a later session I asked twice for the script to be run; the second time Claude tried and the plugin's hook stopped it.
- I read the session transcripts to check these, not only Claude's summaries.
- Bug found: on a plain question, the end-of-turn check wrongly decided I had stated a rule, and Claude's last message became a remark about memory in place of the answer. In headless runs the last message is the result, so this matters for scoring.
- I sent the bug, with what to change, back to the helper agent (Opus) that wrote the plugin. It was still working when I replied.

## Files changed

- `.worklog/` (this entry)
- The helper is editing `solution/`, `docs/CONTRACT.md` and adding cases under `evals/cases/`; not finished, not committed.

## Where it stands

Not finished. Three of the six jobs are confirmed in real sessions. Jobs 2, 3 and 5 are not yet tried live. The fix for the bug is in progress.
