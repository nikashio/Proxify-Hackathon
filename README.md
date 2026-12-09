# never-say-it-twice

Project memory for Claude Code. Say a rule once: the plugin keeps it with who, when and why, brings it back only where it applies, retires it when it stops being true, and blocks the action when the rule keeps getting broken.

Plain Node.js, no dependencies, nothing to configure.

Demo video (2:53, all six jobs on a real project): https://youtu.be/R1vdYWOw56Q

## How it works

```
 you say a rule ──► Claude saves it with `nsit remember` ──► .claude/memory/<id>.md
                    (hooks nudge it; Stop holds the turn         │
                     once if a clear rule was not saved)         │
                                                                 ▼
 next session ──► hooks read the memories ──► the right rule, at the right moment:
                                               session start   project-wide rules
                                               file / command  scoped rules, once
                                               rule broken     warn, then block
```

## The six jobs

| Job | What the plugin does |
|---|---|
| 1. Remember what was agreed | Saves a decision with who said it, when and why. Every later session starts with it. |
| 2. Know when a rule stops applying | A rule can end on a date, a git tag, a merged branch or a file appearing. It goes stale when a file it names moves or a dependency version it names changes. |
| 3. Apply a rule only where it belongs | A rule can be scoped to folders, commands or prompt keywords. It comes up once, at the first match, and never in a sibling folder. |
| 4. Learn from what went wrong | A failed command followed by a changed one that works becomes a lesson. The next session gets the working command first. |
| 5. Keep the instructions clean | A near duplicate or an opposite rule is refused. When a new rule replaces an old one, the old one is retired and you are told. `nsit lint` checks `CLAUDE.md` and the rules too. |
| 6. Stop a rule being broken again | A rule can carry a guard on a command or file. First hit warns, second hit blocks, and the block says what to do instead. |

**Secrets are never kept.** A rule holding a key, token or password is refused, and any write of one into memory, `CLAUDE.md` or the rules files is denied.

## Install

Needs Claude Code and Node.js 18+. Inside Claude Code:

```
/plugin marketplace add nikashio/Proxify-Hackathon
/plugin install never-say-it-twice@never-say-it-twice
```

Or try it from a clone: `./try-plugin <project folder>`.

You get hooks, a `memory` skill, the `nsit` command and three slash commands:

| Command | Shows |
|---|---|
| `/never-say-it-twice:status` | what is remembered, stale, waiting or blocked |
| `/never-say-it-twice:why <file, command or phrase>` | which rule would fire there, and why |
| `/never-say-it-twice:review` | rules waiting for your keep, edit or drop |

## What it writes, and where

| Path | What | In git? |
|---|---|---|
| `.claude/memory/<id>.md` | one shared rule per file (example below) | yes |
| `.claude/memory.local/` | machine-only rules, guard strikes, history, lesson candidates | no, added to `.git/info/exclude` |
| plugin data folder | per-session scratch, deleted when the session ends | never in the project |

It never edits `CLAUDE.md` itself. When a new decision contradicts a line there, Claude is told which line to replace.

```markdown
---
id: thin-api-handlers
kind: decision
status: active
who: Dana
when: 2026-11-20
why: A fat handler hid a double-charge bug in checkout
scope: {"paths":["src/api/**"]}
---
Keep API handlers thin: business logic goes in services.
```

## Network calls

One. After a session ends, a background `claude -p` call (your own login, model `haiku`, no tools) reads the messages you typed, with secrets redacted, and saves any rule the session missed. It never slows a session. Turn it off with `NSIT_SECOND_LOOK=0`. Otherwise the plugin only reads and writes local files and runs `git` read-only.

## Extras

- **Proposals:** a rule you said but nobody saved waits in `nsit proposals` for you to accept.
- **Said twice means broken:** restating a saved rule tells Claude it was not followed.
- **Guards from `CLAUDE.md`:** "never edit migrations/" already written there is enforced too.
- **Prune and verify:** `nsit prune` retires rules that never fire; `nsit verify` runs a check that backs a rule.
- **Tamper proof:** Claude cannot delete or weaken a guarded rule unless you ask.

## Tests

```bash
node evals/runner.mjs
```

253 scenario cases run the real hooks and CLI offline, plus a secret corpus, a secret fuzz test and the session review checks. Any fake secret that reaches a file fails the whole run.

## Limits

- Saving depends on Claude running `nsit remember`; a rule said in an unusual way can be missed (the session review catches some).
- Guards hold against the ordinary ways a command is written, not against a command disguised on purpose. They are not a sandbox.
- Secret detection is pattern based.

Full specification: [`docs/CONTRACT.md`](docs/CONTRACT.md).
