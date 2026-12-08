# Six jobs test on a real project: final results

- **Their words:** none since the last entry.

- **What I did:**
  - The Job 4 helper agent (Opus 5.5) reported back after 8 real sessions, with a verdict of partial. By its account, two failed-then-fixed commands became lessons, and in the next session Claude ran the working command first both times. Claude saved both lessons itself, though, and the plugin's own failure check never fired. It traced one cause to `hiddenCannotRun` in `src/text.mjs`, which only looks at the first output line, so a script that prints a `set -x` trace first is missed. It also reported that an `a || b` fallback in one Bash call is never seen as a fail-then-fix pair.
  - I checked three bug claims from the testers myself, on the fresh clone at `6e5db27`:
    - `src/text.mjs:1100` tests only `lines[0]` (confirmed by reading the code).
    - `src/inspect.mjs:258` leaves any rule that has a guard out of what `/why` says comes up (confirmed by reading the code).
    - Saving "API responses use snake_case field names" and then "API responses use camelCase field names" in a throwaway repo: both saves exited 0, and `nsit list` shows both active (confirmed by running it).
  - Final tally from the six testers: Job 2 and Job 3 pass; Jobs 1, 4, 5 and 6 partial. No hook crashed or errored in any session across all six testers. I changed no plugin code.

- **Files changed:** this entry only.

- **Where it stands:** done. The test is complete; waiting for them to decide whether to fix anything or adjust the README before hand-in.
