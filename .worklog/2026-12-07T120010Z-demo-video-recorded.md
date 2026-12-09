# Demo video recorded with a Grok voiceover

## Their words

> ok now let think about the demo vidoe we have to prepare what do you know about it ?
>
>
> can you record this video for me ? with a grok male voicover. to show case what this plugin does free to choose any of my proejcts

## What I did

- I read the starter kit's README from git history for the video rules: up to 3 minutes, screen recording only, on a project of their own, show something being caught, what was kept and where it went, no client code.
- I picked their personal project sachke (car import cost calculator) and cloned it into `/Users/Shared/nsit-demo/sachke`, with the remote removed, so their real repo is untouched. My first copy was under the home folder, and a trial session showed that their personal `~/.claude/CLAUDE.md` loads there as an ancestor folder's instructions, so I moved the copy out of the home folder.
- I asked for their xAI key through a private secret card, checked it by listing voices, and used the male voice `rex` from `api.x.ai/v1/tts`.
- I installed VHS and recorded real Claude Code sessions with the plugin loaded (same flags as `try-plugin`), one scene per session: a rule saved with a block guard, the memory file, the guard blocking `npx wrangler deploy --dry-run` (strike 1), a lesson saved after a wrong test command, a rule scoped to `src/data/tax-rules.json` that came back when Claude edited that file (Claude then added the matching test), a rule with a git-tag end condition retired after `git tag v1.0`, and `nsit list` and `nsit history`.
- Two takes needed redoing: in the first, Claude refused the deploy by itself because the rule was recalled at startup, so the guard never fired; in the second, a question about the tax file missed the scoped recall.
- I wrote an ffmpeg script that plays typing at 1.6x, speeds up the waiting, freezes on each result while the voice explains it, and normalizes loudness. I checked the cut with a contact sheet, a frame at the block moment, and audio level and silence checks. I have not listened to it.
- Found while recording: `bashPaths` in `solution/src/match.mjs` misses a path inside inline code (`node -e 'require("./src/data/tax-rules.json")'` returns no paths), so a scoped rule is not recalled for such commands. Also, in this session the plugin asked me to record a lesson after `pgrep` merely found no process, which was not a lesson. I fixed neither.

## Files changed

- `.worklog/` (this entry). No repo code changed.
- Outside the repo: `~/demo-shots/nsit-video/` (tapes, raw clips, voice clips, `edit.mjs`, final `never-say-it-twice-demo.mp4`) and the demo copy at `/Users/Shared/nsit-demo/sachke`.

## Where it stands

Done, waiting for them: a 2:28 cut is at `~/demo-shots/nsit-video/never-say-it-twice-demo.mp4`. They need to watch it, upload it (YouTube, Vimeo or Loom) and send the link. The inline-code scope miss is open if they want it fixed.
