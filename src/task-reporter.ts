import { realpathSync } from "node:fs";
import { resolveSlot, SESSION_ID_FORM } from "../plugin/hooks/pool-rule.ts";
import { TaskBoard, boardPath } from "./board.ts";
import type { SessionLister } from "./ports.ts";
import { RosterStore } from "./roster.ts";
import { messageOf } from "./report.ts";
import { Refusal } from "./validate.ts";

/**
 * Resolve the attached process again on each call: clear and restore can change who holds a named slot. `boardSocket` is
 * the path of the desktop app's board socket, where the attached session has one (task-board, "Board messages").
 */
export function taskReporter(root: string, sessions: SessionLister, pid: number, boardSocket?: string) {
  return async (args: { dispatch: string; outcome: string; summary: string }): Promise<string> => {
    const entries = await sessions.list();
    const attached = entries.filter((entry) => entry.kind === "interactive" && entry.pid === pid);
    const self = attached[0];
    if (attached.length !== 1 || !self?.name) throw new Refusal("The attached session cannot be identified as a worker slot.");
    const directory = realpathSync(self.cwd);
    const resolved = resolveSlot(entries, self.name, directory, (path) => { try { return realpathSync(path); } catch { return path; } });
    if (resolved.state !== "live" || resolved.session.pid !== pid) throw new Refusal("The attached session does not uniquely hold the slot.");
    const matches: { dispatcher?: string; slot: string }[] = [];
    const check = (slot: string, dispatcher?: string) => {
      try {
        if (new RosterStore(root, directory, dispatcher).read().some((entry) => entry.name === slot)) matches.push({ dispatcher, slot });
      } catch (error) { throw new Refusal(`${messageOf(error)} No report was recorded.`); }
    };
    check(self.name);
    // Dots can occur in either name. A qualified name alone is not evidence of membership.
    for (let dot = self.name.indexOf("."); dot >= 0; dot = self.name.indexOf(".", dot + 1)) check(self.name.slice(dot + 1), self.name.slice(0, dot));
    if (matches.length !== 1) throw new Refusal("The attached session is not uniquely a slot of one pool.");
    const { dispatcher, slot } = matches[0]!;
    const sessionId = self.sessionId && SESSION_ID_FORM.test(self.sessionId) ? self.sessionId : null;
    return new TaskBoard(boardPath(root, directory, dispatcher), directory, dispatcher, boardSocket).report(args, slot, sessionId);
  };
}
