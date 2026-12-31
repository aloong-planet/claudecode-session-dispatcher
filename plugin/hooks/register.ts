// The plugin's mod: the hooks module that Claude Code loads into a session's own process.
//
// In an interactive session it answers a call to the server's tool compact_self in the server's place, has Claude
// Code compact the conversation once the turn has ended, and then wakes the session itself. It types nothing and leaves
// no wake request, so the plugin's PostCompact hook stays quiet after such a compaction, unless an earlier call that
// the server handled left one in the conversation: then the hook wakes the session, and the mod does not. In a
// session this module is not loaded in, the call reaches the server, which types /compact and leaves the waking to
// that hook.
//
// It also runs /clear for the server's `clear` tool. The server leaves a clear order, a file named after the session's
// session ID, in a directory that the mod has Claude Code watch; when Claude Code tells the mod of a change there, and
// when a turn ends, the mod looks for the order of the session's present session ID and, if it stands and is less than a
// minute old, has Claude Code run /clear once no turn is running. Nothing is typed into the window and Terminal is not
// scripted. The mod acted on a clear order with the screen locked for up to five minutes (Claude Code 2.1.327); a
// longer lock has not been measured. A session that this module is not loaded in has no such order acted on: the server
// sees no change of the session ID, and reports that the clear is not confirmed.
//
// In every session, interactive or not, it also offers a tool of its own, context_usage, which answers the session
// with the size of its own context as Claude Code's status line has it. A session this module is not loaded in has no
// such tool, nor has one in which Claude Code refuses it, such as a session with no built-in tools: there the mod
// writes Claude Code's reason into Claude Code's debug log alone.
//
// In an interactive session it also looks at the session's subagents once a minute, without a model request, and
// starts a turn with a report when one of them makes no progress for 11 minutes (subagent-watch.ts).
//
// In an interactive session it also keeps the session's activity record, which it writes when Claude Code loads it, at
// every look, and when a turn, a compaction or a tool call of the main conversation starts or ends (activity.ts).
//
// In a dispatcher session it also has Claude Code send the definitions of the pool's tools among a model request's
// top-level tools, so that the model can call them at once, also in a conversation that began without them; the server
// declares those tools deferred, as Claude Code takes a mod's placement of a tool only where it differs from its own
// (measured on 2.1.327).
//
// In a dispatcher session it also writes the pool's look record at every look, with what the look found of each slot of
// the roster, and writes a slot's entry anew when the session's call to `clear`, `open`, `recycle`, `restore` or
// `task_dispatch` that names the slot has returned, and the whole record when its call to `restore` without names has
// (pool-look.ts). From what each look found it starts a turn with a report when a slot needs attention (pool-monitor.ts).
//
// The module imports nothing but the files of the plugin beside it, which Claude Code 2.1.327 loads with it: Claude Code
// gives a mod neither Node's modules nor the repository's packages. The types
// below state the part of Claude Code's interface for mods that it uses, as measured on Claude Code 2.1.322; what the
// clear order uses (the watch paths of classic.SessionStart, classic.FileChanged and $.command.run) was measured on 2.1.327,
// and the state that $.session.info() gives, and session.compact, on 2.1.354.

import { callReturned, callStarted, duringCompaction, loadActivity, lookAtActivity, newActivity, turnEnded, turnStarted, writeActivity, type Activity, type ActivityEngine } from "./activity.ts";
import { FLOOR_OPTION, compactionRefusal, floorOf, optionRefusal, type Floor } from "./compaction-limit.ts";
import { markReported, newNotices, scanNotices, taskReportText } from "./task-notices.ts";
import { dispatcherPool, entriesWrittenAfter, lookAtPool, newPoolLook, recordPool, slotsActedOn, takePoolDirectory, type PoolEngine, type PoolLook } from "./pool-look.ts";
import { actingEnds, actingNow, actingStarts, judgePool, monitorReport, newMonitor, seenAfterCall, type Monitor, type MonitorEngine } from "./pool-monitor.ts";
import { lookAtSubagents, reportText, type Watch, type WatchEngine } from "./subagent-watch.ts";

