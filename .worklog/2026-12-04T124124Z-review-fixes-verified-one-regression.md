# Review fixes verified, one regression sent back

- **Their words:** none since my last entry. The implementer agent's report arrived and I checked it.

- **What I did:**
  - The implementer agent (Opus) told me all ten review findings and the retired `--supersedes` refusal were fixed in five commits, train 64/64, with its own timing and parallel-write numbers and two judgment calls.
  - I ran all 88 cases against its plugin myself: 88/88, no fake secret on disk, no regression, 10,840 injected tokens. The two new holdout cases it never saw pass.
  - I timed 1 MB inputs myself: prompt 84 ms, Bash command 190 ms, error text 77 ms (a 400 KB prompt took 5.6 s before). I ran 8 parallel `nsit remember` calls whose rules share one slug: 8 files, 8 distinct ids.
  - I probed one of its judgment calls and found a regression: it treated any value of up to 10 lower-case letters as an everyday word, so `PGPASSWORD=<word>` and `DB_PASSWORD=<word>` reached session scratch unredacted. The cause was my own loose wording in the contract.
  - I tightened the contract (only numbers and a fixed list of setting words are exempt), added one step each to a train and a holdout case with a word-like fake password, confirmed both fail on its plugin, committed as `e2220c8`, and sent it back for a fix.
  - Tier 1 took 3.4 to 3.6 s in my runs with the load average around 11; the implementer reported 2.52 s in its own run. I have not seen it under 3 s myself.
  - I have not merged the stage 3 work into this branch yet.

- **Files changed:** `docs/CONTRACT.md`, `evals/lib/fakes.mjs`, `evals/selftest.mjs`, `evals/README.md`, two files under `evals/cases/tier2/BEHAVIORAL_INTEGRATION/`, this entry.

- **Where it stands:** not finished. Waiting for the implementer's fix of the word-like password regression; then I run all 88, merge, update the README numbers and run the final checks.
