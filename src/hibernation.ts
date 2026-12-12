// The hibernation settings file and the hibernation marks (docs/specs/session-workspace-idle-stop.md, "Implementation
// Decisions"), read and written here only: the keeper, the plugin's server and the desktop app's command take them from
// this module, so that all of them read the same forms. The plugin's mod, which can load no Node module, reads a mark's
// file with its own engine and its form with `parseHibernationMark` of pool-rule.ts, which this module reads it with too.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HIBERNATION_HOURS, type HibernationMark, hibernationMarkFile, parseHibernationMark } from "../plugin/hooks/pool-rule.ts";
import { writeJsonFile } from "./json-file.ts";
import { messageOf } from "./report.ts";

export { HIBERNATION_HOURS, type HibernationMark };

const VERSION = 1;

/** The hibernation timeout without a usable settings file (session-workspace-idle-stop::US-003/AC-02). */
export const DEFAULT_HIBERNATION_HOURS = 1;

/**
 * Why a hibernation settings file cannot be used, the first that applies (session-workspace-idle-stop::US-003/AC-03):
 * it cannot be read (`text`, the error's own text), is not JSON, not a JSON object, has a `version` other than 1, or a
 * `hibernateAfterHours` other than those allowed.
 */
export type SettingsProblem =
  | { reason: "unreadable"; text: string }
  | { reason: "not json" }
  | { reason: "not an object" }
  | { reason: "version" }
  | { reason: "hours" };

/** What the hibernation settings file says: the timeout in hours (`null`: none), and why the file cannot be used where it cannot. */
export type HibernationSettings = { hours: number | null; problem?: SettingsProblem };

/** The hibernation settings file in the state directory `root`. */
export function hibernationSettingsPath(root: string): string {
  return join(root, "session-settings.json");
}

/** The hibernation timeout the file at `path` holds: 1 hour without the file or while it cannot be used. */
export function readHibernationSettings(path: string): HibernationSettings {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { hours: DEFAULT_HIBERNATION_HOURS };
    return unusable({ reason: "unreadable", text: messageOf(error) });
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return unusable({ reason: "not json" });
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return unusable({ reason: "not an object" });
  const { version, hibernateAfterHours } = data as Record<string, unknown>;
  if (version !== VERSION) return unusable({ reason: "version" });
  if (!HIBERNATION_HOURS.includes(hibernateAfterHours as number | null)) return unusable({ reason: "hours" });
  return { hours: hibernateAfterHours as number | null };
}

/** Writes the hibernation settings file at `path` with the timeout `hours`, one of `HIBERNATION_HOURS`. */
export function writeHibernationSettings(path: string, hours: number | null): void {
  if (!HIBERNATION_HOURS.includes(hours)) throw new Error(`${String(hours)} is not a hibernation timeout.`);
  writeJsonFile(path, { version: VERSION, hibernateAfterHours: hours });
}

function unusable(problem: SettingsProblem): HibernationSettings {
  return { hours: DEFAULT_HIBERNATION_HOURS, problem };
}

/**
 * The mark of the session named `name` in `folder`, its symbolic links resolved, in the state directory `root`: keyed as
 * a dispatcher's roster is, a worker's folder being its dispatcher's.
 */
export function hibernationMarkPath(root: string, folder: string, name: string): string {
  return join(root, hibernationMarkFile(folder, name));
}

/** Writes the mark `mark`. Throws when it cannot be written. */
export function writeHibernationMark(root: string, mark: HibernationMark): void {
  writeJsonFile(hibernationMarkPath(root, mark.folder, mark.name), { version: VERSION, ...mark });
}

/**
 * The mark of the session named `name` in `folder`: none without the file, "unusable" when it cannot be read or is not
 * in its form, a mark whose `name` or `folder` differs from what its key names among them.
 */
export function readHibernationMark(root: string, folder: string, name: string): HibernationMark | "unusable" | undefined {
  let text: string;
  try {
    text = readFileSync(hibernationMarkPath(root, folder, name), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "unusable";
  }
  return parseHibernationMark(text, folder, name);
}

/** Removes the mark of the session named `name` in `folder`, if there is one. Throws when it is there and cannot be removed. */
export function removeHibernationMark(root: string, folder: string, name: string): void {
  rmSync(hibernationMarkPath(root, folder, name), { force: true });
}
