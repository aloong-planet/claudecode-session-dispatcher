// How the sidebar arranges and counts the workspace's sessions.

import type { Session, SessionState } from "./backend.ts";

/** A dispatcher of the sidebar with its workers. */
export interface SidebarDispatcher {
  session: Session;
  workers: Session[];
}

/** A project of the sidebar with its dispatchers and, listed after them, its standalone sessions. */
export interface SidebarProject {
  key: string;
  name: string;
  dispatchers: SidebarDispatcher[];
  sessions: Session[];
}

/**
 * The sessions grouped by project and then dispatcher (session-workspace::US-002/AC-01): projects in the order of
 * `order`, the keys of the snapshot's projects, dispatchers in the snapshot's order, the order in which the app first
 * started or found them, and each dispatcher's workers in the order of its roster, as the snapshot lists them. A
 * project's standalone sessions follow its dispatchers, in the snapshot's order (session-workspace::US-006/AC-06).
 * Sessions of one project share its key, the main checkout or the plain folder, whichever folder each started in. A
 * project that `order` does not name follows those it names, in the order of its first session in the snapshot.
 */
export function sidebarProjects(sessions: readonly Session[], order: readonly string[]): SidebarProject[] {
  const projects = new Map<string, SidebarProject>();
  for (const session of sessions.filter((each) => each.kind !== "worker")) {
    let project = projects.get(session.projectKey);
    if (!project) {
      project = { key: session.projectKey, name: session.project, dispatchers: [], sessions: [] };
      projects.set(session.projectKey, project);
    }
    if (session.kind === "standalone") {
      project.sessions.push(session);
      continue;
    }
    const workers = sessions.filter((worker) => worker.kind === "worker" && worker.dispatcherId === session.id);
    project.dispatchers.push({ session, workers });
  }
  const place = (project: SidebarProject) => {
    const at = order.indexOf(project.key);
    return at === -1 ? order.length : at;
  };
  return [...projects.values()].sort((one, other) => place(one) - place(other));
}

/**
 * Where a session sits in the sidebar, as its row and the detail header name it: its project, and for a worker the
 * dispatcher that owns it (session-workspace::US-002/AC-03).
 */
export function ancestorsOf(session: Session, sessions: readonly Session[]): string[] {
  if (session.kind !== "worker") return [session.project];
  const owner = sessions.find((candidate) => candidate.id === session.dispatcherId);
  return owner ? [session.project, owner.name] : [session.project];
}

/** The `parts` that are there, as the window writes them on one line. */
export const joined = (...parts: (string | null)[]): string => parts.filter((part) => part !== null).join(" · ");

/** `text` with each line break as a space, as the window draws it: a tooltip would break the line. */
export const oneLine = (text: string): string => text.replace(/\s*[\n\r\u2028\u2029]\s*/g, " ");

/**
 * What a session is known by whatever its id, which is its tmux session's while it runs and names its project,
 * dispatcher and slot while it is offline: a dispatcher or a standalone session by its project and name, a worker by
 * its dispatcher and its slot's name (session-workspace::US-002/AC-05, session-workspace::US-006/AC-06).
 */
export function sessionKey(session: Session, sessions: readonly Session[]): string {
  const owner = session.kind === "worker" ? sessions.find((candidate) => candidate.id === session.dispatcherId) : undefined;
  return [session.kind, session.projectKey, owner?.name ?? "", session.name].join("\u001f");
}

/** The session the window shows, and what it is known by; `followed` when it was found by what it is known by. */
export interface Selection {
  active: Session | null;
  activeKey: string | undefined;
  followed: Session | undefined;
}

/**
 * The selected session, the one `selected` names; the one shown before, known by `shownKey`, when its id has changed as
 * it went offline or came back (session-workspace::US-002/AC-05); or, when none is selected or the selected one has
 * gone, the sidebar's first dispatcher, or its first standalone session while it has no dispatcher, the sidebar's
 * projects being in the order of `order` (`sidebarProjects`).
 */
export function selectionOf(
  sessions: readonly Session[],
  order: readonly string[],
  selected: string | null,
  shownKey: string | undefined,
): Selection {
  const byId = sessions.find((session) => session.id === selected);
  const followed = byId ? undefined : sessions.find((session) => sessionKey(session, sessions) === shownKey);
  const projects = sidebarProjects(sessions, order);
  const first =
    projects.find((project) => project.dispatchers.length > 0)?.dispatchers[0]?.session ??
    projects.find((project) => project.sessions.length > 0)?.sessions[0];
  const active = byId ?? followed ?? first ?? null;
  return { active, activeKey: active ? sessionKey(active, sessions) : undefined, followed };
}

/** A running session's state as the window shows it: Claude Code's, or starting. */
export type ShownState = SessionState | "starting";

/**
 * How long, in seconds, a session is starting: one Claude Code does not list, from its start, and an idle worker, from a
 * dispatch to it (session-workspace::US-002/AC-10).
 */
export const STARTING_SECONDS = 15;

/**
 * The state a running session shows at `now`, in seconds (session-workspace::US-002/AC-02). Claude Code lists a session
 * only once its start-up questions are answered, and lists it at first without a status; such a session is starting
 * for 15 seconds, and is then shown as waiting for the owner, who may have a start-up question to answer.
 */
export function shownState(session: Pick<Session, "state" | "created">, now: number): ShownState {
  if (session.state) return session.state;
  return now - session.created < STARTING_SECONDS ? "starting" : "waiting";
}

/** Each state's label; a starting session has none. */
export const stateLabels: Record<ShownState, string | null> = {
  idle: "空闲",
  busy: "工作中",
  waiting: "等你处理",
  starting: null,
};

/** How many of the workspace's `sessions` are online (session-workspace::US-002/AC-01). */
export function onlineCount(sessions: readonly Session[]): number {
  return sessions.filter((session) => session.offline === null).length;
}