/** The context window's figures as the status line has them; `tokens` and `percent` are absent until the window's first response. */
type ContextFigures = { tokens?: number; window: number; percent?: number };
type Engine = WatchEngine & PoolEngine & MonitorEngine & {
  env: { get: (name: string) => Promise<string | undefined> };
  /** Reads a file's text, or writes one in place, making the directories its path needs; rejects when it cannot. */
  fs: WatchEngine["fs"] & { read: (path: string) => Promise<string>; write: (path: string, text: string) => Promise<unknown> };
  /** Runs a slash command as if the user typed it, once the session is idle. Rejects when Claude Code does not take it. */
  command: { run: (args: { command: string }) => Promise<unknown> };
  /** Declares a tool of the mod's own, which the model calls as `mcp__<plugin>__<name>`. */
  tool: { register: (spec: { name: string; description: string; inputSchema: Record<string, unknown>; isDeferred: boolean }) => Promise<unknown> };
  session: WatchEngine["session"] & {
    usage: () => Promise<{ context: ContextFigures }>;
    id: () => Promise<string>;
    info: ActivityEngine["session"]["info"];
    /** Rejects while a turn is in progress, and when the user cancels the compaction. */
    compact: (args: Record<string, never>) => Promise<{ skip?: string }>;
  };
  /**
   * Starts a turn with `text` once the session is idle. Resolves with the prompt once the turn has started, or with `drop`
   * when Claude Code does not take it, as after the owner stopped the session and typed nothing since (measured on 2.1.327).
   * With `wait: false`, a turn that is running takes the prompt in at its next step; where none runs, or that one has no
   * further step, the prompt starts a turn as before (measured on 2.1.354). 2.1.333 brought the option; an earlier version
   * passes over it (measured on 2.1.317).
   */
  prompt: { submit: (args: { text: string; wait?: boolean }) => Promise<{ drop?: string }> };
  /** `every` calls `run` at its interval while a turn runs and while none does (measured on 2.1.327). */
  clock: { now: () => Promise<number>; after: (ms: number, run: () => void) => unknown; every: (ms: number, run: () => void) => unknown };
  /** Appends a line to the transcript, or with `{ to: "debug" }` to Claude Code's debug log alone (measured on 2.1.325). */
  ui: { log: (text: string, options?: { to?: "transcript" | "debug" }) => void };
};
/** A call's arguments are fields of the event beside `tool` (measured on 2.1.327). */
type ToolCall = { tool: string; agentId?: string; name?: unknown; names?: unknown; slot?: unknown };
type Hook<Input, Answer = unknown> = ($: Engine, e: Input, next: (e: Input) => Promise<Answer>) => Promise<unknown>;
/** Why a turn ended: with the model's answer, by the user's interrupt, on a refusal by the model, or on an API error. `turnId` is that of its `turn.start`. */
type TurnEnd = { agentId?: string; turnId: string; reason: "answer" | "aborted" | "refusal" | "error" };
type On = {
  (event: "session.start", hook: Hook<{ isInteractive: boolean }>): void;
  (event: "tool.describe", matcher: { tool: string }, hook: Hook<{ tool: string }, { isDeferred?: boolean; breakPromptCache?: boolean }>): void;
  /** `next` resolves when the tool has returned; Claude Code tells of calls made side by side before either returns (measured on 2.1.327). */
  (event: "tool.call", hook: Hook<ToolCall>): void;
  (event: "turn.start", hook: Hook<{ agentId?: string; turnId: string }>): void;
  (event: "turn.complete", hook: Hook<TurnEnd>): void;
  /**
   * A conversation is compacted, that of the subagent `agentId` where one is given: by the user (`manual`), by Claude Code
   * (`auto`), by a plugin's `$.session.compact` (`plugin`), but not this mod's own, or ahead of time (`precompute`), which
   * changes no conversation yet. `next` resolves once that has ended, and rejects when it fails or the user stops it.
   */
  (event: "session.compact", hook: Hook<{ trigger: string; agentId?: string }>): void;
  /** Claude Code's `SessionStart` hooks, which may name paths to watch; `next` resolves to what the hooks before this one returned. */
  (event: "classic.SessionStart", hook: Hook<{ source?: string }, { watchPaths?: string[] } | undefined>): void;
  /** Claude Code tells of a file that was added, changed or removed under a path that a `SessionStart` hook named. */
  (event: "classic.FileChanged", hook: Hook<{ file_path: string; event: string }>): void;
};

