---
description: Review rules waiting to be saved and memories that need review, and keep, edit or drop each one with the user
allowed-tools: Bash(nsit proposals), Bash(nsit proposals *), Bash(nsit list *), Bash(nsit show *), Bash(nsit remember *), Bash(nsit dismiss *), Bash(nsit retire *)
disable-model-invocation: true
---

Walk the user through what project memory has waiting. Nothing is saved, dismissed or retired without the user's answer for that item.

1. Run `nsit proposals` and then `nsit list --all`, each as a Bash call of its own.
2. Show one short numbered list with:
   - each waiting proposal: its id, its text, how many sessions it came up in, and its source (stated by the user when no source is printed, `inferred from <file>`, or `seen in N sessions` for one learned from failures);
   - each memory listed as `stale`, or shown at session start as needing review: its id and rule.
   If both are empty, say there is nothing to review and stop.
3. Ask the user, for each item, keep, edit or drop. Wait for the answers; do not guess them. Ask for the reason and who decided it when the user keeps or edits a proposal and you do not already know them.
4. Act on each answer:
   - Keep or edit a proposal: write the rule out in full, in the user's words (edited as they said), and run `nsit remember --kind rule|decision|lesson|fact --rule "<full rule>" --why "<reason>" --who "<who>" --proposal <ID>` with the scope that fits (`--paths`, `--commands`, `--prompts`, or `--scope global`), following the memory skill. If it is refused, tell the user why and fix it with them.
   - Drop a proposal: `nsit dismiss <ID> --reason "<short reason>"`.
   - Keep a stale memory as it is true again: rewrite it with `nsit remember ... --supersedes <ID>` (fix the anchor or the wording the user gives you).
   - Drop a stale memory: `nsit retire <ID> --reason "<the user's reason>"`.
5. End with one line per item saying what happened to it.
