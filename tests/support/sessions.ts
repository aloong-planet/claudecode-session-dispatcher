/** The session a test stands in for, and another conversation, as Claude Code names a session. */
export const SESSION = "c97a8f9a-26a0-473f-8829-eeb79f7298e0";
export const OTHER_SESSION = "78744021-cd3b-490e-b601-5575fbb91cd6";

/** A synthetic prompt and the assistant request it produced, exactly at the compaction floor. */
export function modelTurn(sessionId: string): string {
  const main = { sessionId, isSidechain: false };
  const usage = { input_tokens: 7, cache_creation_input_tokens: 13, cache_read_input_tokens: 199_980 };
  const records = [
    { ...main, type: "user", timestamp: "2026-11-11T06:40:00.000Z", message: { role: "user", content: "Continue." } },
    { ...main, type: "assistant", timestamp: "2026-11-11T06:40:01.000Z", message: { role: "assistant", usage } },
  ];
  return records.map((record) => `${JSON.stringify(record)}\n`).join("");
}
