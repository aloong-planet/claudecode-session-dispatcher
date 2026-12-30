import { realpathSync } from "node:fs";

/** A path with its symbolic links resolved, or the path as given when it cannot be resolved. */
export function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The directory the attached session was started in, which is the pool directory of a dispatcher session. Claude Code
 * gives it to the plugin's server and to its hooks in `CLAUDE_PROJECT_DIR`, and the session keeps it wherever it moves
 * (docs/specs/claude-session-pool-plugin.md, "Server and hook processes"), so that a server and a hook that ask here agree.
 */
export function startDirectory(): string {
  return canonical(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
}
