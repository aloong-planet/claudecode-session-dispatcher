import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What Claude Code notes of each session's process while that runs, in a file `<pid>.json`. It does not document these
 * files, so one that is not there or cannot be used says nothing.
 */
export class SessionRegistry {
  private readonly root: string;

  /** `root`: the folder that holds them, `~/.claude/sessions`. */
  constructor(root: string) {
    this.root = root;
  }

  /**
   * The background session to which Claude Code moved the session of the process `pid`, which goes on to show it: the ID
   * under which Claude Code lists that one. Undefined while the session runs in the process itself
   * (docs/specs/session-workspace.md, "A session moved to the background").
   */
  movedTo(pid: number): string | undefined {
    try {
      const noted = JSON.parse(readFileSync(join(this.root, `${pid}.json`), "utf8")) as { parkedJobId?: unknown } | null;
      return typeof noted?.parkedJobId === "string" ? noted.parkedJobId : undefined;
    } catch {
      return undefined;
    }
  }
}
