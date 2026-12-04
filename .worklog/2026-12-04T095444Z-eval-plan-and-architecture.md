# Runtime question settled, eval-first plan and architecture proposed

## Their words

> [pasted: screenshot of a thread in the hackathon Slack channel, where an organiser answers that the judging run is on an isolated instance and that the README should say how to run the entry, including the dependencies it needs]
>
> we can use any language and dependecies.ok now let plan for architecture.
>
> We should lavrage the huge historical data of my old claude code seassion to optimzie this plugin best of our ability. i am thinking to create some type of deterministic eval. for each job find real example from history. create the plugin than test with eval. this way we can run agent in loop and start hill climing. what do you think ?

## What I did

- I read the screenshot. It settles the open point from my design: any language is allowed as long as the README lists what to install.
- I gave my opinion on their eval idea: I agree with it, with four conditions. Only the grading and the hook layer can be deterministic, not the agent. A held-back set of cases is needed so the loop does not overfit to their own way of writing. Raw history holds client work, so it stays outside this repo and the repo gets rewritten, client-free cases. The score must count cost (context added, false blocks) and not only catches.
- I proposed an architecture in chat: a two-level eval (replay of recorded hook inputs, and full two-session runs), the plugin layout, the case format and the order of work.
- I wrote no plugin code and created no files besides this entry.

## Files changed

- `.worklog/` (this entry)

## Where it stands

Waiting for them to approve the plan before I build the eval harness.
