// The pool's rules that the server and the plugin's mod both apply, written once: how Claude Code's session listing is
// read, which session a slot is and so which state it is in (docs/specs/claude-session-pool.md, "Which session a slot
// is"), the form of a roster's slots and a slot name, the form of a look record ("Look records"), and which slot
// `restore` acts on (claude-session-pool::US-008/AC-04). The server's `status` and the mod's looks take a slot's state
// from the same function, so that they agree.
//
// The mod loads this file, so it imports nothing (Claude Code gives a mod no modules) and is free of Node's interfaces.

/** One entry of Claude Code's session listing (`claude agents --json`). */
export type SessionEntry = {
  kind: string;
  cwd: string;
  /** Of a background session: it keeps the ID while it goes from one conversation to the next. */
  id?: string;
  pid?: number;
  name?: string;
  sessionId?: string;
  status?: string;
  waitingFor?: string;
};

/**
 * The variables in which the desktop app gives a dispatcher session it starts, beside the mark, its session name, the
 * tmux program and the socket of the app's tmux server, in that order.
 */
export const APP_VARIABLES = ["CLAUDE_SESSION_POOL_DISPATCHER_NAME", "CLAUDE_SESSION_POOL_TMUX", "CLAUDE_SESSION_POOL_TMUX_SOCKET"] as const;

/**
 * What the values of `APP_VARIABLES`, in their order, say of a session that has the mark: with none of them (an empty
 * text counts as none), the start-up command started it; with all of them, the desktop app did, and they name its
 * session name and its tmux server; with only some, neither, so that its pool is neither the Terminal.app pool of its
 * directory nor one without its tmux server (session-workspace::CON-002). The server and the mod judge it alike.
 */
export function appVariables(values: readonly (string | undefined)[]): { sessionName: string; tmux: string; socket: string } | "none" | "some" {
  const [sessionName, tmux, socket] = values.map((value) => (value === "" ? undefined : value));
  if (sessionName === undefined && tmux === undefined && socket === undefined) return "none";
  if (sessionName === undefined || tmux === undefined || socket === undefined) return "some";
  return { sessionName, tmux, socket };
}

/** What the hook record of a session process says (docs/specs/claude-session-pool-plugin.md, "State files"). */
export type HookRecord = {
  sessionId: string;
  /** In a dispatcher session that the start-up command started: its pool directory, with its symbolic links resolved. */
  poolDirectory?: string;
};

/** The hook record of the session process `pid`, from the JSON value `value` its file holds; undefined when that is not in its form. */
export function parseHookRecord(value: unknown, pid: number): HookRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { version, pid: named, sessionId, poolDirectory } = value as Record<string, unknown>;
  if (version !== 1 || named !== pid || typeof sessionId !== "string") return undefined;
  if (poolDirectory === undefined) return { sessionId };
  return typeof poolDirectory === "string" && poolDirectory.startsWith("/") ? { sessionId, poolDirectory } : undefined;
}

/** claude-session-pool::CON-003/AC-01. */
export const SLOT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The form of a session ID (docs/specs/claude-session-pool-startup.md, "Session IDs"). */
export const SESSION_ID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The sessions on this Mac, from the text `claude agents --json` printed. Throws when that is not a list of sessions. */
export function parseSessionListing(text: string): SessionEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("`claude agents --json` did not print JSON, so the sessions on this Mac could not be listed.");
  }
  if (!Array.isArray(data)) throw new Error("`claude agents --json` did not print a list of sessions.");
  return data.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const { kind, cwd, id, pid, name, sessionId, status, waitingFor } = item as Record<string, unknown>;
    if (typeof kind !== "string" || typeof cwd !== "string") return [];
    return [
      {
        kind,
        cwd,
        id: typeof id === "string" ? id : undefined,
        pid: typeof pid === "number" ? pid : undefined,
        name: typeof name === "string" ? name : undefined,
        sessionId: typeof sessionId === "string" ? sessionId : undefined,
        status: typeof status === "string" ? status : undefined,
        waitingFor: typeof waitingFor === "string" ? waitingFor : undefined,
      },
    ];
  });
}

