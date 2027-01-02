import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { TranscriptMark, Transcripts } from "../ports.ts";
import { hasEnded, isOwn } from "../turn-end.ts";

/** Whether a session's transcript shows a name that was given to it; "unknown" when the transcript cannot be found or read. */
export type NameState = "named" | "unnamed" | "unknown";

/**
 * Reads session transcripts: `<root>/<project>/<sessionId>.jsonl`, one JSON object per line. Claude Code does not
 * document this file as a stable interface, so every reader but `lastExchangeAt`, `turnEndedAt` and `exists` reports a
 * failure to find or read it as "not found"; the first two throw when the keeper must not judge the session, and `exists`
 * when the keeper cannot tell whether the conversation has one.
 */
export class FileTranscripts implements Transcripts {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  mark(sessionId: string): TranscriptMark | undefined {
    try {
      const path = this.find(sessionId);
      return path === undefined ? undefined : { path, offset: statSync(path).size };
    } catch {
      return undefined;
    }
  }

  conversation(sessionId: string): "some" | "none" | "unknown" {
    try {
      // A transcript whose content cannot be read gives its modification time, and counts as one with a conversation.
      return this.lastExchangeAt(sessionId) === undefined ? "none" : "some";
    } catch {
      return "unknown";
    }
  }

  latestInputTokens(mark: TranscriptMark): number | undefined {
    let contents: Buffer;
    try {
      contents = readFileSync(mark.path);
    } catch {
      return undefined;
    }
    const sessionId = basename(mark.path, ".jsonl");
    let request: { at: number; tokens: number } | undefined;
    // Walk backwards only as far as the input preceding the latest request. An unreadable tail might hide a newer request.
    for (let end = contents.length; end > 0;) {
      const start = contents.lastIndexOf("\n", end - 1) + 1;
      const line = contents.toString("utf8", start, end);
      end = start - 1;
      if (!line) continue;
      const record = parse(line);
      if (!record || typeof record.type !== "string") return undefined;
      if (record.isSidechain === true || record.agentId != null) continue;
      if (record.type === "system" && (record.subtype === "compact_boundary" || record.subtype === "turn_duration")) return undefined;
      if (record.type !== "assistant" && record.type !== "user") continue;
      if (record.sessionId !== sessionId || (record.isSidechain !== undefined && record.isSidechain !== false)) return undefined;
      if (!isRecord(record.message) || record.message.role !== record.type) return undefined;
      const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN;
      if (!Number.isFinite(at)) return undefined;
      if (record.type === "user") return request && request.at >= at ? request.tokens : undefined;
      if (!request) {
        const tokens = inputTokens(record.message.usage);
        if (tokens === undefined) return undefined;
        request = { at, tokens };
      }
    }
    return undefined;
  }

  compactedSince(mark: TranscriptMark): boolean {
    return recordsSince(mark, "compact_boundary").some((record) => record.type === "system" && record.subtype === "compact_boundary");
  }

  queuedSince(mark: TranscriptMark): string[] {
    return recordsSince(mark, "queue-operation").flatMap((record) =>
      record.type === "queue-operation" && record.operation === "enqueue" && typeof record.content === "string" ? [record.content] : [],
    );
  }

  nameState(sessionId: string): NameState {
    let contents: Buffer;
    try {
      const path = this.find(sessionId);
      if (path === undefined) return "unknown";
      contents = readFileSync(path);
    } catch {
      return "unknown";
    }
    // The word is searched for in the bytes first: a dispatcher session's transcript runs to tens of megabytes.
    for (let found = contents.indexOf(NAME_RECORD); found !== -1; found = contents.indexOf(NAME_RECORD, found + 1)) {
      const start = contents.lastIndexOf("\n", found) + 1;
      const end = contents.indexOf("\n", found);
      const record = parse(contents.toString("utf8", start, end === -1 ? contents.length : end));
      if (record?.type === NAME_RECORD && typeof record.customTitle === "string" && record.customTitle !== "") return "named";
    }
    return "unnamed";
  }

  /**
   * The time of the last prompt or response in the transcript of `sessionId`: its last record of `type` `user` or
   * `assistant` that is not a compaction's summary (docs/specs/session-workspace-idle-stop.md, "Prompts and responses").
   * Undefined when the transcript is not there or has no such record. When the transcript is there and its content
   * cannot be read, its modification time instead (session-workspace-idle-stop::REQ-001/AC-03); throws when that cannot
   * be read either, or the transcript cannot be looked for. The file is read from its end, a piece at a time, as far
   * back as that record.
   */
  lastExchangeAt(sessionId: string): number | undefined {
    const path = this.findIfAny(sessionId);
    if (path === undefined) return undefined;
    try {
      return lastIn(path, (line) => exchangeOf(line)?.at);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      return statSync(path).mtimeMs;
    }
  }

