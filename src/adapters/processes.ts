import type { Processes } from "../ports.ts";
import type { Run } from "./exec.ts";

export class SystemProcesses implements Processes {
  private readonly run: Run;

  constructor(run: Run) {
    this.run = run;
  }

  async ttyOf(pid: number): Promise<string | undefined> {
    let name: string;
    try {
      name = (await this.run("ps", ["-o", "tty=", "-p", String(pid)])).trim();
    } catch {
      return undefined;
    }
    return name === "" || name.startsWith("?") ? undefined : `/dev/${name}`;
  }

  async groupOf(pid: number): Promise<number | undefined> {
    let group: string;
    try {
      group = (await this.run("ps", ["-o", "pgid=", "-p", String(pid)])).trim();
    } catch {
      return undefined;
    }
    return /^\d+$/.test(group) ? Number(group) : undefined;
  }

  async onTty(tty: string): Promise<{ pid: number; group: number; command: string }[]> {
    // `ps -t` fails once the device is released, so every process is listed and the device's are picked out.
    const name = tty.replace(/^\/dev\//, "");
    const listing = await this.run("ps", ["-A", "-o", "tty=,pid=,pgid=,comm="]);
    const found: { pid: number; group: number; command: string }[] = [];
    for (const line of listing.split("\n")) {
      const match = /^(\S+)\s+(\d+)\s+(\d+)\s(.*)$/.exec(line);
      if (match?.[1] === name) found.push({ pid: Number(match[2]), group: Number(match[3]), command: match[4]!.trim() });
    }
    return found;
  }

  async parentOf(pid: number): Promise<{ pid: number; command: string } | undefined> {
    try {
      const parent = (await this.run("ps", ["-o", "ppid=", "-p", String(pid)])).trim();
      if (!/^\d+$/.test(parent)) return undefined;
      // `-ww`: the whole command line, however long it is.
      const command = (await this.run("ps", ["-ww", "-o", "command=", "-p", parent])).trim();
      return command === "" ? undefined : { pid: Number(parent), command };
    } catch {
      return undefined;
    }
  }

  async all(): Promise<{ pid: number; parent: number; seconds: number; command: string }[]> {
    // `-ww`: whole command lines, however long they are.
    const listing = await this.run("ps", ["-A", "-ww", "-o", "pid=,ppid=,etime=,command="]);
    return listing.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line);
      if (match === null) return [];
      const [pid, parent, days, hours, minutes, seconds] = match.slice(1, 7).map((field) => Number(field ?? 0)) as [number, number, number, number, number, number];
      return [{ pid, parent, seconds: ((days * 24 + hours) * 60 + minutes) * 60 + seconds, command: match[7]! }];
    });
  }

  terminate(pid: number): void {
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }

  isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }
}
