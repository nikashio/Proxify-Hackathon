// @ts-check
// Shared typedefs for never-say-it-twice. No runtime code: import types with
//   /** @typedef {import('./types.mjs').Memory} Memory */
// See docs/CONTRACT.md for the meaning of every field.

/**
 * @typedef {null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }} JsonValue
 * @typedef {{ [key: string]: JsonValue }} JsonObject
 */

/** @typedef {'decision' | 'rule' | 'lesson' | 'fact'} MemoryKind */
/** @typedef {'active' | 'retired' | 'stale'} MemoryStatus */
/** @typedef {'shared' | 'local'} MemoryTier */

/**
 * Where a memory applies. Either global, or any mix of the three scoped lists.
 * @typedef {object} Scope
 * @property {boolean} [global]     true: delivered at SessionStart
 * @property {string[]} [paths]     globs relative to the project, e.g. "src/checkout/**"
 * @property {string[]} [commands]  regex sources tested against a Bash command
 * @property {string[]} [prompts]   keywords tested against a user prompt
 */

/**
 * End condition. Exactly one key is set (plus `base` beside `gitBranchMerged`).
 * @typedef {object} Until
 * @property {string} [date]            YYYY-MM-DD; met once today is after it
 * @property {string} [fileAbsent]      project-relative path; met when it does not exist
 * @property {string} [fileExists]      project-relative path; met when it exists
 * @property {string} [gitTag]          tag name or glob; met when a matching tag exists
 * @property {string} [gitBranchMerged] branch name; met when merged into HEAD
 * @property {string} [base]            with gitBranchMerged only: the HEAD commit when the memory was saved (optional)
 * @property {string} [note]            free text; never met automatically
 */

/** @typedef {'Bash' | 'Edit' | 'Write'} GuardTool */
/** @typedef {'watch' | 'block'} GuardMode */

/**
 * @typedef {object} Guard
 * @property {GuardTool} tool
 * @property {string} pattern   regex source; Bash: tested against the command, Edit/Write: against the project-relative path
 * @property {GuardMode} mode
 * @property {string} instead   what to do instead, quoted in the deny reason
 * @property {string} [content] Edit/Write only: regex source tested against the text being written; the guard then fires only when the path and this both match
 */

/**
 * One memory file: `<project>/.claude/memory[.local]/<id>.md`.
 * @typedef {object} Memory
 * @property {string} id
 * @property {MemoryKind} kind
 * @property {MemoryStatus} status
 * @property {string} who
 * @property {string} when          ISO date YYYY-MM-DD
 * @property {string} why
 * @property {string} [source]
 * @property {Scope} scope
 * @property {Until} [until]
 * @property {string[]} [anchors]   "path" or "path#symbol"
 * @property {Guard} [guard]
 * @property {string} [verify]      shell command that exits 0 when the codebase obeys the rule
 * @property {number} strikes      committed strikes (older versions wrote them here; new ones are local)
 * @property {number} [localStrikes] strikes counted on this machine, derived from the local strike log, not stored
 * @property {string} [supersedes]
 * @property {string} [beside]      ids of same-topic memories it was saved next to on purpose (--keep-both), comma separated
 * @property {string} [retiredReason]
 * @property {Record<string, string>} [extra] unknown frontmatter lines, kept verbatim on rewrite
 * @property {string} rule          body text without the Why: line
 * @property {MemoryTier} tier      derived from the folder, not stored
 * @property {string} file          absolute path, derived, not stored
 */

/**
 * Fields common to every hook input.
 * @typedef {object} HookInputBase
 * @property {string} session_id
 * @property {string} transcript_path
 * @property {string} cwd
 * @property {string} hook_event_name
 */

/**
 * Tool input as Claude Code sends it. Only the fields we read are listed.
 * @typedef {object} ToolInput
 * @property {string} [command]    Bash
 * @property {string} [file_path]  Read / Edit / Write (absolute)
 * @property {string} [content]    Write
 * @property {string} [old_string] Edit
 * @property {string} [new_string] Edit
 * @property {string} [notebook_path] NotebookEdit (absolute)
 * @property {string} [new_source]    NotebookEdit
 * @property {{ old_string?: string, new_string?: string }[]} [edits] MultiEdit
 * @property {string} [subagent_type] Agent / Task
 * @property {string} [prompt]        Agent / Task
 * @property {string} [description]   Agent / Task
 */

/**
 * Union of the event-specific fields. Every field beyond the base is optional
 * because which ones are present depends on hook_event_name.
 * @typedef {object} HookEventFields
 * @property {string} [source]                 SessionStart: startup | resume | clear | compact
 * @property {string} [prompt]                 UserPromptSubmit
 * @property {string} [tool_name]              PreToolUse / PostToolUse / PostToolUseFailure
 * @property {ToolInput} [tool_input]
 * @property {JsonValue} [tool_response]       PostToolUse
 * @property {string} [error]                  PostToolUseFailure
 * @property {boolean} [stop_hook_active]      Stop
 * @property {string} [last_assistant_message] Stop
 * @property {string} [reason]                 SessionEnd
 * @property {string} [agent_id]               SubagentStart, and every hook fired inside a subagent (absent for the main agent)
 * @property {string} [agent_type]             as agent_id, e.g. "general-purpose"
 */

/** @typedef {HookInputBase & HookEventFields} HookInput */

/**
 * @typedef {object} HookSpecificOutput
 * @property {string} hookEventName
 * @property {string} [additionalContext]
 * @property {'allow' | 'deny' | 'ask'} [permissionDecision]
 * @property {string} [permissionDecisionReason]
 */

/**
 * What a handler may print on stdout (as JSON).
 * @typedef {object} HookOutput
 * @property {HookSpecificOutput} [hookSpecificOutput]
 * @property {'block'} [decision]
 * @property {string} [reason]
 * @property {string} [systemMessage]  one `memory: ...` notice line shown to the user, never to the model
 */

/**
 * @typedef {'saved' | 'superseded' | 'refused' | 'recalled' | 'retired' | 'stale' | 'revived' | 'warned'
 *   | 'blocked' | 'secret-blocked' | 'held' | 'nudged' | 'lesson-asked' | 'steered' | 'deferred'
 *   | 'missed' | 'repeated' | 'accepted' | 'dismissed' | 'first-run' | 'suggested' | 'reviewed' | 'outdated' | 'reminded' | 'error'} HistoryType
 */

/**
 * One line of `<local root>/.claude/memory.local/history.jsonl`. Never holds a secret,
 * a full prompt or tool output: ids, counts, relative paths, reason classes, short redacted clips.
 * @typedef {object} HistoryEntry
 * @property {string} t          ISO timestamp
 * @property {string} session    first 8 characters of the session id, or "cli"
 * @property {'hook' | 'cli'} via
 * @property {string} event      hook event name or nsit subcommand
 * @property {HistoryType} type
 * @property {string[]} [ids]    memory ids
 * @property {string} [detail]   redacted, clipped
 */

/**
 * Environment a hook or the CLI runs in.
 * @typedef {object} RunContext
 * @property {string} projectDir  CLAUDE_PROJECT_DIR, else cwd
 * @property {string} dataDir     CLAUDE_PLUGIN_DATA, else an OS temp dir
 */

export {};
