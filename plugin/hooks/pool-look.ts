// The pool monitor's look record (docs/specs/claude-session-pool-monitor.md, claude-session-pool-monitor::REQ-004): in a
// dispatcher session, what a look takes of every slot of the roster, and the file it writes,
// `~/.claude-session-pool/pool-states/<key>.json`, at every look and when a pool tool that names a slot, or `restore`, has
// returned.
//
// A slot's state comes from `resolveSlot` in pool-rule.ts, the function the server's `status` takes it from. Of a worker
// session the mod reads its activity record alone (claude-session-pool-monitor::REQ-001/AC-01). A look also answers what it
// found of each slot, its sight, which the pool monitor judges for its reports (pool-monitor.ts): the record and the reports
// rest on one listing.
//
// Like the module, this file imports nothing but the plugin's files, and it passes Claude Code's interface for mods only
// to functions declared at its top. The type below states the part of that interface it uses, as Claude Code 2.1.327's
// type definitions for mods state it and as measured on 2.1.327: `$.process.run` runs a command by its argument vector,
// with no shell, and resolves with its exit code and output; `$.fs.stat` with `resolve` gives where a path lands. `$.fs`
// has no rename, so the record is not replaced atomically; a reader treats a record it cannot read whole as absent.

import { countingRecordOf, isRecordOf, type ActivityRecord } from "./activity.ts";
import {
  LOOK_STATES,
  SESSION_ID_FORM,
  SLOT_NAME,
  appVariables,
  groupKey,
  hibernationMarkFile,
  isRosterSlot,
  judgeRestore,
  parseHibernationMark,
  parseHookRecord,
  parseLookRecord,
  parseSessionListing,
  poolKey,
  resolveSlot,
  type HookRecord,
  type LookEntry,
  type Resolved,
  type RosterSlot,
  type SessionEntry,
} from "./pool-rule.ts";
import { noticeOf } from "./task-notices.ts";

export type PoolEngine = {
  env: { get: (name: string) => Promise<string | undefined> };
  fs: {
    read: (path: string) => Promise<string>;
    write: (path: string, text: string) => Promise<unknown>;
    exists: (path: string) => Promise<boolean>;
    /** Rejects when the path is missing; with `resolve`, `realPath` is where it lands. */
    stat: (path: string, options?: { resolve?: boolean }) => Promise<{ realPath?: string }>;
  };
  process: { run: (argv: readonly string[]) => Promise<{ exitCode: number; stdout: string }> };
  /** `root` is the session's project root: the directory it was started in. */
  session: { id: () => Promise<string>; root: () => Promise<string> };
  clock: { now: () => Promise<number> };
};

/**
 * What the mod keeps for the look record: the writes it has queued, so that two never interleave, and the pool directory,
 * which it takes once, when Claude Code loads it, and keeps.
 */
export type PoolLook = { queue: Promise<unknown>; directory: Promise<string | undefined> | undefined };

export const newPoolLook = (): PoolLook => ({ queue: Promise.resolve(), directory: undefined });

/** One slot of the roster as a look found it. */
export type SlotSight = {
  slot: RosterSlot;
  resolved: Resolved;
  /** The activity record of a live slot's session, where one counts (claude-session-pool-monitor::REQ-001/AC-02). */
  record: ActivityRecord | undefined;
  /** Whether the slot is on a task and its live session runs another conversation than the one the dispatch gave the task (claude-session-pool-monitor::US-001/AC-10). */
  away: boolean;
  /** Whether `restore` would bring back the slot's conversation, judged with the entries that this look wrote. */
  restorable: boolean;
  /**
   * Whether the slot is hibernated (docs/specs/session-workspace-idle-stop.md): `gone`, in the pool of a dispatcher session
   * the desktop app started, with a hibernation mark in its form.
   */
  hibernated: boolean;
};
/**
 * What a look found: nothing, in a session that is not a dispatcher session; that it judged no slot, and why
 * (claude-session-pool-monitor::REQ-003/AC-01); or each slot of the roster that it looked at, in its order, at the time of
 * the look.
 */
export type Sight = { seen: "nothing" } | { seen: "no slot"; reason: "listing" | "roster" } | { seen: "slots"; at: number; slots: SlotSight[] };
const NOTHING: Sight = { seen: "nothing" };

/**
 * Takes the pool directory, as Claude Code loads the mod: the session's project root with its symbolic links resolved.
 * The mod keeps it, as the server keeps its own, whatever the root is later.
 */
