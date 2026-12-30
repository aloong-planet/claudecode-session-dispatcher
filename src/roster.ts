import { readFileSync } from "node:fs";
import { join } from "node:path";
import { groupKey, isRosterSlot, poolKey, type RosterSlot } from "../plugin/hooks/pool-rule.ts";
import { writeJsonFile } from "./json-file.ts";
import { Refusal } from "./validate.ts";

export type Slot = RosterSlot;

const VERSION = 1;

/**
 * The persisted list of one pool's slots: one JSON file per pool directory, and for a dispatcher session the desktop app
 * started, `dispatcher`, one per directory and session name (docs/specs/session-workspace.md, "A dispatcher's roster").
 */
export class RosterStore {
  readonly path: string;
  private readonly directory: string;
  private readonly dispatcher: string | undefined;

  constructor(root: string, directory: string, dispatcher?: string) {
    this.directory = directory;
    this.dispatcher = dispatcher;
    this.path =
      dispatcher === undefined ? join(root, "pools", `${poolKey(directory)}.json`) : join(root, "groups", `${groupKey(directory, dispatcher)}.json`);
  }

  read(): Slot[] {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw this.unusable(`it cannot be read (${(error as Error).message})`);
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw this.unusable("it is not valid JSON");
    }
    if (typeof data !== "object" || data === null) throw this.unusable("it is not a JSON object");
    const { version, directory, dispatcher, slots } = data as Record<string, unknown>;
    if (version !== VERSION) throw this.unusable(`its version is ${JSON.stringify(version)}, and this server reads version ${VERSION}`);
    if (directory !== this.directory) throw this.unusable(`it belongs to the directory ${JSON.stringify(directory)}`);
    if (this.dispatcher !== undefined && dispatcher !== this.dispatcher) throw this.unusable(`it belongs to the dispatcher session ${JSON.stringify(dispatcher)}`);
    if (!Array.isArray(slots) || !slots.every(isRosterSlot)) throw this.unusable("its slots are not in the expected form");
    return slots.map(({ name, origin, pid, model, effort, permissionMode, permissionModeOmitted, endedSessionId, task, dispatch }) => {
      const slot: Slot = { name, origin };
      if (pid !== undefined) slot.pid = pid;
      if (model !== undefined) slot.model = model;
      if (effort !== undefined) slot.effort = effort;
      if (permissionMode !== undefined) slot.permissionMode = permissionMode;
      if (permissionModeOmitted) slot.permissionModeOmitted = true;
      if (endedSessionId !== undefined) slot.endedSessionId = endedSessionId;
      if (task !== undefined) slot.task = task;
      if (dispatch !== undefined) slot.dispatch = { id: dispatch.id, task: dispatch.task, sessionId: dispatch.sessionId };
      return slot;
    });
  }

  write(slots: Slot[]): void {
    const owner = this.dispatcher === undefined ? {} : { dispatcher: this.dispatcher };
    writeJsonFile(this.path, { version: VERSION, directory: this.directory, ...owner, slots });
  }

  private unusable(reason: string): Refusal {
    return new Refusal(`The roster file ${this.path} cannot be used: ${reason}. It was left unchanged.`);
  }
}
