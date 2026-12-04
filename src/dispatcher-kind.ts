import { APP_VARIABLES, appVariables } from "../plugin/hooks/pool-rule.ts";

/** The environment variable in which the start-up command and the desktop app leave the process ID of the dispatcher session they start. */
export const DISPATCHER_MARK = "CLAUDE_SESSION_POOL_DISPATCHER_PID";

/** Which kind of dispatcher session the attached session is, if it is one. */
export type DispatcherKind =
  | { kind: "start-up command" }
  | { kind: "desktop app"; sessionName: string; tmux: string; socket: string };

/**
 * What the environment `env` of the server says about the attached session, whose process ID is `sessionPid`
 * (docs/specs/claude-session-pool.md, "Which session is the dispatcher session"; `appVariables` for the app's part).
 */
export function dispatcherKind(env: Record<string, string | undefined>, sessionPid: number): DispatcherKind | undefined {
  // A session started from inside a dispatcher session inherits the mark, but its process ID differs from it.
  if (env[DISPATCHER_MARK] !== String(sessionPid)) return undefined;
  const app = appVariables(APP_VARIABLES.map((name) => env[name]));
  if (app === "none") return { kind: "start-up command" };
  if (app === "some") return undefined;
  return { kind: "desktop app", ...app };
}