export type LiveSession = SessionEntry & { pid: number };
export type Resolved = { state: "gone" } | { state: "ambiguous"; count: number } | { state: "live"; session: LiveSession };

/**
 * The state of the slot `name` in the listing `sessions`: its session is the live interactive entry of that name whose
 * directory, after `canonical` resolves its symbolic links, is the pool directory `directory` (already resolved).
 */
export function resolveSlot(sessions: readonly SessionEntry[], name: string, directory: string, canonical: (path: string) => string): Resolved {
  const matches = sessions.filter(
    (session): session is LiveSession => session.kind === "interactive" && session.pid !== undefined && session.name === name && canonical(session.cwd) === directory,
  );
  if (matches.length === 0) return { state: "gone" };
  if (matches.length > 1) return { state: "ambiguous", count: matches.length };
  return { state: "live", session: matches[0]! };
}

/** The live session listed under the name `name`, in whatever directory and of whatever kind, which keeps a new session from taking that name. */
export function sessionNamed(sessions: readonly SessionEntry[], name: string): LiveSession | undefined {
  return sessions.find((session): session is LiveSession => session.pid !== undefined && session.name === name);
}

/** The form of a dispatch ID (docs/specs/task-board.md, "Board file"). */
export const DISPATCH_ID = /^[0-9a-f]{12}$/;

/** A slot's latest dispatch, as its roster records it: the dispatch ID, the task's number and the session ID of the conversation that the dispatch gave the task. */
export type SlotDispatch = { id: string; task: number; sessionId: string };

export type RosterSlot = {
  name: string;
  /** Whether the server opened a session for the slot or took over one the owner opened. */
  origin: "opened" | "adopted";
  /** For an opened slot: the process ID of the session the server opened, and with it of the window it opened. */
  pid?: number;
  /** The model, the effort and the permission mode the slot's session was last started with by the server. */
  model?: string;
  effort?: string;
  permissionMode?: string;
  /** Whether the call that opened the slot left its permission mode out; without it the call counts as one that gave it. */
  permissionModeOmitted?: boolean;
  /** The session ID of the session that `recycle`, or a dispatch that gives its task a new conversation, ended for the slot before its new session was confirmed. */
  endedSessionId?: string;
  /** In the roster of a dispatcher session the desktop app started: the slot's task name (session-workspace::REQ-002/AC-04). */
  task?: string;
  /** The slot's latest dispatch, until a tool of the dispatcher session ends it or removes the notice of its report. */
  dispatch?: SlotDispatch;
};

/** Whether `value` is a slot in the form a roster file holds it in. */
export function isRosterSlot(value: unknown): value is RosterSlot {
  if (typeof value !== "object" || value === null) return false;
  const { name, origin, pid, model, effort, permissionMode, permissionModeOmitted, endedSessionId, task, dispatch } = value as Record<string, unknown>;
  const text = (field: unknown) => field === undefined || typeof field === "string";
  return (
    typeof name === "string" &&
    (origin === "opened" || origin === "adopted") &&
    (pid === undefined || typeof pid === "number") &&
    text(model) &&
    text(effort) &&
    text(permissionMode) &&
    (permissionModeOmitted === undefined || typeof permissionModeOmitted === "boolean") &&
    text(endedSessionId) &&
    text(task) &&
    (dispatch === undefined || isSlotDispatch(dispatch))
  );
}

function isSlotDispatch(value: unknown): value is SlotDispatch {
  if (typeof value !== "object" || value === null) return false;
  const { id, task, sessionId } = value as Record<string, unknown>;
  return typeof id === "string" && DISPATCH_ID.test(id) && Number.isSafeInteger(task) && Number(task) > 0 && typeof sessionId === "string" && SESSION_ID_FORM.test(sessionId);
}

/** A slot's entry in the pool's look record: what the last look that found the slot live found. */
export type LookEntry = { name: string; sessionId: string; state: "idle" | "busy" | "waiting"; seenAt: string; worked: boolean };

