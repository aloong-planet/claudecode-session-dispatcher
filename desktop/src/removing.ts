// Taking a session out of the workspace (docs/specs/session-workspace-removal.md): what is said of it in the session's
// offline view, what keeps the session in the workspace, and which one the window shows after it.

import type { Session } from "./backend.ts";
import { covers, type Restores } from "./restoring.ts";
import type { SidebarProject } from "./sidebar.ts";

/** What 确认移除 does with a session of each kind that can be removed (session-workspace-removal::US-001/AC-02). */
export const removalEffects = {
  standalone: "从列表里移除，对话保留，用 /resume 可以找回。",
  dispatcher: "连同它的 worker 从列表里移除，对话都保留，用 /resume 可以找回；worker 名单和任务板另存，不删除。",
} as const;

/**
 * Why `session`, an offline dispatcher or standalone session of `sessions`, cannot be removed now; null while it can
 * (session-workspace-removal::US-001/AC-04).
 */
export function keptBy(session: Session, sessions: readonly Session[], { running }: Restores): string | null {
  if (sessions.some((each) => each.dispatcherId === session.id && each.offline === null)) return "还有 worker 在运行，都停了才能移除。";
  if (running && covers(running.scope, session, sessions)) return "正在恢复，结束后才能移除。";
  return null;
}

/**
 * The session the window shows once `removed` is gone (session-workspace-removal::US-001/AC-07): of the dispatchers and
 * standalone sessions of `projects`, in the sidebar's order, the next one in a project that is not `collapsed` or, after
 * the last one, the one before; undefined where there is none.
 */
export function nextAfter(removed: Session, projects: readonly SidebarProject[], collapsed: ReadonlySet<string>): Session | undefined {
  const rows = projects.flatMap(({ dispatchers, sessions }) => [...dispatchers.map(({ session }) => session), ...sessions]);
  const at = rows.findIndex((each) => each.id === removed.id);
  const shown = (each: Session) => !collapsed.has(each.projectKey);
  return rows.slice(at + 1).find(shown) ?? rows.slice(0, at).filter(shown).at(-1);
}
