---
description: Explain which project memories and guards would fire for a file, a command or a phrase, and why (nsit context)
argument-hint: <file path | shell command | phrase>
allowed-tools: Bash(nsit context *)
disable-model-invocation: true
---

The user wants to know what project memory would do for: $ARGUMENTS

1. Pick one flag for it. A file or folder path (it names a file, contains a `/` and no spaces, or exists in the project) is `--path`. A shell command (it starts with a program such as `git`, `npm`, `pnpm`, `make`, `./script.sh`, or has shell syntax) is `--command`. Anything else, a phrase or a task description, is `--prompt`. If it is empty, ask the user for a path, a command or a phrase and stop.
2. Run `nsit context <flag> "<it, quoted for the shell>"` with the Bash tool, as a call of its own. Run nothing else, and do not save, retire or strike anything.
3. Explain the result in a few plain sentences: which memory would come up and what in it matched (the glob, the command pattern or the keyword), which guard would warn or block and at which strike, and which memories would not fire and why (retired, stale, past their end condition). If nothing comes up, say so and mention that global memories arrive at session start. Quote memory ids as printed. Never repeat a value the output shows as `[redacted]`.