/** The server's tool, under the name a session sees it by. */
const TOOL = "mcp__plugin_cc-session-pool_pool__compact_self";
/** The same sentence as the plugin's hook hands over; `tests/claude-session-pool-compact-self.test.ts` holds both to it. */
const WAKE_SENTENCE = "The compaction this session requested with compact_self has finished. This is not an error. Continue the work that was in progress.";
const ANSWER =
  "The conversation of this session is compacted when this turn ends, with nothing typed into its window, so end the turn now. When the compaction has finished, this session is woken.";
const SUBAGENT_REFUSAL = "Only the session itself can call compact_self; a subagent cannot. Nothing was done.";
/** The mod's own tool, as it registers it. */
const USAGE_SPEC = {
  name: "context_usage",
  description:
    "Reports the size of this session's own context: the input tokens of its latest model request, the context window of its model, and the share of the window they fill. Takes no arguments.",
  inputSchema: { type: "object", properties: {} },
  isDeferred: false,
};
/** The mod's own tool, under the name a session sees it by: Claude Code puts the plugin's name in front of it. */
const USAGE_TOOL = "mcp__cc-session-pool__context_usage";
const USAGE_EXPLANATION =
  "These are the input tokens of this session's latest model request, uncached, cache-written and cache-read together, as Claude Code's status line gives them (context_window.total_input_tokens).";
const USAGE_SUBAGENT_REFUSAL = "Only the session itself can call context_usage; a subagent cannot.";
const REGISTRATION_REFUSED = "context_usage is not offered in this session: Claude Code refused to register it:";
const SIZE_NOT_KNOWN =
  "The size of this session's context is not known: Claude Code does not have all of its figures. It has none before the first model response after the session starts or its conversation is compacted.";
/** The server's wake requests, under the user's home directory, in the form `src/wake.ts` writes them. */
const WAKE_REQUESTS = ".claude-session-pool/wake-requests";
/** The server's clear orders, in the same place and the same form. */
const CLEAR_ORDERS = ".claude-session-pool/clear-orders";
/** How long after the server wrote it a clear order is acted on; the server stops waiting for it after 30 seconds. */
const ORDER_LIFETIME_MS = 60_000;
const SESSION_ID = /^[A-Za-z0-9-]+$/;
const RETRY_MS = 2_000;
const MAX_RETRIES = 5;
/** claude-session-pool-plugin::REQ-004: the mod looks once a minute. */
const LOOK_MS = 60_000;

/** A compaction the session asked for and that has not run yet, with the conversation it was asked for. */
type Request = { sessionId: string };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What Claude Code reported, without the prefix it puts in front of a mod's failed call and without a closing full stop. */
const reasonOf = (reported: string): string => reported.replace(/^.*\$\.session\.compact: /, "").replace(/\.+$/, "");

/** What the mod keeps for the session it runs in, in the memory of the session's process. */
type State = {
  /** The floor of the size check, from the value of the plugin's option that Claude Code loaded the mod with (claude-session-pool-compact-self::US-003/AC-05). */
  floor: Floor;
  isInteractive: boolean;
  isTurnRunning: boolean;
  /** The ID of the turn of the main conversation that started last; undefined while the mod has been told of none. */
  lastTurn: string | undefined;
  request: Request | undefined;
  /** Counts the turn ends at which a compaction was due, so that an attempt left over from an earlier one stops. */
  due: number;
  /** The session ID that the mod asked Claude Code to clear the session of, so that its order is acted on once. */
  clearing: string | undefined;
  /** Whether a report the mod submitted has not been answered yet. */
  reporting: boolean;
  notices: ReturnType<typeof newNotices>;
  noticeQueue: Promise<unknown>;
  scheduled: number | undefined;
  looking: number;
  lastLook: number | undefined;
  nextLook: number | undefined;
  watch: Watch;
  activity: Activity;
  pool: PoolLook;
  monitor: Monitor;
};

// Claude Code lets a mod pass `$` only to functions declared at the top of a module (of an imported one as well, as
// measured on 2.1.327), so these are not closures of `register` and take the session's state as an argument.

/**
 * Tells the model `text` of the compaction that has just ended. A message that was queued while the compaction ran can have
 * started a turn first: the model is then told within that turn (claude-session-pool-compact-self::US-001/AC-12). Told only
 * after it, as Claude Code does by itself, the model would take the text for word of a compaction it has asked for since.
 */