export function takePoolDirectory($: PoolEngine, pool: PoolLook): void {
  pool.directory = poolDirectoryOf($);
}

async function poolDirectoryOf($: PoolEngine): Promise<string | undefined> {
  try {
    return await realPathOf($, await $.session.root());
  } catch {
    return undefined;
  }
}

const POOL_TOOL = "mcp__plugin_cc-session-pool_pool__";
/** The pool tools that act on the slots they name, which looks leave out of the reports while the call runs (claude-session-pool-monitor, "A pool tool"), each with its argument that names them. */
const ACTING_TOOLS: Readonly<Record<string, "name" | "names" | "slot">> = {
  init: "names",
  open: "name",
  recycle: "name",
  close: "name",
  clear: "name",
  compact: "name",
  restore: "names",
  task_dispatch: "slot",
};
/** Those of them whose return has the mod write the entries of the slots they name anew (claude-session-pool-monitor::REQ-004/AC-03). */
const WRITTEN_AFTER: readonly string[] = ["clear", "open", "recycle", "restore", "task_dispatch"];

/** A tool's call: its name, and the arguments that name slots, as fields beside it (measured on Claude Code 2.1.327). */
type PoolCall = { tool: string; name?: unknown; names?: unknown; slot?: unknown };

/** The name of the pool tool that `call` calls, without what Claude Code puts before it; undefined for another tool. */
const poolToolOf = ({ tool }: PoolCall): string | undefined => (tool.startsWith(POOL_TOOL) ? tool.slice(POOL_TOOL.length) : undefined);

/**
 * The slots that the call `call` acts on while it runs (claude-session-pool-monitor, "A pool tool of the dispatcher session
 * is acting on the slot"): those it names. A `restore` without names names none.
 */
export function slotsActedOn(call: PoolCall): readonly string[] {
  const argument = ACTING_TOOLS[poolToolOf(call) ?? ""];
  if (argument === undefined) return [];
  const named = call[argument];
  return (Array.isArray(named) ? named : [named]).filter((name): name is string => typeof name === "string");
}

/**
 * Which entries the return of the call `call` has the mod write anew (claude-session-pool-monitor::REQ-004/AC-03): those
 * of the slots it names, every one for a `restore` without names, or none (undefined).
 */
export function entriesWrittenAfter(call: PoolCall): readonly string[] | "every slot" | undefined {
  const tool = poolToolOf(call);
  if (tool === undefined || !WRITTEN_AFTER.includes(tool)) return undefined;
  return tool === "restore" && call.names === undefined ? "every slot" : slotsActedOn(call);
}

const STATE_DIRECTORY = ".claude-session-pool";
/** The start-up command's mark, which the server reads too (docs/specs/claude-session-pool.md, "Which session is the dispatcher session"). */
const PROCESS_ID = /^[1-9][0-9]*$/;

/**
 * A dispatcher session's pool: the user's home directory, the pool directory and the paths of its roster and look record;
 * for a dispatcher session the desktop app started, also its session name, `dispatcher`.
 */
type Pool = { home: string; directory: string; rosterPath: string; recordPath: string; notices: string; dispatcher?: string };

/** The name the session of the slot `name` answers to (claude-session-pool::REQ-010/AC-02). */
function sessionNameOf(pool: Pool, name: string): string {
  return pool.dispatcher === undefined ? name : `${pool.dispatcher}.${name}`;
}

/**
 * A look at the pool, once the writes queued before have finished: writes every slot's entry of the look record
 * (claude-session-pool-monitor::REQ-004/AC-01) and answers what the look found. Nothing is written, and nothing is found,
 * in a session that is not a dispatcher session.
 */
export function lookAtPool($: PoolEngine, pool: PoolLook): Promise<Sight> {
  const looked = pool.queue.then(() => look($, pool, undefined));
  pool.queue = looked;
  return looked;
}

/**
 * Writes the entries of the slots `only` anew, once the writes queued before have finished, after a pool tool that named
 * them has returned (claude-session-pool-monitor::REQ-004/AC-03); without `only`, the whole record, as a look does. Answers
 * what it found of those slots.
 */
export function recordPool($: PoolEngine, pool: PoolLook, only?: readonly string[]): Promise<Sight> {
  const looked = pool.queue.then(() => look($, pool, only));
  pool.queue = looked;
  return looked;
}

