import { setTimeout as sleep } from "node:timers/promises";
import { BOARD_SOCKET_VARIABLE } from "../board-messages.ts";
import type { AppServer, TmuxClientRow, TmuxSessionRow } from "../keeper.ts";
import type { Launch, NextStart, StartedSession, TabRef, Terminal } from "../ports.ts";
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
 * How long a tmux session in which no program runs counts as its session starting, from the time the pool gives; after
 * that it counts as none (docs/specs/session-workspace.md, "A worker's tmux session").
 */
const EMPTY_COUNTS_MS = 15_000;
/** How long the session in a tmux session that does not name its pane, as one that an earlier version opened, counts as started: as long as `open` waits for one. */
const UNNAMED_COUNTS_MS = 60_000;
/** How long tmux may take to find that the program of a pane has ended. */
const FOUND_DEAD_WITHIN_MS = 5000;
const POLL_MS = 100;

/**
 * The desktop app's tmux server, in which each worker session of a dispatcher session the app started runs in a
 * detached tmux session of its own (claude-session-pool::REQ-010/AC-01). That tmux session stands for a Terminal window
 * with one tab; the window's ID is the number in the tmux session's ID (`$<n>`). It carries the user options
 * `@sw-worker-of`, the session name of the dispatcher session, `@sw-worker-folder`, the pool directory, and `@sw-slot`,
 * the slot's name, by which the app shows it under its dispatcher, `@sw-pane`, the pane the session runs in, and
 * `@sw-started` once the pool has replaced the session in it (docs/specs/session-workspace.md, "A worker's tmux session").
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
    const empty = (await this.sessionsOf(launch)).filter(({ dead }) => dead);
    // The options are set in the same tmux call that creates the session.
    const reply = (
      await this.tmux(
        "new-session",
        "-d",
        "-P",
        "-F",
        "#{session_id} #{pane_tty}",
        ...this.program(launch),
        ...[";", "set-option", "@sw-worker-of", literal(this.dispatcher)],
        ...[";", "set-option", "@sw-worker-folder", literal(launch.directory)],
        ...[";", "set-option", "@sw-slot", literal(launch.slot)],
        ...[";", "set-option", "-F", "@sw-pane", "#{pane_id}"],
      )
    ).trim();
    const match = /^\$(\d+) (\/dev\/\S+)$/.exec(reply);
    if (!match) throw new Error(`tmux gave an unexpected reply when opening a session: ${reply}`);
    // What a server that ended while it replaced the slot's session has left. Closed once the new one is there, as the tmux
    // server ends with its last session; one that is not closed now counts as none all the same.
    for (const { id } of empty) await this.tmux("if-shell", "-F", "-t", id, "#{pane_dead}", `kill-session -t '${id}'`).catch(() => undefined);
    return { windowId: Number(match[1]), tty: match[2]! };
  }

  async startedFor(slot: Pick<Launch, "directory" | "slot">): Promise<StartedSession[]> {
    const now = Date.now();
    return (await this.sessionsOf(slot)).flatMap(({ started, dead, pid, named }) => {
      const age = now - started;
      const seconds = Math.max(0, Math.round(age / 1000));
      // A program that runs there without a pane being named need not be the worker's session, which can have ended since.
      if (dead) return age < EMPTY_COUNTS_MS ? [{ seconds }] : [];
      return named || age < UNNAMED_COUNTS_MS ? [{ pid, seconds }] : [];
    });
  }

  /**
   * The tmux sessions of the slot, by the pane that the worker's session runs in, or the active one where none is named:
   * when that session was started, in milliseconds since the epoch, and its process, or that no program runs there. One
   * whose pane has closed, kept by another program beside it, is none.
   */
  private async sessionsOf({ directory, slot }: Pick<Launch, "directory" | "slot">): Promise<{ id: string; started: number; dead: boolean; pid: number; named: boolean }[]> {
    const fields = ["#{session_id}", "#{?@sw-pane,#{==:#{@sw-pane},#{pane_id}},#{&&:#{window_active},#{pane_active}}}", "#{?@sw-pane,1,0}", "#{pane_dead}", "#{pane_pid}", "#{session_created}", "#{@sw-started}", "#{@sw-worker-of}", "#{@sw-worker-folder}", "#{@sw-slot}"];
    const rows = await rowsOf(() => this.tmux("list-panes", "-a", "-F", fields.join(FIELD_SEPARATOR)));
    return rows.flatMap(([id = "", its, named, dead, pid, created, started, workerOf, folder, ofSlot]) =>
      its === "1" && workerOf === this.dispatcher && folder === directory && ofSlot === slot
        ? [{ id, started: secondsOf(started) ?? secondsOf(created) ?? 0, dead: dead === "1", pid: Number(pid), named: named === "1" }]
        : [],
    );
  }

  async prepare(session: { pid: number; tty: string }, launch: Launch): Promise<NextStart | undefined> {
    const place = await this.paneOf(session.tty);
    if (place === undefined) return undefined;
    // The pane the session runs in, which need not be the active one: a session can open panes beside its own.
    const { session: target, pane } = place;
    const ofPane = ["-p", "-t", pane];
    // When the pool set out to replace the session, by which the app and the keeper take it as starting.
    const setStarted = (seconds: string) => ["set-option", "-t", target, "@sw-started", seconds];
    // An earlier version did not name the pane.
    const namePane = ["set-option", "-t", target, "@sw-pane", pane];
    const now = () => String(Math.floor(Date.now() / 1000));
    const before = (await this.tmux("display-message", ...ofPane, "#{@sw-started}")).trim();
    // The pane stays when its program ends, and tmux writes nothing of its own on it.
    await this.tmux("set-option", ...ofPane, "remain-on-exit", "on", ";", "set-option", "-q", ...ofPane, "remain-on-exit-format", "", ";", ...namePane, ";", ...setStarted(now()));
    const closesAgain = ["set-option", "-u", ...ofPane, "remain-on-exit", ";", "set-option", "-q", "-u", ...ofPane, "remain-on-exit-format"];
    const startedAsBefore = /^\d+$/.test(before) ? setStarted(before) : ["set-option", "-u", "-t", target, "@sw-started"];
    const asBefore = asOneArgument([...closesAgain, ";", ...startedAsBefore]);
    return {
      start: async () => {
        try {
          await this.foundDead(pane);
          await this.tmux(...setStarted(now()), ";", "respawn-pane", "-t", pane, ...this.program(launch), ";", ...closesAgain);
        } catch (error) {
          // What stays as it was made ready would count as a session of the slot that is coming up, as would its tmux session, which another pane can keep.
          await this.tmux("if-shell", "-F", "-t", pane, "#{pane_dead}", asOneArgument(["kill-pane", "-t", pane, ";", ...startedAsBefore]), asBefore).catch(() => undefined);
          throw error;
        }
      },
      cancel: async () => {
        try {
          return (await this.tmux("if-shell", "-F", "-t", pane, "#{pane_dead}", "display-message -p ended", `${asBefore} ; display-message -p running`)).trim() !== "ended";
        } catch (error) {
          // In a pane that is gone nothing starts any more.
          if (gone(messageOf(error))) return true;
          throw error;
        }
      },
    };
  }

  /** Waits until tmux has found that the program of `pane` has ended, which it learns a moment after the end; until then it starts no other in the pane. */
  private async foundDead(pane: string): Promise<void> {
    const deadline = Date.now() + FOUND_DEAD_WITHIN_MS;
    for (;;) {
      // tmux does not fail on a pane that is gone, of which it prints nothing.
      const [id, dead] = (await this.tmux("display-message", "-p", "-t", pane, "#{pane_id} #{pane_dead}")).trim().split(" ");
      if (id !== pane) throw new Error("its tmux pane has closed");
      if (dead === "1") return;
      if (Date.now() >= deadline) throw new Error(`a program still ran in its tmux pane ${FOUND_DEAD_WITHIN_MS / 1000} seconds later`);
      await sleep(POLL_MS);
    }
  }

  /** What `new-session` and `respawn-pane` are told of the program they start: its directory, its variables and its command. */
  private program(launch: Launch): string[] {
    // The shell takes the directory as $0 and the program as its arguments, so that neither is parsed by it.
    const command = [this.server.shell, "-l", "-i", "-c", 'cd -- "$0" && exec "$@"', launch.directory, ...launch.argv];
    return [
      "-c",
      literal(startDirectory(launch.directory)),
      ...(this.server.boardSocket === undefined ? [] : ["-e", literal(`${BOARD_SOCKET_VARIABLE}=${this.server.boardSocket}`)]),
      "--",
      ...command.map(literal),
    ];
  }

  async findTab(tty: string): Promise<TabRef | undefined> {
    const place = await this.paneOf(tty);
    return place && { windowId: Number(place.session.slice(1)), tab: 1, tabCount: 1 };
  }

  /** The pane whose terminal device is `tty` and in which a program runs, with its tmux session, each by its ID. */
  private async paneOf(tty: string): Promise<{ session: string; pane: string } | undefined> {
    let panes: string;
    try {
      panes = await this.tmux("list-panes", "-a", "-F", "#{session_id} #{pane_id} #{pane_tty} #{pane_dead}");
    } catch (error) {
      if (noServer(messageOf(error))) return undefined;
      throw error;
    }
    for (const line of panes.split("\n")) {
      const [session, pane, device, dead] = line.split(" ");
      // A pane whose program has ended still answers the device it had, which may since host another one.
      if (device === tty && dead !== "1" && /^\$\d+$/.test(session ?? "") && /^%\d+$/.test(pane ?? "")) return { session: session!, pane: pane! };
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

  async lastLines({ windowId }: Pick<TabRef, "windowId" | "tab">): Promise<string> {
    return lastNonEmptyLines(await this.tmux("capture-pane", "-p", "-t", `$${windowId}`));
  }

  async close(windowId: number): Promise<void> {
    try {
      await this.tmux("kill-session", "-t", `$${windowId}`);
    } catch (error) {
      // A tmux session closes when its program ends, so one that is gone is closed already.
      if (!gone(messageOf(error))) throw error;
    }
  }

  private tmux(...args: string[]): Promise<string> {
    // `-u`: the server may run with no UTF-8 locale, and would print other characters as `_`.
    return this.run(this.server.tmux, ["-u", "-L", this.server.socket, "-f", "/dev/null", ...args]);
  }
}

/** Commands of tmux, separated by `;`, as the one argument in which `if-shell` takes them. */
function asOneArgument(words: string[]): string {
  return words.map((word) => (word === ";" ? word : `'${word}'`)).join(" ");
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

/** Whether tmux failed because the tmux session or pane it was to act on is gone, alone or with its server. */
function gone(message: string): boolean {
  return noServer(message) || /(can't find|no such) (session|pane)/.test(message);
}

/** Separates the fields tmux prints for one session or client: a character no folder or name of the app holds. */
const FIELD_SEPARATOR = "\u001f";

/** The rows that a tmux command prints with its fields separated by `FIELD_SEPARATOR`, each split into its fields; none when no server runs. */
async function rowsOf(print: () => Promise<string>): Promise<string[][]> {
  let output: string;
  try {
    output = await print();
  } catch (error) {
    if (noServer(messageOf(error))) return [];
    throw error;
  }
  return output.split("\n").filter((line) => line !== "").map((line) => line.split(FIELD_SEPARATOR));
}

/** A time tmux prints in whole seconds since the epoch, in milliseconds; undefined where it prints none. */
function secondsOf(field: string | undefined): number | undefined {
  return /^\d+$/.test(field ?? "") ? Number(field) * 1000 : undefined;
}

/** The fields of a tmux session, and of its pane, that the keeper reads, in the order of `TmuxSessionRow`'s options. */
const SESSION_FIELDS = [
  "#{session_id}",
  "#{session_created}",
  "#{@sw-started}",
  "#{pane_dead}",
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
    // A session can open panes beside its own, and one of those can be the active one, which `list-sessions` would give.
    // tmux counts panes up, so the one that a tmux session was created with has the lowest number of its panes.
    const numberOf = ([pane = ""]: string[]) => Number(pane.slice(1));
    const panes = (await this.rows("list-panes", ["#{pane_id}", ...SESSION_FIELDS], "-a")).toSorted((one, other) => numberOf(one) - numberOf(other));
    const own = new Map<string, string[]>();
    for (const [, id = "", ...fields] of panes) if (!own.has(id)) own.set(id, [id, ...fields]);
    return [...own.values()].flatMap((fields): TmuxSessionRow[] => {
      const [id, created, started, dead, pid, project, dispatcher, standalone, folder, workerOf, workerFolder, slot] = fields;
      const startedAt = secondsOf(started) ?? secondsOf(created);
      if (id === undefined || slot === undefined || startedAt === undefined) return [];
      if (dead === "1" && Date.now() - startedAt >= EMPTY_COUNTS_MS) return [];
      return [
        {
          id,
          started: startedAt,
          panePid: dead !== "1" && /^\d+$/.test(pid ?? "") ? Number(pid) : undefined,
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

  async kill(id: string, started: number): Promise<void> {
    const startedAt = "#{?@sw-started,#{@sw-started},#{session_created}}";
    // On a tmux session that is gone, and where no server runs, there is nothing to end.
    await rowsOf(() => this.tmux("if-shell", "-F", "-t", id, `#{==:${startedAt},${started / 1000}}`, `kill-session -t '${id}'`));
  }

  /** The rows tmux prints for `command` with `fields`; none when no server runs. */
  private rows(command: string, fields: string[], ...options: string[]): Promise<string[][]> {
    return rowsOf(() => this.tmux(command, ...options, "-F", fields.join(FIELD_SEPARATOR)));
  }

  private tmux(...args: string[]): Promise<string> {
    return this.run(this.server.tmux, ["-u", "-L", this.server.socket, "-f", "/dev/null", ...args]);
  }
}
