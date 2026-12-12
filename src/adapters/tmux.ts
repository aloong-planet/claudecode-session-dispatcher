import { BOARD_SOCKET_VARIABLE } from "../board-messages.ts";
import type { AppServer, TmuxClientRow, TmuxSessionRow } from "../keeper.ts";
import type { Launch, TabRef, Terminal } from "../ports.ts";
import { messageOf } from "../report.ts";
import type { Run } from "./exec.ts";
import { lastNonEmptyLines } from "./terminal-app.ts";

/** Where the app's tmux server is, and the shell that a worker session starts through. */
export type TmuxServer = {
  /** The tmux program. */
  tmux: string;
  /** The name of the server's socket (`tmux -L`). */
  socket: string;
  /** The owner's login shell, run as a login and interactive shell (docs/specs/session-workspace.md, "Session environment"). */
  shell: string;
  /** The path of the desktop app's board socket, which every session it opens is given (task-board, "Board messages"). */
  boardSocket?: string;
};

/**
 * The desktop app's tmux server, in which each worker session of a dispatcher session the app started runs in a
 * detached tmux session of its own (claude-session-pool::REQ-010/AC-01). That tmux session stands for a Terminal window
 * with one tab; the window's ID is the number in the tmux session's ID (`$<n>`). It carries the user options
 * `@sw-worker-of`, the session name of the dispatcher session, `@sw-worker-folder`, the pool directory, and `@sw-slot`,
 * the slot's name, by which the app shows it under its dispatcher (docs/specs/session-workspace.md, "A worker's tmux session").
 */
export class TmuxTerminal implements Terminal {
  private readonly run: Run;
  private readonly server: TmuxServer;
  private readonly dispatcher: string;

  /** `dispatcher` is the session name of the dispatcher session whose workers it opens. */
  constructor(run: Run, server: TmuxServer, dispatcher: string) {
    this.run = run;
    this.server = server;
    this.dispatcher = dispatcher;
  }

  async open(launch: Launch): Promise<{ windowId: number; tty: string }> {
    // The shell takes the directory as $0 and the program as its arguments, so that neither is parsed by it.
    const command = [this.server.shell, "-l", "-i", "-c", 'cd -- "$0" && exec "$@"', launch.directory, ...launch.argv];
    // The options are set in the same tmux call that creates the session.
    const reply = (
      await this.tmux(
        "new-session",
        "-d",
        "-P",
        "-F",
        "#{session_id} #{pane_tty}",
        "-c",
        literal(startDirectory(launch.directory)),
        ...(this.server.boardSocket === undefined ? [] : ["-e", literal(`${BOARD_SOCKET_VARIABLE}=${this.server.boardSocket}`)]),
        "--",
        ...command.map(literal),
        ...[";", "set-option", "@sw-worker-of", literal(this.dispatcher)],
        ...[";", "set-option", "@sw-worker-folder", literal(launch.directory)],
        ...[";", "set-option", "@sw-slot", literal(launch.slot)],
      )
    ).trim();
    const match = /^\$(\d+) (\/dev\/\S+)$/.exec(reply);
    if (!match) throw new Error(`tmux gave an unexpected reply when opening a session: ${reply}`);
    return { windowId: Number(match[1]), tty: match[2]! };
  }

  async findTab(tty: string): Promise<TabRef | undefined> {
    let panes: string;
    try {
      panes = await this.tmux("list-panes", "-a", "-F", "#{session_id} #{pane_tty}");
    } catch (error) {
      if (noServer(messageOf(error))) return undefined;
      throw error;
    }
    for (const line of panes.split("\n")) {
      const [id, device] = line.split(" ");
      if (device === tty && id !== undefined && /^\$\d+$/.test(id)) return { windowId: Number(id.slice(1)), tab: 1, tabCount: 1 };
    }
    return undefined;
  }

  async typeCommand(tab: TabRef, command: string): Promise<void> {
    const target = `$${tab.windowId}`;
    await this.tmux("send-keys", "-t", target, "C-c", ";", ...typing(target, command));
  }

  async typeText(tab: TabRef, text: string): Promise<void> {
    await this.tmux(...typing(`$${tab.windowId}`, text));
  }

  async lastLines(windowId: number): Promise<string> {
    return lastNonEmptyLines(await this.tmux("capture-pane", "-p", "-t", `$${windowId}`));
  }

  async close(windowId: number): Promise<void> {
    try {
      await this.tmux("kill-session", "-t", `$${windowId}`);
    } catch (error) {
      // A tmux session closes when its program ends, so one that is gone is closed already.
      const message = messageOf(error);
      if (!noServer(message) && !message.includes("can't find session")) throw error;
    }
  }