async function look($: PoolEngine, poolLook: PoolLook, only: readonly string[] | undefined): Promise<Sight> {
  try {
    const pool = await dispatcherPool($, poolLook);
    if (pool === undefined) return NOTHING;
    const roster = await rosterSlots($, pool);
    // A roster that cannot be read judges no slot (claude-session-pool-monitor::REQ-003/AC-01).
    if (roster === undefined) return { seen: "no slot", reason: "roster" };
    const names = roster.map(({ name }) => name);
    const named = only?.filter((name, at) => names.includes(name) && only.indexOf(name) === at);
    if (named !== undefined && named.length === 0) return NOTHING;
    const standing = await standingEntries($, pool);
    let sessions: SessionEntry[] = [];
    let realPaths = new Map<string, string>();
    if (roster.length > 0) {
      const listed = await listedSessions($);
      // A listing that fails judges no slot (claude-session-pool-monitor::REQ-003/AC-01).
      if (listed === undefined) return { seen: "no slot", reason: "listing" };
      sessions = listed;
      realPaths = await realPathsOf($, sessions, names.map((name) => sessionNameOf(pool, name)));
    }
    const canonical = (path: string) => realPaths.get(path) ?? path;
    const now = await $.clock.now();
    const found = new Map<string, { resolved: Resolved; record: ActivityRecord | undefined }>();
    for (const { name } of roster.filter(({ name }) => named === undefined || named.includes(name))) {
      const resolved = resolveSlot(sessions, sessionNameOf(pool, name), pool.directory, canonical);
      found.set(name, { resolved, record: await countingRecord($, pool, resolved, now) });
    }
    const entryAfter = (name: string) => {
      const { resolved, record } = found.get(name)!;
      return entryOf(name, resolved, record, standing.find((entry) => entry.name === name), now);
    };
    let entries: LookEntry[] = [];
    if (named === undefined) {
      for (const name of names) {
        const entry = entryAfter(name);
        if (entry !== undefined) entries.push(entry);
      }
    } else {
      // claude-session-pool-monitor::REQ-004/AC-03: the other entries stay as they were, a name's that has left the
      // roster since the last look among them.
      entries = [...standing];
      for (const name of named) {
        const entry = entryAfter(name);
        const at = entries.findIndex((candidate) => candidate.name === name);
        if (entry !== undefined && at === -1) entries.push(entry);
        else if (entry !== undefined) entries[at] = entry;
      }
    }
    try {
      const owner = pool.dispatcher === undefined ? {} : { dispatcher: pool.dispatcher };
      await $.fs.write(pool.recordPath, `${JSON.stringify({ version: 1, directory: pool.directory, ...owner, slots: entries })}\n`);
    } catch {
      // Nothing is written; the next look writes the record again. What the look found stands.
    }
    const slots: SlotSight[] = [];
    for (const slot of roster) {
      const seen = found.get(slot.name);
      if (seen === undefined) continue;
      const { resolved, record } = seen;
      const held = await heldTask($, pool, slot);
      const away = held?.isReported === false && runsAnother(resolved, held.conversation);
      const { verdict } = judgeRestore(slot, sessions, pool.directory, canonical, entries, sessionNameOf(pool, slot.name), held?.conversation);
      const restorable = verdict === "restore" && !(await isWithoutWork($, pool, held?.conversation));
      const hibernated = resolved.state === "gone" && (await isHibernated($, pool, slot.name));
      slots.push({ slot, resolved, record, away, restorable, hibernated });
    }
    if (slots.some(({ away }) => away)) {
      // A tool can have taken a dispatch from its slot since the roster was read, and then the notice of its report.
      const present = await rosterSlots($, pool);
      for (const sight of slots) sight.away &&= present?.find(({ name }) => name === sight.slot.name)?.dispatch?.id === sight.slot.dispatch?.id;
    }
    return { seen: "slots", at: now, slots };
  } catch {
    // Nothing is written, and nothing found; the next look looks again.
    return NOTHING;
  }
}

/**
 * The pool, when the session is a dispatcher session ("Which session the monitor runs in"): the start-up command's mark
 * names the process ID that the hook record of the session's present session ID names. The pool directory is the one the
 * mod took when it was loaded, and the key is that of the server's roster file: for a dispatcher session the desktop app
 * started, that of its roster under `groups` (docs/specs/session-workspace.md, "A dispatcher's roster").
 */
