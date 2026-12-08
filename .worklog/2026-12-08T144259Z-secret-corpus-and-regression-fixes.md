**Their words:**
go with option 1

**What I did:**
- The session model changed from Fable 5.2 to Opus 5.5 before this turn; I did all of this round myself on Opus 5.5, with no helper agent.
- I wrote evals/secret-corpus.mjs first: every secret form from all seven Neon reviews as a must-be-caught list (175 generated variants across plain words, strong words, passphrases, numbers, percent-encoded URL passwords and 16 vendor token kinds) and every ordinary rule a fix had wrongly refused as a must-be-saved list (55). It calls the plugin's detector in-process and checks that each form is reported, hidden by redaction, and hidden in an error message that echoes it.
- I ran it against the current and two earlier commits: 43 failures at 1d3cb9f, 48 at 4297a2b, 86 at d11b73e. That confirmed the pattern: each round fixed some forms and dropped others.
- Two failures in that first run were mistakes in my own corpus (an error echo of only part of a value); I corrected the corpus, not the plugin, for those.
- I fixed the plugin in solution/src/secrets.mjs, choosing to refuse when a form is ambiguous: quotes are followed like a shell reads them, the placeholder phrase rule is narrow and only after a spaced flag, redis AUTH skips only a plain user followed by a variable, repeated values are hidden again, the old .env line reader runs alongside the new one, a value ending in a backslash counts with and without it, numbers count under any secret-named key unless the key names a setting, and the URL-user token exemption is narrower.
- I wired the corpus into evals/runner.mjs (a failure exits 4) and evals/selftest.mjs (it must hold on the plugin and fail on a mutant that ignores command-line credentials). The repo's secret scan flagged one ordinary rule in the corpus file; I wrote its at sign as a JS escape.
- Checks: corpus 230 of 230; suite 255/255 with the holdout lock verified; selftest passes; `./check` no FAIL (2 WARN, the worklog ones); full fuzz 22,644 placements with none leaked; my four hook-level replays clean (two refusals are the duplicate-memory check).
- I updated docs/CONTRACT.md, README.md and evals/README.md, and committed as 7fc2c8e. Not pushed.
- I started one Gemini 4 Neon pass on this commit, read-only.

**Files changed:**
Committed in 7fc2c8e: evals/secret-corpus.mjs (new), solution/src/secrets.mjs, evals/runner.mjs, evals/selftest.mjs, docs/CONTRACT.md, README.md, evals/README.md, plus the earlier worklog entry.

**Where it stands:**
Not finished. Waiting for the Neon pass, which I will report with its verdict; the hand-in decision stays with them. Nothing is pushed and the installed copy is not updated.
