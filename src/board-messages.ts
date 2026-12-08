// Board messages (docs/specs/task-board.md, "Board messages"): after a server commits a change to the board of a
// dispatcher session the desktop app started, it tells the app's board socket which board changed, so that the app
// reads it again (ADR-0014). The message carries no task data, and a server that cannot reach the socket sends nothing.
import { createConnection } from "node:net";

/** The environment variable in which the desktop app, and the plugin's server for the workers it opens, give a session the path of the app's board socket. */
export const BOARD_SOCKET_VARIABLE = "CLAUDE_SESSION_POOL_BOARD_SOCKET";

/** task-board::REQ-006/AC-02: how long a server tries to reach the socket. */
export const REACH_MS = 1000;

/**
 * Sends the board socket at `socket` the message naming the board whose key is `key`, without waiting for it: the
 * change and the tool's result do not depend on it (task-board::REQ-006/AC-02). Every failure is dropped.
 */
export function sendBoardMessage(socket: string, key: string): void {
  const connection = createConnection(socket);
  connection.setTimeout(REACH_MS, () => connection.destroy());
  connection.on("error", () => connection.destroy());
  connection.on("connect", () => {
    connection.setTimeout(0);
    connection.end(`${JSON.stringify({ version: 1, board: key })}\n`);
  });
}