export async function dispatcherPool($: PoolEngine, poolLook: PoolLook): Promise<Pool | undefined> {
  const mark = await $.env.get("CLAUDE_SESSION_POOL_DISPATCHER_PID");
  const home = await $.env.get("HOME");
  if (mark === undefined || !PROCESS_ID.test(mark) || home === undefined || home === "") return undefined;
  // Claude Code loads a mod only when each $.env.get names its variable literally, in the order of APP_VARIABLES.
  const app = appVariables([
    await $.env.get("CLAUDE_SESSION_POOL_DISPATCHER_NAME"),
    await $.env.get("CLAUDE_SESSION_POOL_TMUX"),
    await $.env.get("CLAUDE_SESSION_POOL_TMUX_SOCKET"),
  ]);
  if (app === "some") return undefined;
  let hookRecord: HookRecord | undefined;
  try {
    hookRecord = parseHookRecord(JSON.parse(await $.fs.read(`${home}/${STATE_DIRECTORY}/hooks/${mark}.json`)), Number(mark));
  } catch {
    // No hook record: the plugin's hooks do not run in the session.
    return undefined;
  }
  if (hookRecord === undefined || hookRecord.sessionId !== (await $.session.id())) return undefined;
  poolLook.directory ??= poolDirectoryOf($);
  const directory = await poolLook.directory;
  if (directory === undefined) return undefined;
  if (app === "none") {
    const key = poolKey(directory);
    return { home, directory, notices: `${home}/${STATE_DIRECTORY}/pool-boards/${key}.notices`, rosterPath: `${home}/${STATE_DIRECTORY}/pools/${key}.json`, recordPath: `${home}/${STATE_DIRECTORY}/pool-states/${key}.json` };
  }
  const key = groupKey(directory, app.sessionName);
  return {
    home,
    directory,
    rosterPath: `${home}/${STATE_DIRECTORY}/groups/${key}.json`,
    recordPath: `${home}/${STATE_DIRECTORY}/group-states/${key}.json`,
    dispatcher: app.sessionName,
    notices: `${home}/${STATE_DIRECTORY}/group-boards/${key}.notices`,
  };
}

/** A path with its symbolic links resolved, or the path itself where it cannot be resolved, as the server has it. */
async function realPathOf($: PoolEngine, path: string): Promise<string> {
  try {
    return (await $.fs.stat(path, { resolve: true })).realPath ?? path;
  } catch {
    return path;
  }
}

/**
 * The roster's slots, in its order; none for a missing file. Undefined for a roster that cannot be read
 * (docs/specs/claude-session-pool.md, "The roster file cannot be parsed"), and for one with a name that is not a slot
 * name (claude-session-pool-monitor, "A slot's name in the roster does not match").
 */
async function rosterSlots($: PoolEngine, pool: Pool): Promise<RosterSlot[] | undefined> {
  try {
    if (!(await $.fs.exists(pool.rosterPath))) return [];
    const data: unknown = JSON.parse(await $.fs.read(pool.rosterPath));
    if (typeof data !== "object" || data === null) return undefined;
    const { version, directory, dispatcher, slots } = data as Record<string, unknown>;
    if (version !== 1 || directory !== pool.directory || !Array.isArray(slots) || !slots.every(isRosterSlot)) return undefined;
    if (pool.dispatcher !== undefined && dispatcher !== pool.dispatcher) return undefined;
    return slots.every(({ name }) => SLOT_NAME.test(name)) ? slots : undefined;
  } catch {
    return undefined;
  }
}

/** The entries of the standing look record; none where there is none, or one that cannot be read or is not in form. */
async function standingEntries($: PoolEngine, pool: Pool): Promise<LookEntry[]> {
  try {
    return parseLookRecord(await $.fs.read(pool.recordPath), pool.directory, pool.dispatcher) ?? [];
  } catch {
    return [];
  }
}

/**
 * Whether the slot `name` has a hibernation mark in its form: only in the pool of a dispatcher session the desktop app
 * started, whose sessions alone are hibernated. A mark that cannot be read, or is not in its form, is none
 * (docs/specs/session-workspace-idle-stop.md, "Failure modes and boundaries").
 */
async function isHibernated($: PoolEngine, pool: Pool, name: string): Promise<boolean> {
  if (pool.dispatcher === undefined) return false;
  const sessionName = sessionNameOf(pool, name);
  try {
    const text = await $.fs.read(`${pool.home}/${STATE_DIRECTORY}/${hibernationMarkFile(pool.directory, sessionName)}`);
    return parseHibernationMark(text, pool.directory, sessionName) !== "unusable";
  } catch {
    return false;
  }
}