async function wake($: Engine, text: string): Promise<void> {
  try {
    await $.prompt.submit({ text, wait: false });
  } catch {
    // The prompt was not taken. There is no other way to start a turn, so the session stays idle.
  }
}

/**
 * Whether the conversation has a wake request that the plugin's hook will act on after the next compaction: a file
 * the hook reads as one (`WakeState.wakeRequestedAt`). One that cannot be read counts as absent, as it does for the hook.
 */
async function hasWakeRequest($: Engine, sessionId: string): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) return false;
  try {
    const home = await $.env.get("HOME");
    if (home === undefined || home === "") return false;
    const record: unknown = JSON.parse(await $.fs.read(`${home}/${WAKE_REQUESTS}/${sessionId}.json`));
    if (typeof record !== "object" || record === null || Array.isArray(record)) return false;
    const { version, sessionId: named, requestedAt } = record as Record<string, unknown>;
    return version === 1 && named === sessionId && typeof requestedAt === "string" && !Number.isNaN(Date.parse(requestedAt));
  } catch {
    return false;
  }
}

/**
 * The session ID that a standing clear order names, if one does for the session's present session ID: a file the server
 * leaves (`WakeState.writeClearOrder`), named after the ID, that holds that ID and is less than a minute old. One that
 * cannot be read counts as absent.
 */
async function orderedSessionId($: Engine): Promise<string | undefined> {
  try {
    const sessionId = await $.session.id();
    const home = await $.env.get("HOME");
    if (!SESSION_ID.test(sessionId) || home === undefined || home === "") return undefined;
    const record: unknown = JSON.parse(await $.fs.read(`${home}/${CLEAR_ORDERS}/${sessionId}.json`));
    if (typeof record !== "object" || record === null || Array.isArray(record)) return undefined;
    const { version, sessionId: named, requestedAt } = record as Record<string, unknown>;
    if (version !== 1 || named !== sessionId || typeof requestedAt !== "string") return undefined;
    const age = (await $.clock.now()) - Date.parse(requestedAt);
    return age >= 0 && age < ORDER_LIFETIME_MS ? sessionId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Has Claude Code run /clear when a clear order stands for the session and no turn is running; a turn that ends brings it
 * up again. Claude Code rejects the command while it is asked for from the event hook that is still running, which another
 * plugin's slower hook under this one can keep so, so the call is made from a timer and tried again a little later.
 */
async function clearIfOrdered($: Engine, state: State, attempt: number): Promise<void> {
  if (state.isTurnRunning) return;
  const sessionId = await orderedSessionId($);
  if (sessionId === undefined || sessionId === state.clearing || state.isTurnRunning) return;
  state.clearing = sessionId;
  try {
    await $.command.run({ command: "clear" });
  } catch {
    // Claude Code did not take the command, and queued nothing. The order is looked at again while it stands.
    state.clearing = undefined;
    if (attempt < MAX_RETRIES) $.clock.after(RETRY_MS, () => void clearIfOrdered($, state, attempt + 1));
  }
}

/**
 * Carries out the request `asked` once the turn that made it has ended, the `turnEnd`th at which one was due, and wakes the
 * session. From that end until the request has been carried out or given up the session's activity record says that a turn
 * runs, also while the mod waits to ask again: what ends the session then would lose the rest of its work. Claude Code does
 * not tell this mod of the compaction that it asks for itself.
 */
async function compactAfterTurn($: Engine, state: State, asked: Request, turnEnd: number): Promise<void> {
  const text = await duringCompaction($, state.activity, () => compact($, state, asked, turnEnd));
  if (text !== undefined) await wake($, text);
}

/** Has Claude Code compact the conversation, trying again while a turn gets in first; resolves to what the session is then woken with, if the mod wakes it. */
async function compact($: Engine, state: State, asked: Request, turnEnd: number): Promise<string | undefined> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    // Asked for from a timer also the first time, once the hook that was told of the turn's end has returned, as in every run measured.
    await timer($, attempt === 0 ? 0 : RETRY_MS);
    if (state.request !== asked || state.due !== turnEnd) return undefined;
    let reported: string;
    try {
      if ((await $.session.id()) !== asked.sessionId) {
        // The conversation was cleared: the request was for the one before it.
        state.request = undefined;
        return undefined;
      }
      // Read before the compaction: the hook deletes the request as the compaction finishes.
      const hookWakes = await hasWakeRequest($, asked.sessionId);
      const { skip } = await $.session.compact({});
      state.request = undefined;
      if (skip !== undefined) return notCompleted(skip);
      return hookWakes ? undefined : WAKE_SENTENCE;
    } catch (error) {
      reported = messageOf(error);
    }
    if (state.request !== asked) return undefined;
    if (/Compaction canceled\.$/.test(reported)) {
      // The owner pressed Escape during the compaction, and takes over from here.
      state.request = undefined;
      return undefined;
    }
    if (!state.isTurnRunning && !/compacts between turns/.test(reported)) {
      state.request = undefined;
      return notCompleted(reported);
    }
  }
  // A turn got in first each time: the request stands, and the end of that turn brings it up again.
  return undefined;
}

