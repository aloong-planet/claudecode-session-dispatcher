// Restoring a project, a pool or a standalone session (session-workspace::US-003/AC-07, AC-10, AC-11), and starting a
// hibernated dispatcher or standalone session (session-workspace-idle-stop::US-005/AC-01): what each restore covers and
// sets out for, the queue of restores, which buttons are shown and how a session is labelled meanwhile.

import type { RestoreScope, Session } from "./backend.ts";

/** The restore that runs, with the sessions it has still to finish with, and those that wait, in the order chosen. */
export interface Restores {
  running: { scope: RestoreScope; pending: readonly string[] } | null;
  waiting: readonly RestoreScope[];
}

export const noRestores: Restores = { running: null, waiting: [] };

/** Whether `a` and `b` are the same project's, pool's or standalone session's restore, or the same 启动. */
export function sameScope(a: RestoreScope, b: RestoreScope): boolean {
  if (a.kind !== b.kind || a.key !== b.key) return false;
  return a.kind === "project" || a.name === (b as typeof a).name;
}

/**
 * Whether the restore of `scope` covers `session` of `sessions` (session-workspace::US-003/AC-11): a project's covers its
 * dispatchers, their workers and its standalone sessions; a pool's its dispatcher and its workers; a standalone
 * session's that session; 启动 its dispatcher or standalone session alone.
 */
export function covers(scope: RestoreScope, session: Session, sessions: readonly Session[]): boolean {
  if (session.projectKey !== scope.key) return false;
  switch (scope.kind) {
    case "project":
      return true;
    case "pool": {
      const dispatcher =
        session.kind === "worker" ? sessions.find((each) => each.id === session.dispatcherId) : session;
      return dispatcher?.kind === "dispatcher" && dispatcher.name === scope.name && dispatcher.projectKey === scope.key;
    }
    case "standalone":
      return session.kind === "standalone" && session.name === scope.name;
    case "start":
      return session.kind !== "worker" && session.name === scope.name;
  }
}

/**
 * The sessions of `sessions` the restore of `scope` sets out to bring back when it starts, in the window's order: those it
 * covers that are offline and that `wouldRestore` says a restore would bring back, which no hibernated session is, and a
 * hibernated dispatcher under which it sets out for a worker (session-workspace-idle-stop::REQ-002/AC-02); 启动 sets out
 * for its hibernated session whatever its reason, and the restore says why one it cannot start is not brought back
 * (session-workspace-idle-stop::US-005/AC-01).
 */
export function setsOutFor(scope: RestoreScope, sessions: readonly Session[], wouldRestore: (session: Session) => boolean): string[] {
  const covered = sessions.filter((session) => session.offline !== null && covers(scope, session, sessions));
  if (scope.kind === "start") {
    return covered.filter((session) => session.hibernated !== null || wouldRestore(session)).map((session) => session.id);
  }
  const workerWanted = (dispatcher: Session) =>
    covered.some((worker) => worker.kind === "worker" && worker.dispatcherId === dispatcher.id && wouldRestore(worker));
  return covered
    .filter((session) => wouldRestore(session) || (session.kind === "dispatcher" && session.hibernated !== null && workerWanted(session)))
    .map((session) => session.id);
}

/** 启动 of a hibernated dispatcher or standalone session; a worker has none (session-workspace-idle-stop::US-005/AC-02). */
export function startScope(session: Session): RestoreScope | null {
  return session.kind === "worker" ? null : { kind: "start", key: session.projectKey, name: session.name };
}

/** The restore of `session`'s own row: its pool's for a dispatcher, its own for a standalone session; a worker has none. */
export function rowScope(session: Session): RestoreScope | null {
  switch (session.kind) {
    case "dispatcher":
      return { kind: "pool", key: session.projectKey, name: session.name };
    case "standalone":
      return { kind: "standalone", key: session.projectKey, name: session.name };
    case "worker":
      return null;
  }
}

/** The restore that an offline session's view offers: its pool's for a dispatcher or a worker, its own for a standalone one. */
export function viewScope(session: Session, sessions: readonly Session[]): RestoreScope | null {
  if (session.kind !== "worker") return rowScope(session);
  const dispatcher = sessions.find((each) => each.id === session.dispatcherId);
  return dispatcher ? rowScope(dispatcher) : null;
}

/** Whether the restore of `scope` runs or waits. */
export function restoreState(scope: RestoreScope, restores: Restores): "running" | "waiting" | null {
  if (restores.running && sameScope(restores.running.scope, scope)) return "running";
  return restores.waiting.some((each) => sameScope(each, scope)) ? "waiting" : null;
}

/**
 * Whether the button of the restore of `scope` is shown (session-workspace::US-003/AC-10): while a session it covers is
 * offline, is one `wouldRestore` says a restore would bring back and is covered by no restore that runs or waits; and
 * while its own restore runs or waits.
 */
export function restoreShown(
  scope: RestoreScope,
  sessions: readonly Session[],
  restores: Restores,
  wouldRestore: (session: Session) => boolean,
): boolean {
  if (restoreState(scope, restores) !== null) return true;
  const queued = [...(restores.running ? [restores.running.scope] : []), ...restores.waiting];
  return sessions.some(
    (session) =>
      session.offline !== null &&
      covers(scope, session, sessions) &&
      wouldRestore(session) &&
      !queued.some((each) => covers(each, session, sessions)),
  );
}

/** Of `restores`, only those of `scope`: a hibernated session shows only its own 启动's labels. */
export function onlyOf(scope: RestoreScope, restores: Restores): Restores {
  return {
    running: restores.running && sameScope(restores.running.scope, scope) ? restores.running : null,
    waiting: restores.waiting.filter((each) => sameScope(each, scope)),
  };
}

/**
 * How a restore labels `session` (session-workspace::US-003/AC-07): 恢复中 while the running restore has still to finish
 * with it; 等待恢复 while a waiting restore would set out for it (`setsOutFor`) and no running one covers it; otherwise
 * nothing.
 */
export function restoreLabel(
  session: Session,
  sessions: readonly Session[],
  restores: Restores,
  wouldRestore: (session: Session) => boolean,
): "restoring" | "waiting" | null {
  const { running, waiting } = restores;
  if (running?.pending.includes(session.id)) return "restoring";
  if (session.offline === null) return null;
  if (running && covers(running.scope, session, sessions)) return null;
  return waiting.some((scope) => setsOutFor(scope, sessions, wouldRestore).includes(session.id)) ? "waiting" : null;
}
