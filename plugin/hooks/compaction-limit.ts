// The size check both compact_self handlers make, and the plugin option that sets its floor
// (claude-session-pool-compact-self::US-001/AC-11, claude-session-pool-compact-self::US-003). The plugin's manifest
// declares the option with the same default, lowest and highest value.

/** The plugin option that sets the floor. */
export const FLOOR_OPTION = "compact_self_min_input_tokens";
const DEFAULT_FLOOR = 300_000;
const LOWEST_FLOOR = 200_000;
const HIGHEST_FLOOR = 1_000_000;

/** The floor a handler holds: the input tokens it requires, or, for a value of the option that is not valid, that value as its errors show it. */
export type Floor = { tokens: number } | { invalid: string };

/** A whole number with its thousands grouped, as in 300,000. */
const grouped = (tokens: number): string => String(tokens).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * The floor for a value of the option as the mod receives it. No value, or an empty text, which Claude Code counts as
 * not set yet passes on in place of the default, means the option's default (claude-session-pool-compact-self::US-003/AC-04).
 */
export function floorOf(value: unknown): Floor {
  if (value === undefined || value === "") return { tokens: DEFAULT_FLOOR };
  if (typeof value === "number" && Number.isInteger(value) && value >= LOWEST_FLOOR && value <= HIGHEST_FLOOR) return { tokens: value };
  return { invalid: typeof value === "number" ? String(value) : (JSON.stringify(value) ?? typeof value) };
}

/** The floor for the text the server is started with, a number as Claude Code writes one; no text, or an empty one, means the option's default. */
export function floorOfText(text: string | undefined): Floor {
  return floorOf(text !== undefined && /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text);
}

/** Why a handler that holds a value of the option that is not valid refuses every call. */
const invalidOption = (held: string): string =>
  `the plugin option ${FLOOR_OPTION} holds ${held}, which is not a whole number from ${grouped(LOWEST_FLOOR)} to ${grouped(HIGHEST_FLOOR)}`;

/** The refusal of every call by a handler that holds a value of the option that is not valid, which comes before any other refusal (claude-session-pool-compact-self::US-003/AC-03). */
export function optionRefusal(floor: Floor): string | undefined {
  return "invalid" in floor ? `compact_self refuses every call because ${invalidOption(floor.invalid)}.` : undefined;
}

/** Both compact_self handlers check the latest request before arranging a compaction. */
export function compactionRefusal(tokens: number | undefined, floor: Floor): string | undefined {
  if ("invalid" in floor) return optionRefusal(floor);
  const requirement = `compact_self requires at least ${grouped(floor.tokens)} input tokens.`;
  if (tokens === undefined || !Number.isSafeInteger(tokens) || tokens < 0) {
    return `${requirement} The latest request's input token count is unavailable.`;
  }
  if (tokens < floor.tokens) return `${requirement} The latest request used ${tokens}.`;
  return undefined;
}

/** The description of compact_self that the server offers, for the floor the server holds (claude-session-pool-compact-self::US-003/AC-06). */
export function compactSelfDescription(floor: Floor): string {
  if ("invalid" in floor) {
    return `Compacts this session's own conversation, but every call is refused because ${invalidOption(floor.invalid)}. Takes no arguments and reaches no other session.`;
  }
  return `Request compaction only when you intend to compact this session and its latest request used at least ${grouped(floor.tokens)} input tokens. For an accepted call, end the turn so compaction can run. When the compaction has finished, this session is woken and carries on from its summary. The result says how the compaction was arranged. Takes no arguments and reaches no other session.`;
}
