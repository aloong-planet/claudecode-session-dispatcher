// When a turn of a conversation ended, as the last prompt or response of its transcript tells it
// (docs/specs/session-workspace-waiting.md, "The end of a turn", "A turn that was cut off"). The desktop app goes by the
// same rules (desktop/src-tauri/src/turn_end.rs), and both are tested on the cases of tests/fixtures/turn-ends.json.
// Claude Code does not document what its records hold.

type TranscriptRecord = Record<string, unknown>;

/** What an interruption leaves as the prompt after what it interrupted. */
const INTERRUPTIONS = ["[Request interrupted by user]", "[Request interrupted by user for tool use]"];

/** What the prompts begin with that are a command of Claude Code itself, or what it printed. */
const COMMANDS = ["<command-name>", "<local-command-"];

/**
 * Whether `record`, a prompt or a response, is one of Claude Code's own, which says nothing of the turn: what a stop hook
 * answers, or what Claude Code adds as it resumes a conversation that was cut off.
 */
export function isOwn(record: TranscriptRecord): boolean {
  return record.isMeta === true || (messageOf(record).model === "<synthetic>" && record.isApiErrorMessage !== true);
}

/**
 * Whether the turn has ended whose last prompt or response is `last`, of the time `at`, for a session that Claude Code lists
 * as `idle` and that started at `started`, both in milliseconds since the epoch: with a response, an error or the end of the
 * session it ran in. It has not while it goes on, and it is none that the owner interrupted.
 */
export function hasEnded(last: TranscriptRecord, at: number, started: number): boolean {
  const { content } = messageOf(last);
  const blocks = Array.isArray(content) ? (content as TranscriptRecord[]) : [];
  if (last.type === "assistant") return !blocks.some((block) => block.type === "tool_use") || at < started;
  const found = typeof content === "string" ? content : blocks.find((block) => block.type === "text")?.text;
  const text = typeof found === "string" ? found : "";
  return !INTERRUPTIONS.includes(text) && !COMMANDS.some((command) => text.startsWith(command)) && at < started;
}

function messageOf(record: TranscriptRecord): TranscriptRecord {
  return typeof record.message === "object" && record.message !== null ? (record.message as TranscriptRecord) : {};
}
