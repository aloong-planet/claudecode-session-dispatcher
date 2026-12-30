import { homedir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { floorOfText } from "../plugin/hooks/compaction-limit.ts";
import { appParts, macAdapters } from "./app-pool.ts";
import { BOARD_SOCKET_VARIABLE } from "./board-messages.ts";
import { dispatcherKind } from "./dispatcher-kind.ts";
import { createServer } from "./mcp.ts";
import { startDirectory } from "./pool-directory.ts";
import { Pool } from "./pool.ts";
import { SelfCompaction } from "./self-compaction.ts";
import { STATE_DIRECTORY } from "./state-directory.ts";
import { taskReporter } from "./task-reporter.ts";
import { WakeState } from "./wake.ts";

/** The argument in which the plugin's manifest hands the server the value of the option compact_self_min_input_tokens. */
const FLOOR_ARGUMENT = "--compact-self-min-input-tokens=";

// The attached session is the process that started this one.
const sessionPid = process.ppid;
const wake = new WakeState(STATE_DIRECTORY);
const adapters = macAdapters();

// Started by something other than the plugin, the server has no such argument and holds the option's default.
const floor = floorOfText(process.argv.slice(2).find((argument) => argument.startsWith(FLOOR_ARGUMENT))?.slice(FLOOR_ARGUMENT.length));

const dispatcher = dispatcherKind(process.env, sessionPid);
// task-board, "Board messages": the session has the app's board socket only where the desktop app or its pool started it.
const boardSocket = process.env[BOARD_SOCKET_VARIABLE] || undefined;

function poolFor(kind: NonNullable<typeof dispatcher>): Pool {
  const directory = startDirectory();
  if (kind.kind === "start-up command") return new Pool({ directory, dispatcherPid: sessionPid, rosterRoot: STATE_DIRECTORY, terminalUserSettings: join(homedir(), ".claude", "settings.json"), wake, ...adapters });
  // claude-session-pool::REQ-010/AC-01
  return new Pool({ directory, dispatcherPid: sessionPid, rosterRoot: STATE_DIRECTORY, wake, boardSocket, ...adapters, ...appParts(kind, kind.sessionName) });
}

await createServer({
  selfCompaction: new SelfCompaction({ sessionPid, wake, floor, ...adapters }),
  report: taskReporter(STATE_DIRECTORY, adapters.sessions, sessionPid, boardSocket),
  pool: dispatcher === undefined ? undefined : poolFor(dispatcher),
}).connect(new StdioServerTransport());
