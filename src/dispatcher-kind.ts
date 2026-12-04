/** The environment variable in which the start-up command and the desktop app leave the process ID of the dispatcher session they start. */
export const DISPATCHER_MARK = "CLAUDE_SESSION_POOL_DISPATCHER_PID";
/** The variables in which the desktop app gives a dispatcher session it starts its session name and its tmux server. */
export const APP_VARIABLES = {
  sessionName: "CLAUDE_SESSION_POOL_DISPATCHER_NAME",
  tmux: "CLAUDE_SESSION_POOL_TMUX",
  socket: "CLAUDE_SESSION_POOL_TMUX_SOCKET",
} as const;

/** Which kind of dispatcher session the attached session is, if it is one. */
export type DispatcherKind =
  | { kind: "start-up command" }
  | { kind: "desktop app"; sessionName: string; tmux: string; socket: string };

/**
 * What the environment `env` of the server says about the attached session, whose process ID is `sessionPid`
 * (docs/specs/claude-session-pool.md, "Which session is the dispatcher session"). A session the desktop app started
 * as a dispatcher has the mark and all of the app's variables; one that has the mark and only some of them is taken for
 * no dispatcher session, so that its pool is neither the Terminal.app pool of its directory nor a pool without its
 * tmux server (session-workspace::CON-002).
 */
export function dispatcherKind(env: Record<string, string | undefined>, sessionPid: number): DispatcherKind | undefined {
  // A session started from inside a dispatcher session inherits the mark, but its process ID differs from it.
  if (env[DISPATCHER_MARK] !== String(sessionPid)) return undefined;
  const sessionName = env[APP_VARIABLES.sessionName];
  const tmux = env[APP_VARIABLES.tmux];
  const socket = env[APP_VARIABLES.socket];
  const given = [sessionName, tmux, socket].filter((value) => value !== undefined && value !== "");
  if (given.length === 0) return { kind: "start-up command" };
  if (given.length < 3) return undefined;
  return { kind: "desktop app", sessionName: sessionName!, tmux: tmux!, socket: socket! };
}
