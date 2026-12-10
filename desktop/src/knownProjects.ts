// What the creation card does with the list of known projects that needs no window: which rows a search keeps and where
// the highlight goes (session-workspace-creation::US-001/AC-12).

import type { KnownProject, KnownSource } from "./backend.ts";

/** How each tool is named on a row (session-workspace-creation::US-001/AC-09). */
export const sourceLabels: Record<KnownSource, string> = { claude: "Claude Code", codex: "Codex" };

/**
 * The projects that keep their row while `typed` is in the search box: those whose folder name or full path contains
 * the text without the spaces around it, ignoring case; all of them while it is empty.
 */
export function matching(projects: readonly KnownProject[], typed: string): KnownProject[] {
  const text = typed.trim().toLowerCase();
  if (text === "") return [...projects];
  return projects.filter(
    (project) => project.name.toLowerCase().includes(text) || project.path.toLowerCase().includes(text),
  );
}

/** The row that the highlight on row `highlight` of `count` moves to: ↓ to the next, ↑ to the one before, round the list. */
export function moved(highlight: number, count: number, key: "ArrowDown" | "ArrowUp"): number {
  if (count === 0) return 0;
  return (highlight + (key === "ArrowDown" ? 1 : count - 1)) % count;
}