export const LOOK_STATES: readonly string[] = ["idle", "busy", "waiting"];
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function isLookEntry(value: unknown): value is LookEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { name, sessionId, state, seenAt, worked } = value as Record<string, unknown>;
  return (
    typeof name === "string" &&
    SLOT_NAME.test(name) &&
    typeof sessionId === "string" &&
    SESSION_ID_FORM.test(sessionId) &&
    typeof state === "string" &&
    LOOK_STATES.includes(state) &&
    typeof seenAt === "string" &&
    TIME.test(seenAt) &&
    !Number.isNaN(Date.parse(seenAt)) &&
    typeof worked === "boolean"
  );
}

/**
 * The entries of the look record `text` for the pool directory `directory`, and for the dispatcher session the desktop
 * app started under the session name `dispatcher` where one is given; undefined when the text is not a look record of
 * that pool in the form stated under "Look records", so that the pool counts as having none.
 */
export function parseLookRecord(text: string, directory: string, dispatcher?: string): LookEntry[] | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const { version, directory: named, dispatcher: namedDispatcher, slots } = data as Record<string, unknown>;
  if (version !== 1 || named !== directory || !Array.isArray(slots) || !slots.every(isLookEntry)) return undefined;
  if (dispatcher !== undefined && namedDispatcher !== dispatcher) return undefined;
  return slots.map(({ name, sessionId, state, seenAt, worked }) => ({ name, sessionId, state, seenAt, worked }));
}

/** The hibernation timeouts in hours that the settings file may hold; `null` is 不自动停止 (docs/specs/session-workspace-idle-stop.md, "Hibernation settings file"). */
export const HIBERNATION_HOURS: readonly (number | null)[] = [1, 2, 4, 8, null];

/** A session's hibernation mark: its session name, its folder with symbolic links resolved, when it was hibernated and under which timeout. */
export type HibernationMark = { name: string; folder: string; hibernatedAt: string; afterHours: number };

/**
 * The file of the hibernation mark of the session named `name` in `folder`, its symbolic links resolved, under the state
 * directory: keyed as a dispatcher's roster is, a worker's folder being its dispatcher's
 * (docs/specs/session-workspace-idle-stop.md, "Hibernation mark").
 */
export function hibernationMarkFile(folder: string, name: string): string {
  return `hibernated/${groupKey(folder, name)}.json`;
}

/**
 * The mark that the text `text` of the mark file of the session named `name` in `folder` holds; "unusable" when it is not
 * in its form, a mark whose `name` or `folder` differs from what its key names among them. The server, the keeper and the
 * plugin's mod read marks through this one function, so that they agree on which session is hibernated.
 */
export function parseHibernationMark(text: string, folder: string, name: string): HibernationMark | "unusable" {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "unusable";
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return "unusable";
  const fields = data as Record<string, unknown>;
  const { hibernatedAt, afterHours } = fields;
  if (fields.version !== 1 || fields.name !== name || fields.folder !== folder) return "unusable";
  if (typeof hibernatedAt !== "string" || !TIME.test(hibernatedAt) || Number.isNaN(Date.parse(hibernatedAt))) return "unusable";
  if (typeof afterHours !== "number" || !HIBERNATION_HOURS.includes(afterHours)) return "unusable";
  return { name, folder, hibernatedAt, afterHours };
}

/**
 * Whether `restore` resumes a slot's conversation, and if not, why not (claude-session-pool::US-008/AC-04). `sessionId` is
 * that conversation, and `entry` the slot's entry in the look record where that is what names it.
 */
export type RestoreJudgement =
  | { verdict: "restore"; sessionId: string; entry?: LookEntry }
  | { verdict: "not gone"; resolved: Exclude<Resolved, { state: "gone" }> }
  | { verdict: "name taken"; session: LiveSession }
  | { verdict: "no look record" }
  | { verdict: "no entry" }
  | { verdict: "no work"; sessionId: string; entry?: LookEntry }
  | { verdict: "ended by recycle"; sessionId: string; entry: LookEntry }
  | { verdict: "conversation held"; sessionId: string; entry?: LookEntry; session: LiveSession };