/** Resolves from a timer of the session, `ms` milliseconds from now. */
function timer($: Engine, ms: number): Promise<void> {
  return new Promise((resolve) => void $.clock.after(ms, resolve));
}

function noticeWork<T>(state: State, work: () => Promise<T>): Promise<T> {
  const result = state.noticeQueue.then(work);
  state.noticeQueue = result.catch(() => undefined);
  return result;
}

async function boardBatch($: Engine, state: State, changed?: string) {
  const directory = (await dispatcherPool($, state.pool))?.notices;
  if (directory === undefined || (changed !== undefined && !changed.startsWith(`${directory}/`))) return undefined;
  return noticeWork(state, async () => {
    const now = await $.clock.now();
    const batch = await scanNotices($, state.notices, directory, now);
    if (batch.dueAt !== state.scheduled) {
      state.scheduled = batch.dueAt;
      if (batch.dueAt !== undefined && batch.dueAt > now) {
        const deadline = batch.dueAt;
        $.clock.after(deadline - now, () => {
          if (state.scheduled === deadline) void atDeadline($, state, deadline);
        });
      }
    }
    return { ...batch, directory, ready: batch.dueAt !== undefined && batch.dueAt <= now };
  });
}

type Batch = NonNullable<Awaited<ReturnType<typeof boardBatch>>>;

function mayReport(state: State): boolean {
  return !state.isTurnRunning && state.request === undefined && !state.reporting;
}

async function submitBoard($: Engine, state: State, batch: Batch): Promise<void> {
  state.reporting = true;
  try {
    const answer = await $.prompt.submit({ text: taskReportText(batch.pending) });
    if (answer.drop === undefined) await noticeWork(state, () => markReported($, state.notices, batch.directory, batch.pending));
  } catch {
    // A refused prompt leaves the notices due at the next look.
  } finally { state.reporting = false; }
}

async function atDeadline($: Engine, state: State, deadline: number): Promise<void> {
  // The minute look owns a coincident deadline, including while it is still gathering pool lines.
  if (state.looking || (state.lastLook !== undefined && deadline <= state.lastLook) || (state.nextLook !== undefined && deadline >= state.nextLook)) return;
  const batch = await boardBatch($, state);
  if (batch?.ready && !state.looking && mayReport(state)) await submitBoard($, state, batch);
}

/**
 * A look (claude-session-pool-plugin::REQ-004). What is due is reported at a look at which no turn runs, no compaction is
 * held or running (its request stands until it has run) and no report is waiting for its answer
 * (claude-session-pool-plugin::REQ-005/AC-02); it counts as reported only when Claude Code takes the prompt
 * (claude-session-pool-plugin::REQ-005/AC-03). Of the pool monitor's report and the subagent watch's, due at one look, the
 * pool monitor's is made first, and the other at a later look.
 */
async function look($: Engine, state: State): Promise<void> {
  const acting = actingNow(state.monitor);
  const pool = lookAtPool($, state.pool);
  const { due, progressed } = await lookAtSubagents($, state.watch);
  await lookAtActivity($, state.activity, { subagentProgressed: progressed });
  const sight = await pool;
  const candidates = await judgePool($, state.monitor, sight, acting);
  // Session listing and transcript reads can both wait. Take the notice snapshot after them.
  const batch = await boardBatch($, state);
  const lines = candidates.filter(line => {
    if (!line.toldByNotice || !batch?.notices.some(line.toldByNotice)) return true;
    line.reported();
    return false;
  });
  if (!mayReport(state)) return;
  if (!lines.length && batch?.ready) return submitBoard($, state, batch);
  if (!lines.length && !due.length) return;
  state.reporting = true;
  try {
    if (lines.length > 0) {
      const answer = await $.prompt.submit({ text: monitorReport(lines) });
      if (answer.drop === undefined) for (const line of lines) line.reported();
    } else {
      const answer = await $.prompt.submit({ text: reportText(due) });
      if (answer.drop === undefined) for (const { seen } of due) seen.reported = true;
    }
  } catch {
    // Not taken: what was due stays due.
  } finally {
    state.reporting = false;
  }
}

