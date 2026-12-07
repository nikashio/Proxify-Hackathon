- **Their words:**
  - none (no new message from them; the detector agent and two council reviewers finished)

- **What I did:**
  - The Opus detector agent finished and committed 09a4e1b on `t3/improve-durable-signal-precision`. It reported, on the tuning half: any nudge precision 0.21 to 0.59 and recall 0.66 to 0.64; strong precision 0.34 to 0.91 and recall 0.34 to 0.45; suite 163/163; detector table 206/207; replay typed prompts nudged 9.7 to 3.6 per 100, Stop holds 1.3 to 0.7.
  - I scored the sealed half myself (old plugin against new): any nudge precision 0.15 to 0.29 but recall 0.52 to 0.34 (rules caught 23 to 15); strong precision 0.18 to 0.50, recall 0.16 to 0.20 (7 to 9 caught, false holds 33 to 9). The sealed half improved much less than the tuning half and lost rules, so part of the change fits the tuning data.
  - I ran the suite (163/163, holdout 44/44), selftest (passed) and the detector table (206/207) on the branch myself.
  - I started the council: Gemini Neon and Grok 4.7 as delegated reviewers, Fable 5.2 and Opus 5.5 as subagents, all read-only, own scratch folders, no access to the label files, with the dev and sealed numbers in the brief.
  - Fable and Opus both returned SHIP WITH FIXES and agree on the main causes, with made-up example prompts: the report-versus-order rule silences commands that open a sentence ("Never embed secrets ...") and present-tense conventions ("Prices are always stored in cents."); the rule-request pattern holds Stop on negations ("don't add this to memory"), questions and other meanings of rule or memory; dropping "must", "make sure" and most "don't" forms loses plain rules; one backtick in a long prompt cancels rules; new table rows were written to fit the code. Opus also found the quote stripper removes text between two short quoted words, and that `standing()` is quadratic; Fable noted the hook caps the prompt at 4,000 characters, and I confirmed that at `solution/src/events.mjs:226` (`durableSignal(head(prompt, 4000))`), so the slow case is not reachable through the hook.
  - Gemini Neon and Grok are still running.

- **Files changed:** none in this checkout (this worklog entry only).

- **Where it stands:** not finished. Waiting for Neon and Grok, then one fix round on the detector branch, rescore both halves, merge.
