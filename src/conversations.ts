// The conversation records (docs/specs/session-workspace-idle-stop.md, "Conversation record"): the keeper writes them,
// and the desktop app reads them (desktop/src-tauri/src/conversation_record.rs).
import { join } from "node:path";
import { groupKey } from "../plugin/hooks/pool-rule.ts";
import { writeJsonFile } from "./json-file.ts";

/** The conversation in which the keeper saw the session named `name` in `folder`, its symbolic links resolved, and when. */
export type ConversationRecord = { name: string; folder: string; sessionId: string; seenAt: string };

/** Writes `record` in the state directory `root`, keyed as the session's hibernation mark is. Throws when it cannot be written. */
export function writeConversationRecord(root: string, record: ConversationRecord): void {
  writeJsonFile(join(root, "conversations", `${groupKey(record.folder, record.name)}.json`), { version: 1, ...record });
}