  private tmux(...args: string[]): Promise<string> {
    // `-u`: the server may run with no UTF-8 locale, and would print other characters as `_`.
    return this.run(this.server.tmux, ["-u", "-L", this.server.socket, "-f", "/dev/null", ...args]);
  }
}

/** The tmux commands that type `text` as it is into `target`, followed by Return. */
function typing(target: string, text: string): string[] {
  return ["send-keys", "-t", target, "-l", "--", literal(text), ";", "send-keys", "-t", target, "Enter"];
}

/** `value` as one argument that tmux takes literally: an argument ending in `;` would otherwise end the command. */
function literal(value: string): string {
  return value.endsWith(";") ? `${value.slice(0, -1)}\\;` : value;
}

/** The start directory of a new session, which tmux expands as a format, where `##` stands for `#`. */
function startDirectory(directory: string): string {
  return directory.replaceAll("#", "##");
}

/** Whether tmux failed because no server runs on the socket; such a server has no sessions. */
function noServer(message: string): boolean {
  return message.includes("no server running") || message.includes("error connecting to");
}

/** Separates the fields tmux prints for one session or client: a character no folder or name of the app holds. */
const FIELD_SEPARATOR = "\u001f";

/** The fields of a tmux session that the keeper reads, in the order of `TmuxSessionRow`'s options. */
const SESSION_FIELDS = [
  "#{session_id}",
  "#{session_created}",
  "#{pane_pid}",
  "#{@sw-project}",
  "#{@sw-dispatcher}",
  "#{@sw-session}",
  "#{@sw-folder}",
  "#{@sw-worker-of}",
  "#{@sw-worker-folder}",
  "#{@sw-slot}",
];

/**
 * The app's tmux server as the keeper reads and ends its sessions: the dispatcher and standalone sessions the app started
 * (`@sw-project`, `@sw-dispatcher` or `@sw-session`, `@sw-folder`), the worker sessions a dispatcher's pool opened (see
 * `TmuxTerminal`), and the clients through which the owner types (docs/specs/session-workspace-idle-stop.md, "Keystrokes").
 */
export class TmuxAppServer implements AppServer {
  private readonly run: Run;
  private readonly server: Pick<TmuxServer, "tmux" | "socket">;

  constructor(run: Run, server: Pick<TmuxServer, "tmux" | "socket">) {
    this.run = run;
    this.server = server;
  }

  async sessions(): Promise<TmuxSessionRow[]> {
    return (await this.rows("list-sessions", SESSION_FIELDS)).flatMap((fields): TmuxSessionRow[] => {
      const [id, created, pid, project, dispatcher, standalone, folder, workerOf, workerFolder, slot] = fields;
      if (id === undefined || slot === undefined || !/^\d+$/.test(created ?? "")) return [];
      return [
        {
          id,
          created: Number(created) * 1000,
          panePid: /^\d+$/.test(pid ?? "") ? Number(pid) : undefined,
          project: project!,
          dispatcher: dispatcher!,
          standalone: standalone!,
          folder: folder!,
          workerOf: workerOf!,
          workerFolder: workerFolder!,
          slot,
        },
      ];
    });
  }

  async clients(): Promise<TmuxClientRow[]> {
    return (await this.rows("list-clients", ["#{client_name}", "#{client_activity}", "#{session_id}"])).flatMap(([name, activity, sessionId]) =>
      name === undefined || sessionId === undefined || !/^\d+$/.test(activity ?? "") ? [] : [{ name, activity: Number(activity) * 1000, sessionId }],
    );
  }

  async kill(id: string): Promise<void> {
    try {
      await this.tmux("kill-session", "-t", id);
    } catch (error) {
      const message = messageOf(error);
      if (!noServer(message) && !message.includes("can't find session")) throw error;
    }
  }

  /** The rows tmux prints for `command` with `fields`, each split into its fields; none when no server runs. */
  private async rows(command: string, fields: string[]): Promise<string[][]> {
    let output: string;
    try {
      output = await this.tmux(command, "-F", fields.join(FIELD_SEPARATOR));
    } catch (error) {
      if (noServer(messageOf(error))) return [];
      throw error;
    }
    return output.split("\n").filter((line) => line !== "").map((line) => line.split(FIELD_SEPARATOR));
  }

  private tmux(...args: string[]): Promise<string> {
    return this.run(this.server.tmux, ["-u", "-L", this.server.socket, "-f", "/dev/null", ...args]);
  }
}
