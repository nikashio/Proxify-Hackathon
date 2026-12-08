- **Their words:**
  - review usage log if we have any what can we infor from it

- **What I did:**
  I ran the flywheel collector (`evals/flywheel/collect.mjs --since 2026-12-07T14:19:00Z`), the window since fixes 1 to 3 were installed. 11 sessions, 36 turns: 0 nudges, 0 holds, 0 recalls, 0 lesson checks, 0 blocks, hook p95 127 to 325 ms, 0 errors or timeouts. I also read the plugin's `history.jsonl` in the three projects that have one: nothing new since 2026-12-07 15:08Z.
  I traced why 10 failed commands produced 0 lesson checks. I replayed a real fail-then-fix pair from a NextJs-FP session (ffmpeg without the `drawtext` filter, then a fixed ffmpeg call) through the live hooks: with a short error it asks a lesson, with the real `Exit code 1 ...` error it stays silent. The cause is `exploratoryFailure` in `solution/src/text.mjs` (added in e411de4 on 12-06): any exit-1 command with more than 3 parts is treated as a script saying no and dropped. Same behaviour on main. Two real lessons were lost this way (ffmpeg drawtext missing, ffmpeg filter_complex_script syntax). The other 4 dropped failures were real "search found nothing" cases and were fine to drop.
  Collector noise: session ec3c7474 is a fork of 060c73a6, so all 4 fail-repeat candidates and 3 of 6 lesson-unasked are the same events counted twice. The one silent-rule candidate is harness text, not a user rule.
  The installed plugin (`~/.t3/projects/nsit-live`, which settings.json points to) is at a16a7ab; main is at 83ff34a, 20 commits ahead. So today's real use did not run the latest code.
  No helper agents. No code changed. The collector rewrote its output in `~/.nsit-flywheel/`. Scratch replay scripts are in the session scratchpad.

- **Files changed:** this entry only.

- **Where it stands:** review done. Waiting for them to decide on fixing the over-broad `exploratoryFailure` rule, the collector's fork double count, and updating nsit-live to main.
