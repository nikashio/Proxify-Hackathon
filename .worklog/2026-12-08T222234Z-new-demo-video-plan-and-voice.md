**Their words:**

ok i have made lot of update to this plugin check this out what did we add [Thread: Never-Say-It-Twice Judge Readiness] this seassion mostly and plan for a new video demo

Okay, I want I wanna use the voiceover from the Eleven Labs My Voice, Nikashio recorded voice. But I want it to, to be, should be around three minutes, and we should showcase really well how this plugin works, will represent each six jobs with real-life examples on a real projects.

the session i share d has the key and voice id can you not use that ?

It's not in Trustcore because I shared it with the form, T3 code form.

[Thread: Claude Models From Claude Code Hooks] How can I wait for this? because it's gonna do a test, real test now, and like I want the test to feel real, like testing a real project, and with a rules that actually matter. This is done. show me the sample voice, the script, and after I approve, we can record a video. You know how and what the video should contain?

**What I did:**

- I read the judge-readiness thread and its commits on origin/main, then summarised what was added per job.
- I planned a new video of about 3 minutes covering all six jobs on two of their own projects (sachke and their Python search tool).
- I found the ElevenLabs key they had shared earlier through the T3 Code secret form, and their cloned voice "nikashio" on the account. I never printed the key.
- I froze the latest plugin (main 6e5db27) and made fresh demo copies outside the home folder, then ran trial sessions with `claude -p` to check each scene.
- The trials found two plugin gaps: a reworded copy of a saved rule is saved again, and a rule that contradicts a guarded rule is saved without refusal. I did not fix either.
- I wrote the narration and generated it with their voice (19 clips, about 2,400 characters), plus a full preview and a 22 second sample. Nothing is recorded yet: they asked to approve first.

**Files changed:** none in the repo apart from this entry. Outside the repo: demo-shots/nsit-video2 (setup, trial script, voice clips, previews) and the demo copies under /Users/Shared.

**Where it stands:** waiting for them to approve the voice and the script before I record.
