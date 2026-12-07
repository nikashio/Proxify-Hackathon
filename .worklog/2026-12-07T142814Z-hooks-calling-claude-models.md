**Their words:**
can we call haiku or like claude code model in hooks ? i mean to use from claude code susbcription ?

**What I did:**
I answered a question, no code changes. I checked the plugin's hooks.json (all hooks are `type: "command"` running hook.mjs, no model calls today), looked up Claude Code's hook entry types in the Context7 docs (`command`, `http`, `prompt`, `agent`, `mcp_tool`), and checked `claude --help` for the `--bare` and `--model` flags. I explained the three ways to get a model call from a hook on the subscription, and the catches (recursion, `--bare` skipping keychain reads, latency against hook timeouts).

**Files changed:**
none (besides this log entry)

**Where it stands:**
Done, question answered. Waiting on them if they want one of the options wired into the plugin.