/** The session listing; undefined where the command fails or does not print a list of sessions. */
async function listedSessions($: PoolEngine): Promise<SessionEntry[] | undefined> {
  try {
    const { exitCode, stdout } = await $.process.run(["claude", "agents", "--json"]);
    return exitCode === 0 ? parseSessionListing(stdout) : undefined;
  } catch {
    return undefined;
  }
}

/** The real paths of the directories of the listed sessions that could be a slot's session, by the path listed. */
async function realPathsOf($: PoolEngine, sessions: readonly SessionEntry[], roster: readonly string[]): Promise<Map<string, string>> {
  const realPaths = new Map<string, string>();
  for (const { kind, name, cwd } of sessions)
    if (kind === "interactive" && name !== undefined && roster.includes(name) && !realPaths.has(cwd)) realPaths.set(cwd, await realPathOf($, cwd));
  return realPaths;
}

/**
 * The slot's entry after this look: for a live slot, what the look found; for one that is not live, or whose listing
 * entry has no session ID in form or a state the record does not hold, the entry as it was.
 */
function entryOf(name: string, resolved: Resolved, record: ActivityRecord | undefined, previous: LookEntry | undefined, now: number): LookEntry | undefined {
  if (resolved.state !== "live") return previous;
  const { sessionId, status } = resolved.session;
  if (sessionId === undefined || !SESSION_ID_FORM.test(sessionId) || status === undefined || !LOOK_STATES.includes(status)) return previous;
  // claude-session-pool-monitor::REQ-004/AC-02: once an entry says so, it goes on saying so under that session ID.
  const worked = (previous?.sessionId === sessionId && previous.worked) || record?.worked === true;
  return { name, sessionId, state: status as LookEntry["state"], seenAt: new Date(now).toISOString(), worked };
}

/**
 * The task that a slot holds, by the roster's `dispatch` and the notice of that dispatch's report, as the mod reads no task
 * board: whether the slot has reported it, and the session ID of the conversation that `restore` brings back for it
 * (task-conversation::US-003/AC-01), undefined where the report names none. A notice that cannot be used is one all the same.
 */
async function heldTask($: PoolEngine, pool: Pool, { dispatch }: RosterSlot): Promise<{ isReported: boolean; conversation: string | undefined } | undefined> {
  if (dispatch === undefined) return undefined;
  const notice = await noticeOf($, pool.notices, dispatch.id);
  if (notice === "none" || notice === "unusable") return { isReported: notice === "unusable", conversation: dispatch.sessionId };
  return { isReported: true, conversation: notice.sessionId ?? undefined };
}

/** Whether a slot is live in another conversation than `conversation`; not where the listing gives its session no session ID in form. */
function runsAnother(resolved: Resolved, conversation: string | undefined): boolean {
  if (resolved.state !== "live") return false;
  const { sessionId } = resolved.session;
  return sessionId !== undefined && SESSION_ID_FORM.test(sessionId) && sessionId !== conversation;
}

/**
 * Whether no turn has started in the task's conversation `sessionId`, which `restore` then does not bring back: by its
 * activity record, however long ago that was written, as its session has ended. Without a record that is not known.
 */
async function isWithoutWork($: PoolEngine, pool: Pool, sessionId: string | undefined): Promise<boolean> {
  if (sessionId === undefined) return false;
  try {
    const record = await activityOf($, pool, sessionId);
    return isRecordOf(record, sessionId) && !record.worked;
  } catch {
    return false;
  }
}

/** What the file of the activity record of `sessionId` holds. Rejects when it cannot be read. */
async function activityOf($: PoolEngine, pool: Pool, sessionId: string): Promise<unknown> {
  return JSON.parse(await $.fs.read(`${pool.home}/${STATE_DIRECTORY}/activity/${sessionId}.json`));
}

/**
 * The activity record of a live slot's session, where one counts (claude-session-pool-monitor::REQ-001/AC-02): it names
 * the session ID the listing gives and was written less than 3 minutes before the look. None counts for a session ID not
 * in form, whose record the mod does not look for.
 */
async function countingRecord($: PoolEngine, pool: Pool, resolved: Resolved, now: number): Promise<ActivityRecord | undefined> {
  if (resolved.state !== "live") return undefined;
  const { sessionId } = resolved.session;
  if (sessionId === undefined || !SESSION_ID_FORM.test(sessionId)) return undefined;
  try {
    return countingRecordOf(await activityOf($, pool, sessionId), sessionId, now);
  } catch {
    return undefined;
  }
}
