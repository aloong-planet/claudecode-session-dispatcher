import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { poolKey } from "../../plugin/hooks/pool-rule.ts";
import type { Launch, NextStart, Processes, StartedSession, TabRef, Terminal } from "../ports.ts";
import type { StartOrders } from "../start-orders.ts";
import type { Run } from "./exec.ts";

const OPEN = `on run argv
  with timeout of 30 seconds
    tell application "Terminal"
      set previousId to missing value
      try
        set previousId to id of front window
      end try
      set newTab to do script (item 1 of argv)
      set newId to id of (first window whose tabs contains newTab)
      if previousId is not missing value then
        try
          set index of window id previousId to 1
        end try
      end if
      return (newId as text) & " " & (tty of newTab)
    end tell
  end timeout
end run`;

const FIND_TAB = `on run argv
  with timeout of 30 seconds
    tell application "Terminal"
      set windowIds to id of every window
      repeat with windowId in windowIds
        try
          set w to window id (windowId as integer)
          set tabTotal to count of tabs of w
          repeat with i from 1 to tabTotal
            -- A tab whose processes have all ended still answers the device it had, which may since host another tab.
            if (tty of tab i of w) is (item 1 of argv) then
              if (count of processes of tab i of w) > 0 then return ((windowId as integer) as text) & " " & i & " " & tabTotal
            end if
          end repeat
        end try
      end repeat
      return ""
    end tell
  end timeout
end run`;

const typing = (text: string) => `on run argv
  with timeout of 30 seconds
    tell application "Terminal"
      do script ${text} in tab ((item 2 of argv) as integer) of window id ((item 1 of argv) as integer)
    end tell
  end timeout
end run`;

const TYPE_COMMAND = typing("((ASCII character 3) & (item 3 of argv))");
const TYPE_TEXT = typing("(item 3 of argv)");

const CONTENTS = `on run argv
  with timeout of 30 seconds
    tell application "Terminal"
      return contents of tab ((item 2 of argv) as integer) of window id ((item 1 of argv) as integer)
    end tell
  end timeout
end run`;

const CLOSE = `on run argv
  with timeout of 30 seconds
    tell application "Terminal"
      set target to ((item 1 of argv) as integer)
      if not (exists window id target) then return "closed"
      close window id target
      repeat 40 times
        if not (exists window id target) then return "closed"
        if (count of tabs of window id target) is 0 then return "closed"
        if not (visible of window id target) then return "closed"
        delay 0.25
      end repeat
      return "open"
    end tell
  end timeout
end run`;

const LAST_LINES = 15;

/** What a worker's window runs (docs/specs/task-conversation.md, "A worker's window in Terminal"). */
const WINDOW_PROGRAM = "worker-window.sh";
const WINDOW_PROGRAM_PATH = join(import.meta.dirname, "..", WINDOW_PROGRAM);

/** What Terminal types into a new tab is cut at this many bytes, its Return included, when it arrives before the tab's shell reads it. */
const TYPED_BYTES = 1024;

/** How long the program of a window may take to begin the next session once the last one has ended. */
const BEGINS_WITHIN_MS = 5000;
const POLL_MS = 100;
/** The program ends at once when it starts nothing from an order it has taken, as from one too old; this long after, it has. */
const REFUSES_WITHIN_MS = 200;

/** The macOS Terminal application, driven through its scripting interface with `osascript`. */
export class TerminalApp implements Terminal {
  private readonly run: Run;
  private readonly processes: Pick<Processes, "parentOf" | "isAlive" | "all">;
  private readonly orders: StartOrders;

  constructor(run: Run, processes: Pick<Processes, "parentOf" | "isAlive" | "all">, orders: StartOrders) {
    this.run = run;
    this.processes = processes;
    this.orders = orders;
  }

  async open(launch: Launch): Promise<{ windowId: number; tty: string } | undefined> {
    const [program = "", ...args] = launch.argv;
    const order = this.orders.first(args);
    try {
      const command = windowCommand(launch, order, program);
      if (Buffer.byteLength(command) >= TYPED_BYTES) throw new Error(`The path ${launch.directory} is too long: Terminal would cut the command that opens a worker's window there.`);
      const reply = (await this.script(OPEN, command)).trim();
      const [windowId, tty] = reply.split(" ");
      if (!windowId || !/^\d+$/.test(windowId) || !tty) throw new Error(`Terminal gave an unexpected reply when opening a window: ${reply}`);
      return { windowId: Number(windowId), tty };
    } catch (error) {
      // A window that comes up after all then finds no order and starts no session. Without an order to take back, its program
      // has started the session already.
      if (this.orders.withdraw(order)) throw error;
      return undefined;
    }
  }

