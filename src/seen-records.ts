// The seen records (docs/specs/session-workspace-waiting.md, "Seen record"): when the owner saw a dispatcher or standalone
// session last in the desktop app, which writes them (desktop/src-tauri/src/seen_record.rs), and the keeper reads them.
import { join } from "node:path";
import { groupKey } from "../plugin/hooks/pool-rule.ts";
import { readJsonObject } from "./json-file.ts";

/**
 * When the owner saw the session named `name` in `folder`, its symbolic links resolved, in milliseconds since the epoch, as
 * its record in the state directory `root` says; undefined without one that can be read and is in its form.
 */
export function lastSeenAt(root: string, folder: string, name: string): number | undefined {
  const record = readJsonObject(join(root, "seen", `${groupKey(folder, name)}.json`));
  if (record?.version !== 1 || record.name !== name || record.folder !== folder || typeof record.seenAt !== "string") return undefined;
  const at = Date.parse(record.seenAt);
  return Number.isFinite(at) && new Date(at).toISOString() === record.seenAt ? at : undefined;
}
