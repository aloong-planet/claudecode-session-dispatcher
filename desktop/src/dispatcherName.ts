// The name a dispatcher is started under, taken from what the owner types in the creation card.

/**
 * What the owner typed, as a dispatcher name (session-workspace::US-001/AC-03): the text without the spaces around it,
 * or the reason it is refused.
 */
export function checkName(typed: string): { name: string; refusal?: never } | { name?: never; refusal: string } {
  const name = typed.trim();
  return name === "" ? { refusal: "请输入名称。" } : { name };
}