  /** The session in a window is the one process that the window's program has started and waits for. */
  async startedFor(slot: Pick<Launch, "directory" | "slot">): Promise<StartedSession[]> {
    const running = await this.processes.all();
    const windows = new Set(running.filter(({ command }) => this.isWindowProgram(command) && command.endsWith(` ${windowKey(slot)}`)).map(({ pid }) => pid));
    return running.filter(({ parent }) => windows.has(parent)).map(({ pid, seconds }) => ({ pid, seconds }));
  }

  /** Whether `command` is the command line of a window's program: by its file name, as an update of the plugin moves it and one that already runs stays as it is. */
  private isWindowProgram(command: string): boolean {
    return command.includes(`/${WINDOW_PROGRAM} ${this.orders.folder}/`);
  }

  async prepare(session: { pid: number; tty: string }, launch: Launch): Promise<NextStart | undefined> {
    const program = await this.processes.parentOf(session.pid);
    if (program === undefined || !this.isWindowProgram(program.command)) return undefined;
    const order = this.orders.next(program.pid, launch.argv.slice(1));
    return {
      start: () => this.begun(program.pid, order),
      cancel: () => Promise.resolve(this.orders.withdraw(order)),
    };
  }

  /** Waits until the window's program `pid`, which starts the next session by itself, has begun the one of `order`. */
  private async begun(pid: number, order: string): Promise<void> {
    const deadline = Date.now() + BEGINS_WITHIN_MS;
    const ended = "the program of its window has ended";
    while (this.orders.waits(order)) {
      const failure = !this.processes.isAlive(pid) ? ended : Date.now() >= deadline ? `the program of its window had not begun it ${BEGINS_WITHIN_MS / 1000} seconds later` : undefined;
      if (failure !== undefined && this.orders.withdraw(order)) throw new Error(failure);
      await sleep(POLL_MS);
    }
    await sleep(REFUSES_WITHIN_MS);
    if (!this.processes.isAlive(pid)) throw new Error(ended);
  }

  async findTab(tty: string): Promise<TabRef | undefined> {
    const reply = (await this.script(FIND_TAB, tty)).trim();
    if (reply === "") return undefined;
    const [windowId, tab, tabCount] = reply.split(" ").map(Number);
    if (!windowId || !tab || !tabCount) throw new Error(`Terminal gave an unexpected reply when looking for ${tty}: ${reply}`);
    return { windowId, tab, tabCount };
  }

  async typeCommand(tab: TabRef, command: string): Promise<void> {
    await this.script(TYPE_COMMAND, String(tab.windowId), String(tab.tab), command);
  }

  async typeText(tab: TabRef, text: string): Promise<void> {
    await this.script(TYPE_TEXT, String(tab.windowId), String(tab.tab), text);
  }

  async lastLines({ windowId, tab }: Pick<TabRef, "windowId" | "tab">): Promise<string> {
    return lastNonEmptyLines(await this.script(CONTENTS, String(windowId), String(tab)));
  }

  async close(windowId: number): Promise<void> {
    const reply = (await this.script(CLOSE, String(windowId))).trim();
    if (reply !== "closed") throw new Error(`Terminal did not close window ${windowId} within 10 seconds.`);
  }

  private script(source: string, ...args: string[]): Promise<string> {
    return this.run("osascript", ["-e", source, ...args]);
  }
}

/** The last non-empty lines of what a window shows, as `lastLines` returns them. */
export function lastNonEmptyLines(contents: string): string {
  return contents
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-LAST_LINES)
    .join("\n");
}

/**
 * The shell command a new window runs: change to the directory, then replace the shell with the window's program, which
 * starts `program` with the arguments that the start order `order` holds. The program's command line ends with the
 * window's key, by which the windows of a slot are found again.
 */
export function windowCommand(launch: Pick<Launch, "directory" | "slot">, order: string, program: string): string {
  return `cd ${shellQuote(launch.directory)} && exec /bin/sh ${[WINDOW_PROGRAM_PATH, order, program, windowKey(launch)].map(shellQuote).join(" ")}`;
}

/** What names the windows opened for a slot of the pool of `directory`: one word, whatever the directory is. */
function windowKey({ directory, slot }: Pick<Launch, "directory" | "slot">): string {
  return `${poolKey(directory)}:${slot}`;
}

function shellQuote(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}