  /**
   * When the last turn of the conversation `sessionId` ended (docs/specs/session-workspace-waiting.md, "The end of a turn",
   * "A turn that was cut off"), once Claude Code lists the session as `idle` that is in it and that started at `started`.
   * Undefined for a turn that goes on or that the owner interrupted, and when the transcript is not there or its content
   * cannot be read; throws when it cannot be looked for.
   */
  turnEndedAt(sessionId: string, started: number): number | undefined {
    const path = this.findIfAny(sessionId);
    if (path === undefined) return undefined;
    try {
      const last = lastIn(path, (line) => {
        const exchange = exchangeOf(line);
        return exchange === undefined || isOwn(exchange.record) ? undefined : exchange;
      });
      return last !== undefined && hasEnded(last.record, last.at, started) ? last.at : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether the conversation `sessionId` has a transcript. Throws when it cannot be looked for. */
  exists(sessionId: string): boolean {
    return this.findIfAny(sessionId) !== undefined;
  }

  /** What `find` gives, and undefined while there is no root, as before Claude Code has written any transcript. */
  private findIfAny(sessionId: string): string | undefined {
    try {
      return this.find(sessionId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  /**
   * The path of the transcript of `sessionId`; undefined when no project directory holds it. Throws when the root cannot
   * be listed, or when it is in none of the directories that could be searched and some directory could not be: whether
   * it is there is then unknown.
   */
  private find(sessionId: string): string | undefined {
    if (!/^[A-Za-z0-9-]+$/.test(sessionId)) return undefined;
    let unsearched: NodeJS.ErrnoException | undefined;
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(this.root, entry.name, `${sessionId}.jsonl`);
      try {
        statSync(path);
        return path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") unsearched ??= error as NodeJS.ErrnoException;
      }
    }
    if (unsearched !== undefined) throw unsearched;
    return undefined;
  }
}

const NAME_RECORD = "custom-title";

/** How much of a transcript `lastExchangeAt` and `turnEndedAt` read at a time. */
export const EXCHANGE_PIECE_BYTES = 1024 * 1024;

/** What `take` gives for the last line of the transcript at `path` for which it gives anything, read from its end a piece at a time. Throws when it cannot be read. */
function lastIn<T>(path: string, take: (line: string) => T | undefined): T | undefined {
  const file = openSync(path, "r");
  try {
    // The bytes after the last line break read so far, which belong to a line that starts in an earlier piece.
    let carry = Buffer.alloc(0);
    for (let end = fstatSync(file).size; end > 0;) {
      const start = Math.max(0, end - EXCHANGE_PIECE_BYTES);
      const piece = Buffer.alloc(end - start);
      readSync(file, piece, 0, piece.length, start);
      end = start;
      const bytes = Buffer.concat([piece, carry]);
      const lines = bytes.toString("utf8").split("\n");
      // The first line may begin in the piece before; at the file's start it is whole.
      const first = start === 0 ? 0 : 1;
      carry = start === 0 ? Buffer.alloc(0) : Buffer.from(lines[0]!, "utf8");
      for (let index = lines.length - 1; index >= first; index -= 1) {
        const taken = take(lines[index]!);
        if (taken !== undefined) return taken;
      }
    }
    return undefined;
  } finally {
    closeSync(file);
  }
}

/** The record on `line` and its time when it is a prompt or a response; a line that does not parse is passed over. */
function exchangeOf(line: string): { record: TranscriptRecord; at: number } | undefined {
  if (line === "") return undefined;
  const record = parse(line);
  if (record === undefined || (record.type !== "user" && record.type !== "assistant") || record.isCompactSummary === true) return undefined;
  const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN;
  return Number.isFinite(at) ? { record, at } : undefined;
}

type TranscriptRecord = Record<string, unknown>;

/** The records appended after `mark` whose line contains `word`. A line that is still being written does not parse and is left out. */
function recordsSince(mark: TranscriptMark, word: string): TranscriptRecord[] {
  let appended: string;
  try {
    const file = openSync(mark.path, "r");
    try {
      const length = fstatSync(file).size - mark.offset;
      if (length <= 0) return [];
      const buffer = Buffer.alloc(length);
      readSync(file, buffer, 0, length, mark.offset);
      appended = buffer.toString("utf8");
    } finally {
      closeSync(file);
    }
  } catch {
    return [];
  }
  return appended.split("\n").flatMap((line) => {
    const record = line.includes(word) ? parse(line) : undefined;
    return record ? [record] : [];
  });
}

function inputTokens(usage: unknown): number | undefined {
  if (!isRecord(usage)) return undefined;
  let total = 0;
  for (const key of ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]) {
    const count = usage[key];
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return undefined;
    total += count;
  }
  return Number.isSafeInteger(total) ? total : undefined;
}

function isRecord(value: unknown): value is TranscriptRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(line: string): TranscriptRecord | undefined {
  try {
    const record: unknown = JSON.parse(line);
    return isRecord(record) ? record : undefined;
  } catch {
    return undefined;
  }
}