/** When Claude Code loads the mod in an interactive session: the time, from which the monitor judges a stop (claude-session-pool-monitor::US-001/AC-07). */
async function loaded($: Engine, state: State): Promise<void> {
  try {
    state.monitor.loadedAt = await $.clock.now();
    state.nextLook = state.monitor.loadedAt + LOOK_MS;
  } catch {
    // Without the time of loading, no slot is judged as stopped.
  }
}

/** When Claude Code loads the mod in an interactive session: the activity record (claude-session-pool-plugin::REQ-008/AC-01). */
async function startActivity($: Engine, state: State): Promise<void> {
  await loadActivity($, state.activity);
  await writeActivity($, state.activity);
}

/**
 * A tool call runs from the moment Claude Code tells of it until its answer is given. One of the main conversation is the
 * session's own activity. A pool tool's call, from the main conversation or a subagent of it, has looks leave the slots it
 * acts on out of the reports while it runs (claude-session-pool-monitor, "A pool tool"), and has the entries of the slots
 * it names written anew once it has returned (claude-session-pool-monitor::REQ-004/AC-03).
 */
async function trackCall($: Engine, state: State, e: ToolCall, next: (e: ToolCall) => Promise<unknown>): Promise<unknown> {
  const call = e.agentId === undefined ? callStarted($, state.activity, e.tool) : undefined;
  const acted = slotsActedOn(e);
  actingStarts(state.monitor, acted);
  try {
    return await answerCall($, state, e, next);
  } finally {
    if (call !== undefined) callReturned($, state.activity, call);
    actingEnds(state.monitor, acted);
    const written = entriesWrittenAfter(e);
    if (written !== undefined) void recordPool($, state.pool, written === "every slot" ? undefined : written).then((sight) => seenAfterCall(state.monitor, sight));
  }
}

async function answerCall($: Engine, state: State, e: ToolCall, next: (e: ToolCall) => Promise<unknown>): Promise<unknown> {
  if (e.tool === USAGE_TOOL) return e.agentId === undefined ? contextUsage($) : { deny: USAGE_SUBAGENT_REFUSAL };
  if (e.tool !== TOOL || !state.isInteractive) return next(e);
  if (e.agentId !== undefined) return { deny: optionRefusal(state.floor) ?? SUBAGENT_REFUSAL };
  let sessionId: string;
  try {
    sessionId = await $.session.id();
  } catch {
    // Without the conversation's ID the mod could not tell a cleared conversation later: the server handles the call.
    return next(e);
  }
  let tokens: number | undefined;
  try {
    tokens = (await $.session.usage()).context.tokens;
  } catch {
    // A failed usage read leaves the count unknown.
  }
  const refusal = compactionRefusal(tokens, state.floor);
  if (refusal !== undefined) return { deny: refusal };
  // A request that stands is for this conversation again, or for one that was cleared since; either way this one takes its place.
  state.request = { sessionId };
  return { result: ANSWER };
}

/** The answer to a call to the mod's own tool: the figures Claude Code has at that moment. */
async function contextUsage($: Engine): Promise<{ result: string } | { deny: string }> {
  let context: ContextFigures;
  try {
    ({ context } = await $.session.usage());
  } catch (error) {
    return { deny: `The size of this session's context could not be read: ${messageOf(error)}` };
  }
  const { tokens, window, percent } = context;
  if (tokens === undefined || percent === undefined) return { deny: SIZE_NOT_KNOWN };
  return { result: `Context: ${tokens} input tokens of a ${window}-token window (${percent}%). ${USAGE_EXPLANATION}` };
}

