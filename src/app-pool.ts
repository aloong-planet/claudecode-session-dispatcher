// What the pool of a dispatcher session the desktop app started is built from (claude-session-pool::REQ-010): the plugin's
// server of that session builds it, and so does the command with which the app judges and restores the session's slots
// (`group-command.ts`), so that both act alike.
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { ClaudeCli } from "./adapters/claude-cli.ts";
import { run, runWith } from "./adapters/exec.ts";
import { SystemProcesses } from "./adapters/processes.ts";
import { TerminalApp } from "./adapters/terminal-app.ts";
import { TmuxTerminal } from "./adapters/tmux.ts";
import { FileTranscripts } from "./adapters/transcripts.ts";
import { BOARD_SOCKET_VARIABLE } from "./board-messages.ts";
import { inlineOptionSettings } from "./plugin-options.ts";
import type { PoolDeps } from "./pool.ts";
import { StartOrders } from "./start-orders.ts";
import { STATE_DIRECTORY } from "./state-directory.ts";

/** The plugin this server is part of: the directory beside the server's own `src`. */
export const pluginDirectory = join(dirname(import.meta.dirname), "plugin");

/** How a pool reaches this Mac: Claude Code's session listing, Terminal, processes, transcripts and the clock. */
export function macAdapters() {
  const processes = new SystemProcesses(run);
  return {
    sessions: new ClaudeCli(run),
    terminal: new TerminalApp(run, processes, new StartOrders(STATE_DIRECTORY, () => Date.now())),
    processes,
    transcripts: new FileTranscripts(join(homedir(), ".claude", "projects")),
    clock: {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    },
  };
}

/**
 * What the pool of the dispatcher session the desktop app started under the session name `sessionName` takes in place of
 * Terminal: the app's tmux server, given by its program `tmux` and its socket `socket` (claude-session-pool::REQ-010/AC-01).
 */
export function appParts(server: { tmux: string; socket: string }, sessionName: string): Pick<PoolDeps, "terminal" | "app"> {
  return {
    terminal: new TmuxTerminal(
      runWith({ env: tmuxClientEnvironment(), cwd: "/" }),
      // The workers get the app's board socket that this process was given (task-board, "Board messages").
      { tmux: server.tmux, socket: server.socket, shell: userInfo().shell ?? "/bin/zsh", boardSocket: process.env[BOARD_SOCKET_VARIABLE] || undefined },
      sessionName,
    ),
    app: { sessionName, workerArguments },
  };
}

/** The arguments that end the command of a worker session of a dispatcher the desktop app started (claude-session-pool::REQ-010/AC-03). */
function workerArguments(): string[] {
  let userSettings: string | undefined;
  try {
    userSettings = readFileSync(join(homedir(), ".claude", "settings.json"), "utf8");
  } catch {
    userSettings = undefined;
  }
  const settings = inlineOptionSettings(userSettings);
  return ["--plugin-dir", pluginDirectory, ...(settings === undefined ? [] : ["--settings", settings])];
}

/**
 * The environment of a tmux client: none of the session's tmux or Claude Code variables, which a server that the client
 * starts would hand every session it opens.
 */
export function tmuxClientEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TMUX|CLAUDECODE|CLAUDE_CODE_|CLAUDE_SESSION_POOL_)/.test(name)));
}
