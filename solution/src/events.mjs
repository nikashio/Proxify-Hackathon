// @ts-check
// One handler per hook event. Each returns the JSON to print, or undefined for
// "say nothing". Skeleton: every handler is silent.

/** @typedef {import('./types.mjs').HookInput} HookInput */
/** @typedef {import('./types.mjs').HookOutput} HookOutput */
/** @typedef {import('./types.mjs').RunContext} RunContext */
/** @typedef {(input: HookInput, ctx: RunContext) => HookOutput | undefined} Handler */

/** @type {Handler} Run `check`, then inject the capture protocol, global memories and stale flags. */
export function onSessionStart(input, ctx) { void input; void ctx; return undefined; }

/** @type {Handler} Inject prompt-scoped memories; record the redacted prompt; flag durable decisions. */
export function onUserPromptSubmit(input, ctx) { void input; void ctx; return undefined; }

/** @type {Handler} Inject command/path-scoped memories once per session; enforce guards. */
export function onPreToolUse(input, ctx) { void input; void ctx; return undefined; }

/** @type {Handler} Ask for a lesson when a similar command now succeeds after a recent failure. */
export function onPostToolUse(input, ctx) { void input; void ctx; return undefined; }

/** @type {Handler} Record the failed command in session scratch (redacted). */
export function onPostToolUseFailure(input, ctx) { void input; void ctx; return undefined; }

/** @type {Handler} Block once when something worth remembering was not recorded. */
export function onStop(input, ctx) { void input; void ctx; return undefined; }

/** @type {Handler} Delete session scratch. */
export function onSessionEnd(input, ctx) { void input; void ctx; return undefined; }

/** @type {Record<string, Handler>} */
export const handlers = {
  SessionStart: onSessionStart,
  UserPromptSubmit: onUserPromptSubmit,
  PreToolUse: onPreToolUse,
  PostToolUse: onPostToolUse,
  PostToolUseFailure: onPostToolUseFailure,
  Stop: onStop,
  SessionEnd: onSessionEnd,
};
