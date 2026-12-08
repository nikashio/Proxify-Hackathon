# Guard fix should not be language-specific

- **Their words:**

  > This specific Python code makes no sense for me because this is specific to a language, and you cannot optimize it for languages by hardcoding each language syntax, right? So why do we, why do you suggest that?

- **What I did:** I agreed that my proposed Job 6 fix (matching Python `open()` writes) was the wrong approach, and proposed a language-agnostic one instead:
  - Before the command: a Bash command that names a guarded path and is not a known read-only tool counts as a hit, whatever the language.
  - After the command: check whether a guarded file actually changed, which catches any language and indirect writes.

  I saved the principle as a project decision with `nsit remember` (`plugin-detection-must-stay-language-agnostic`). The note on saving says this machine's global git ignore keeps it local. I started no fixers and changed no plugin code.

- **Files changed:** `.claude/memory/plugin-detection-must-stay-language-agnostic.md` (new, ignored by git on this machine).

- **Where it stands:** waiting for them to say go on the four fixes, with Job 6 using the language-agnostic approach.
