// How the roster arranges and counts the workspace's sessions.

import type { Session, SessionState } from "./backend.ts";

/** A project of the roster with its dispatchers. */
export interface RosterProject {
  key: string;
  name: string;
  dispatchers: Session[];
}

/** tmux numbers its sessions `$0`, `$1`, … in the order it creates them. */
function creationOrder(id: string): number {
  return Number(id.slice(1));
}

/**
 * The sessions grouped by project (session-workspace::US-002/AC-01): dispatchers in the order they started, and
 * projects in the order of their first dispatcher's start. Sessions of one project share its key, the main checkout or
 * the plain folder, whichever folder each started in.
 */
export function rosterProjects(sessions: readonly Session[]): RosterProject[] {
  const byStart = [...sessions].sort(
    (a, b) => a.created - b.created || creationOrder(a.id) - creationOrder(b.id),
  );
  const projects = new Map<string, RosterProject>();
  for (const session of byStart) {
    let project = projects.get(session.projectKey);
    if (!project) {
      project = { key: session.projectKey, name: session.project, dispatchers: [] };
      projects.set(session.projectKey, project);
    }
    project.dispatchers.push(session);
  }
  return [...projects.values()];
}

/**
 * The state a row shows. A session Claude Code does not list yet is starting or asking whether to trust its folder,
 * and is shown as waiting for the owner.
 */
export function shownState(state: SessionState | null): SessionState {
  return state ?? "waiting";
}

export const stateLabels: Record<SessionState, string> = {
  idle: "空闲",
  busy: "工作中",
  waiting: "等你处理",
};

/** The roster header's counts across the workspace (session-workspace::US-002/AC-01). */
export function workspaceCounts(sessions: readonly Session[]): { online: number; waiting: number } {
  return {
    online: sessions.length,
    waiting: sessions.filter((session) => shownState(session.state) === "waiting").length,
  };
}