export const register = (on: On, options?: Readonly<Record<string, unknown>>): void => {
  // Kept in this closure, so a reload of the mod starts it anew, with the options Claude Code loads it with then.
  const state: State = {
    floor: floorOf(options?.[FLOOR_OPTION]),
    isInteractive: false,
    isTurnRunning: false,
    lastTurn: undefined,
    request: undefined,
    due: 0,
    clearing: undefined,
    reporting: false,
    notices: newNotices(),
    noticeQueue: Promise.resolve(),
    scheduled: undefined,
    looking: 0,
    lastLook: undefined,
    nextLook: undefined,
    watch: new Map(),
    activity: newActivity(),
    pool: newPoolLook(),
    monitor: newMonitor(),
  };

  // claude-session-pool::US-005/AC-06. One hook to a tool: Claude Code matches the tool a matcher names to the exact name,
  // and one ending in "*" matched none of them; without breakPromptCache a resumed conversation's request left them out
  // (both measured on 2.1.327).
  for (const name of ["init", "open", "adopt", "assign", "status", "clear", "compact", "close", "recycle", "restore", "release", "task_create", "task_dispatch", "task_update", "task_status", "gate_put", "gate_answer", "board"]) {
    on("tool.describe", { tool: `mcp__plugin_cc-session-pool_pool__${name}` }, async ($, e, next) => ({
      ...(await next(e)),
      isDeferred: false,
      breakPromptCache: true,
    }));
  }

  on("classic.SessionStart", async ($, e, next) => {
    const answered = await next(e);
    const home = await $.env.get("HOME");
    if (home === undefined || home === "") return answered;
    const pool = await dispatcherPool($, state.pool);
    return { ...answered, watchPaths: [...(answered?.watchPaths ?? []), `${home}/${CLEAR_ORDERS}`, ...(pool ? [pool.notices] : [])] };
  });

  on("classic.FileChanged", async ($, e, next) => {
    if (state.isInteractive && /\/[0-9a-f]{12}\.json$/.test(e.file_path)) await boardBatch($, state, e.file_path);
    $.clock.after(0, () => void clearIfOrdered($, state, 0));
    return next(e);
  });

  on("session.start", async ($, e, next) => {
    state.isInteractive = e.isInteractive;
    if (e.isInteractive) {
      takePoolDirectory($, state.pool);
      void loaded($, state);
      $.clock.every(LOOK_MS, () => {
        state.looking++;
        void $.clock.now().then(now => { state.lastLook = now; state.nextLook = now + LOOK_MS; return look($, state); }).finally(() => { state.looking--; });
      });
      void startActivity($, state);
    }
    try {
      await $.tool.register(USAGE_SPEC);
    } catch (error) {
      // The session goes without context_usage; the start of the session and compact_self go on as without it.
      $.ui.log(`${REGISTRATION_REFUSED} ${messageOf(error)}`, { to: "debug" });
    }
    return next(e);
  });

  on("tool.call", ($, e, next) => (state.isInteractive ? trackCall($, state, e, next) : answerCall($, state, e, next)));

  on("turn.start", ($, e, next) => {
    if (e.agentId === undefined) {
      state.isTurnRunning = true;
      state.lastTurn = e.turnId;
      if (state.isInteractive) void turnStarted($, state.activity);
    }
    return next(e);
  });

  on("session.compact", ($, e, next) =>
    state.isInteractive && e.agentId === undefined && e.trigger !== "precompute" ? duringCompaction($, state.activity, () => next(e)) : next(e),
  );

  on("turn.complete", async ($, e, next) => {
    const answered = await next(e);
    if (e.agentId !== undefined) return answered;
    // Another plugin's hook under this one can hold the end of a turn until the next one is running.
    const nextRuns = state.lastTurn !== undefined && state.lastTurn !== e.turnId;
    state.isTurnRunning = nextRuns;
    const asked = state.request;
    if (asked !== undefined) {
      state.due += 1;
      // Before the end of the turn is recorded, so that no record in between says that none runs.
      if (e.reason === "answer") void compactAfterTurn($, state, asked, state.due);
      else state.request = undefined;
    }
    if (state.isInteractive) void turnEnded($, state.activity, nextRuns);
    $.clock.after(0, () => void clearIfOrdered($, state, 0));
    return answered;
  });
};

function notCompleted(reported: string): string {
  return `The compaction this session requested with compact_self did not complete: ${reasonOf(reported)}. Continue the work that was in progress, and do not call compact_self again in this turn.`;
}
