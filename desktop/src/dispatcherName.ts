// The name a dispatcher or a standalone session is started under, taken from what the owner types in the creation card.

/** What the creation card starts: a dispatcher, which the interface offers as a session pool, or a standalone session. */
export type StartKind = "dispatcher" | "standalone";

/** A name a session of a project has, with the session's kind. */
export interface TakenName {
  name: string;
  kind: StartKind;
}

/** The name a project's first session of each kind is given (session-workspace-creation::US-001/AC-01, session-workspace-creation::US-006/AC-03). */
const FIRST: Record<StartKind, string> = { dispatcher: "dispatcher", standalone: "session" };

/** What the interface calls a session of each kind. */
const WORDS: Record<StartKind, string> = { dispatcher: "主会话", standalone: "普通会话" };

/**
 * The name the creation card offers for a session of `kind` in a project whose dispatchers and standalone sessions have
 * the names `taken` (session-workspace-creation::US-001/AC-01, session-workspace-creation::US-006/AC-03): `dispatcher` or `session`, or
 * that with `-<n>`, the smallest unused `n` from 2, when the project has a session of that name.
 */
export function prefilledName(taken: readonly string[], kind: StartKind = "dispatcher"): string {
  const first = FIRST[kind];
  if (!taken.includes(first)) return first;
  let n = 2;
  while (taken.includes(`${first}-${n}`)) n++;
  return `${first}-${n}`;
}

/**
 * What the owner typed, as the name of a session of `project`, whose dispatchers and standalone sessions, which share
 * its names, have the names `taken` (session-workspace-creation::US-001/AC-03, session-workspace-creation::US-006/AC-04): the text
 * without the spaces around it, or the reason it is refused, which words the kind of the session that has the name.
 */
export function checkName(
  typed: string,
  project: string,
  taken: readonly TakenName[],
): { name: string; refusal?: never } | { name?: never; refusal: string } {
  const name = typed.trim();
  if (name === "") return { refusal: "请输入名称。" };
  const holder = taken.find((each) => each.name === name);
  if (holder) return { refusal: `${project} 已有名为 ${name} 的${WORDS[holder.kind]}。` };
  return { name };
}
