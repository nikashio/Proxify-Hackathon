# T3 Code failed command handling, extra stats, and plugin ideas

## Their words

> is t3 code hiding claude failed command from interface tell me detail how t3 code hanlde in generate failed comands ?
>
> does t3 code save any addition stats from claude run that deful claud might not save ?
>
> can we lavrage this data in any way to improve the plugin ?

## What I did

I inspected the public `pingdotgg/t3code` repository on GitHub (`ClaudeAdapterV2.ts`, `MessagesTimeline.logic.ts`, `TimelineWorkGroupRows.tsx`, `TimelineWorkEntryRow.tsx`, `V2ItemInspector.tsx`, `CommandOutputPanel.tsx`, `presentation.ts`, `toolOutput.ts`, `ClaudeTurnTokenUsage.ts`, `RunMetrics.ts`, `ProviderUsageAnalytics.ts`, `CheckpointCaptureService.ts`, `ResourceTelemetry.ts`, `UsageService.ts`, and `orchestrationV2.ts`) to answer how T3 Code handles and displays failed Claude commands and what extra run stats it captures beyond Claude Code's native JSONL transcripts.

Then I read `CLAUDE.md`, `README.md`, `solution/hooks/hook.mjs`, `solution/src/events.mjs`, `evals/flywheel/README.md`, and `evals/flywheel/replay.mjs` to evaluate how that data relates to the `never-say-it-twice` plugin and its offline flywheel, and outlined concrete ways to use it (primarily in `evals/flywheel/` rather than coupling `solution/` to T3 Code's private SQLite database).

## Files changed

none (only this `.worklog/` entry)

## Where it stands

Waiting for them — answered their questions and laid out the options for leveraging T3 Code's data in the flywheel vs. keeping `solution/` portable; no code changes were requested yet.
