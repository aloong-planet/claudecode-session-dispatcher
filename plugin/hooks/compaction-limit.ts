const MINIMUM_INPUT_TOKENS = 300_000;

/** Both compact_self handlers check the latest request before arranging a compaction. */
export function compactionRefusal(tokens: number | undefined): string | undefined {
  const requirement = "compact_self requires at least 300,000 input tokens.";
  if (tokens === undefined || !Number.isSafeInteger(tokens) || tokens < 0) {
    return `${requirement} The latest request's input token count is unavailable.`;
  }
  if (tokens < MINIMUM_INPUT_TOKENS) return `${requirement} The latest request used ${tokens}.`;
  return undefined;
}
