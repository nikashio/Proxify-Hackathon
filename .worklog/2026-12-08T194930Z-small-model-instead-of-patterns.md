# Would a small model call be simpler than more patterns?

- **Their words:**

  > like what this failed in some case isntead of hard coding over optimzing oit would not it make sesne to call haiku model and make it simple ? on backgroudn

- **What I did:**
  - This was a side chat next to the running judge loop. I changed no code.
  - I read the plugin's hook config: every hook is a shell command that runs the Node script, and none calls a model.
  - I searched the installed Claude Code program (version 2.1.337) for hook types. It contains the wording "LLM prompt hook" and "Prompt to evaluate with LLM", so a hook that asks a model exists and would need no API key. I did not try one, so I do not know which events it works on, which model it uses or how long it takes.
  - I told them the idea is right for the sentence reading part, that there are two ways to do it without an API key (the built in model hook, or handing the decision to the model already in the session), and that I would not swap it in tonight because it is untested and the tests and holdout cases were built around the current behaviour.
  - I reminded them once that their own standing rule says never to use Haiku.

- **Files changed:** none besides this entry.

- **Where it stands:** done. It was a question. Whether to try this after hand-in is their call.