/**
 * Whether `restore` acts on the roster's slot `slot`, from the sessions listed on this Mac and the entries of the pool's
 * look record (undefined: the pool has none). The slot's session answers to `sessionName`, which is the slot's name but
 * in the pool of a dispatcher session the desktop app started (claude-session-pool::REQ-010/AC-02). `conversation`, the
 * session ID of the conversation of the task the slot holds, goes before the look record (task-conversation::US-003/AC-01).
 * The transcript of the conversation is not looked at here.
 */
export function judgeRestore(
  slot: RosterSlot,
  sessions: readonly SessionEntry[],
  directory: string,
  canonical: (path: string) => string,
  look: readonly LookEntry[] | undefined,
  sessionName = slot.name,
  conversation?: string,
): RestoreJudgement {
  const resolved = resolveSlot(sessions, sessionName, directory, canonical);
  if (resolved.state !== "gone") return { verdict: "not gone", resolved };
  const taken = sessionNamed(sessions, sessionName);
  if (taken) return { verdict: "name taken", session: taken };
  const named = conversation === undefined ? namedByLook(slot, look) : { sessionId: conversation };
  if ("verdict" in named) return named;
  // A resumed session keeps its session ID, so two live sessions would share the state files kept per session ID.
  const holder = sessions.find((session): session is LiveSession => session.pid !== undefined && session.sessionId === named.sessionId);
  return holder ? { verdict: "conversation held", ...named, session: holder } : { verdict: "restore", ...named };
}

/** The conversation that the look record names for `slot`, or why `restore` does not resume it. */
function namedByLook(slot: RosterSlot, look: readonly LookEntry[] | undefined): { sessionId: string; entry: LookEntry } | RestoreJudgement {
  if (look === undefined) return { verdict: "no look record" };
  const entry = look.find((candidate) => candidate.name === slot.name);
  if (!entry) return { verdict: "no entry" };
  const { sessionId } = entry;
  if (!entry.worked) return { verdict: "no work", sessionId, entry };
  if (slot.endedSessionId === sessionId) return { verdict: "ended by recycle", sessionId, entry };
  return { sessionId, entry };
}

/**
 * The key of a pool's files: the first 16 hexadecimal digits of the SHA-256 hash of the pool directory's path, already
 * resolved (docs/specs/claude-session-pool.md, "Roster file"). Computed here, without Node's modules or an asynchronous
 * digest, so that the server and the mod name the same files.
 */
export function poolKey(directory: string): string {
  return sha256(new TextEncoder().encode(directory)).slice(0, 16);
}

/**
 * The key of the files of the pool of a dispatcher session the desktop app started in `directory`, already resolved,
 * under the session name `dispatcher` (docs/specs/session-workspace.md, "A dispatcher's roster").
 */
export function groupKey(directory: string, dispatcher: string): string {
  return poolKey(`${directory}\n${dispatcher}`);
}

const ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotateRight = (word: number, by: number): number => (word >>> by) | (word << (32 - by));

/** SHA-256 (FIPS 180-4) of `bytes`, in hexadecimal digits. */
function sha256(bytes: Uint8Array): string {
  const blocks = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  blocks.set(bytes);
  blocks[bytes.length] = 0x80;
  const view = new DataView(blocks.buffer);
  view.setUint32(blocks.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(blocks.length - 4, (bytes.length * 8) >>> 0);
  const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const words: number[] = new Array<number>(64).fill(0);
  for (let block = 0; block < blocks.length; block += 64) {
    for (let i = 0; i < 16; i += 1) words[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const early = words[i - 15]!;
      const late = words[i - 2]!;
      const s0 = rotateRight(early, 7) ^ rotateRight(early, 18) ^ (early >>> 3);
      const s1 = rotateRight(late, 17) ^ rotateRight(late, 19) ^ (late >>> 10);
      words[i] = (words[i - 16]! + s0 + words[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)) + ((e & f) ^ (~e & g)) + ROUND_CONSTANTS[i]! + words[i]!) >>> 0;
      const t2 = ((rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((word, i) => (hash[i] = (hash[i]! + word) >>> 0));
  }
  return hash.map((word) => word.toString(16).padStart(8, "0")).join("");
}
