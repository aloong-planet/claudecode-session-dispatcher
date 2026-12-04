// The name a dispatcher is started under, taken from what the owner types in the creation card.

/** The name a project's first dispatcher is given (session-workspace::US-001/AC-01). */
const FIRST = "dispatcher";

/**
 * The name the creation card offers for a dispatcher of a project whose dispatchers have the names `taken`
 * (session-workspace::US-001/AC-01): `dispatcher`, or `dispatcher-<n>` with the smallest unused `n` from 2 when the
 * project has a dispatcher of that name.
 */
export function prefilledName(taken: readonly string[]): string {
  if (!taken.includes(FIRST)) return FIRST;
  let n = 2;
  while (taken.includes(`${FIRST}-${n}`)) n++;
  return `${FIRST}-${n}`;
}

/**
 * What the owner typed, as the name of a dispatcher of `project`, whose dispatchers have the names `taken`
 * (session-workspace::US-001/AC-03): the text without the spaces around it, or the reason it is refused.
 */
export function checkName(
  typed: string,
  project: string,
  taken: readonly string[],
): { name: string; refusal?: never } | { name?: never; refusal: string } {
  const name = typed.trim();
  if (name === "") return { refusal: "请输入名称。" };
  if (taken.includes(name)) return { refusal: `${project} 已有名为 ${name} 的主会话。` };
  return { name };
}
