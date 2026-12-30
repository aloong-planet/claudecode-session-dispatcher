// Start orders (docs/specs/task-conversation.md, "Start order"): which worker session the program of a Terminal window,
// `worker-window.sh`, starts, first and each time one has ended. The server writes them and that program takes them; each
// is a text of lines, which a shell reads without a parser.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = 1;
/** An order this old belongs to a window that closed before it took it. */
const LEFT_BEHIND_MS = 24 * 60 * 60 * 1000;
/** A first order or one under a process ID, taken or half written ones among them; no other file in the folder is touched. */
const ORDER_FILE = /^(\d+|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})(\.taken|\.\d+\.tmp)?$/;

export class StartOrders {
  readonly folder: string;
  private readonly now: () => number;

  /** `root` is the state directory; `now` gives the time in milliseconds since the epoch. */
  constructor(root: string, now: () => number) {
    this.folder = join(root, "next-starts");
    this.now = now;
  }

  /** Writes the order for the first session of a window that is about to open, whose command names the order by the path returned. */
  first(args: readonly string[]): string {
    return this.write(randomUUID(), args);
  }

  /** Writes the order that the window's program `pid` takes when its session has ended, and returns its path. */
  next(pid: number, args: readonly string[]): string {
    return this.write(String(pid), args);
  }

  /** Whether the order at `path` still waits for the window's program to take it. */
  waits(path: string): boolean {
    return existsSync(path);
  }

  /** Takes the order at `path` back; false when the window's program has taken it. */
  withdraw(path: string): boolean {
    try {
      unlinkSync(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  private write(name: string, args: readonly string[]): string {
    const broken = args.find((argument) => /[\n\0]/.test(argument));
    if (broken !== undefined) throw new Error(`The argument ${JSON.stringify(broken)} of claude holds a line break, which a start order cannot carry.`);
    // The arguments start a program, so nobody else may write or read them.
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    this.dropLeftBehind();
    const path = join(this.folder, name);
    const temporary = `${path}.${process.pid}.tmp`;
    const lines = [String(VERSION), String(Math.floor(this.now() / 1000)), ...args];
    writeFileSync(temporary, lines.map((line) => `${line}\n`).join(""), { mode: 0o600 });
    renameSync(temporary, path);
    return path;
  }

  private dropLeftBehind(): void {
    for (const name of readdirSync(this.folder)) {
      if (!ORDER_FILE.test(name)) continue;
      const path = join(this.folder, name);
      try {
        if (statSync(path).mtimeMs < this.now() - LEFT_BEHIND_MS) rmSync(path, { force: true });
      } catch {
        // Taken or deleted meanwhile.
      }
    }
  }
}
