import { type LiveSession, type LookEntry, type Resolved, type RestoreJudgement, judgeRestore, resolveSlot, sessionNamed } from "../plugin/hooks/pool-rule.ts";
import { type HeldTask, type SlotAction, TaskBoard, boardPath } from "./board.ts";
import { type HibernationMark, readHibernationMark, removeHibernationMark } from "./hibernation.ts";
import { LookRecordStore } from "./look-records.ts";
import { terminalWorkerBypassEnabled } from "./plugin-options.ts";
import { canonical } from "./pool-directory.ts";
import type { Clock, Processes, SessionEntry, SessionLister, TabRef, Terminal, TranscriptMark, Transcripts } from "./ports.ts";
import { type Outcome, attempt, describeSession, messageOf } from "./report.ts";
import { RosterStore, type Slot } from "./roster.ts";
import { Refusal, checkEffort, checkModel, checkPermissionMode, checkSlotName, checkTaskName, checkTimeoutMinutes } from "./validate.ts";
import type { WakeState } from "./wake.ts";
import { readWorkerSettings, workerSettingsPath } from "./worker-settings.ts";

export type PoolDeps = {
  /** The pool directory: where the dispatcher session was started. */
  directory: string;
  /** The process ID of the dispatcher session, which no tool may act on. */
  dispatcherPid: number;
  /** The directory that holds the roster files of every pool, and the worker settings file. */
  rosterRoot: string;
  /** Absolute user settings path supplied by the Terminal dispatcher; never a project settings path. */
  terminalUserSettings?: string;
  sessions: SessionLister;
  terminal: Terminal;
  processes: Processes;
  transcripts: Transcripts;
  clock: Clock;
  /** Where the hook records show in which sessions the plugin's hooks run, and where clear orders are left. */
  wake: WakeState;
  /**
   * For a dispatcher session the desktop app started (claude-session-pool::REQ-010): its session name, which keys its
   * roster and qualifies its slots' session names, and the arguments that end the command of every session it opens.
   */
  app?: { sessionName: string; workerArguments: () => string[] };
  /** The path of the desktop app's board socket, where the attached session has one (task-board, "Board messages"). */
  boardSocket?: string;
};

/** What the server calls the window that hosts a worker session and the tab in it, for each kind of pool. */
const HOSTS = {
  terminal: { window: "Terminal window", tab: "Terminal tab" },
  tmux: { window: "tmux session", tab: "tmux pane" },
};

export const LIMITS = {
  pollMs: 1000,
  compactPollMs: 2000,
  idleBeforeTypingMs: 60_000,
  openReadyMs: 60_000,
  clearConfirmMs: 30_000,
  compactStartMs: 20_000,
  compactRecordAfterIdleMs: 10_000,
  compactDefaultMinutes: 30,
  exitMs: 15_000,
  windowEmptyMs: 10_000,
};

/** What a wait saw on one poll: the slot's state, or nothing because the sessions could not be listed. */
type Observed = Resolved | { state: "unknown"; error: string };

/** The model, effort and permission mode supplied or recorded for a session. */
type StartedWith = { model?: string; effort?: string; permissionMode?: string };
type OpenArgs = { name: string } & StartedWith;
type RestoreArgs = { names?: string[] } & StartedWith;

/** Why `restore` does not act on a slot: its judgement's verdict (claude-session-pool::US-008/AC-04), or that the conversation's transcript cannot be found. */
export type RestoreRefusalReason = Exclude<RestoreJudgement["verdict"], "restore"> | "no transcript";

/**
 * How `restore` would judge a slot of the roster now (claude-session-pool::US-008/AC-04), from which the desktop app gives
 * an offline worker its reason (session-workspace::US-003/AC-09).
 */
export type SlotJudgement = {
  name: string;
  /** The session name the slot's session answers to. */
  sessionName: string;
  verdict: RestoreJudgement["verdict"];
  /** The conversation the look record names for the slot, where it has an entry for it. */
  sessionId?: string;
  /** For a slot `restore` would resume: whether the transcript of that conversation can be found. */
  transcript?: boolean;
};

/** What `restore` did with one slot (claude-session-pool::US-008). */
export type SlotRestore = {
  name: string;
  /**
   * `named` for a slot that `restore` without names names only (claude-session-pool::US-008/AC-03); otherwise whether it
   * brought the slot's conversation back.
   */
  outcome: "restored" | "not restored" | "named";
  /** What the tool's result says of the slot after its name. */
  text: string;
  /** Why it did not act on the slot, where it judged so. */
  refusal?: RestoreRefusalReason;
};

/** Takes the step of a call that acts on a slot, together with what it changes on the task board, and returns what the step returned. */
type SlotStep = <T>(step: () => T | Promise<T>) => Promise<T>;

/** Takes the step of a call that changes nothing on the task board. */
const stepAlone: SlotStep = async (step) => step();

/** What a call that starts a slot's session does: starts one while the slot has none, or ends the one it has first. */
type SlotWork = "starts" | "replaces";

/** What a call starts in a slot, settled in the call's turn. */
type Start = {
  argv: string[];
  startedWith: StartedWith;
  /** Whether the slot stays in the roster when the session is not idle in time. */
  keepsSlot: boolean;
  /**
   * The session ID of the conversation it resumes, if it resumes one: only a session with that ID is the one started
   * (claude-session-pool::US-008/AC-01), and one with another ID answering to the name is neither waited for nor recorded.
   */
  resumes?: string;
};

/**
 * A slot that `restore` takes in its turn, with the reason it only names the slot where it does; a hibernated slot is
 * named with no reason of claude-session-pool::US-008/AC-04 (session-workspace-idle-stop::REQ-002/AC-03).
 */
type Turn = { name: string; named?: { text: string; reason?: RestoreRefusalReason } };

/** A refusal of `restore` to act on a slot, with its reason. */
class RestoreRefusal extends Refusal {
  readonly reason: RestoreRefusalReason;

  constructor(message: string, reason: RestoreRefusalReason) {
    super(message);
    this.reason = reason;
  }
}

/** The slots registered for one directory, and the operations a dispatcher session performs on them. */
export class Pool {
  private readonly deps: PoolDeps;
  private readonly directory: string;
  private readonly roster: RosterStore;
  /** The pool's task board (docs/specs/task-board.md). */
  readonly board: TaskBoard;
  private readonly lookRecords: LookRecordStore;
  private readonly workerSettings: string;
  private readonly host: { window: string; tab: string };
  /** The slots whose session a call starts or replaces, each from the beginning of that call until it is done with the slot. */
  private readonly atWork = new Map<string, SlotWork>();
  /** The hibernated slots that a dispatch is bringing back at this moment. */
  private readonly bringingBack = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: PoolDeps) {
    this.deps = deps;
    this.directory = canonical(deps.directory);
    this.roster = new RosterStore(deps.rosterRoot, this.directory, deps.app?.sessionName);
    this.board = new TaskBoard(boardPath(deps.rosterRoot, this.directory, deps.app?.sessionName), this.directory, deps.app?.sessionName, deps.boardSocket);
    this.lookRecords = new LookRecordStore(deps.rosterRoot, this.directory, deps.app?.sessionName);
    this.workerSettings = workerSettingsPath(deps.rosterRoot);
    this.host = deps.app === undefined ? HOSTS.terminal : HOSTS.tmux;
  }

  /** Whether the desktop app started the dispatcher session (claude-session-pool::REQ-010). */
  get startedByApp(): boolean {
    return this.deps.app !== undefined;
  }

  /** The session name of the dispatcher session, where the desktop app started it. */
  get appSessionName(): string | undefined {
    return this.deps.app?.sessionName;
  }

  async open(args: OpenArgs): Promise<Outcome> {
    return (await this.openNamed(args)).outcome;
  }

  /**
   * The outcome of `open`, and whether it opened the session: a board that cannot be used makes the outcome an error all
   * the same. `claimed`: the caller has the slot to itself already.
   */
  private async openNamed(args: OpenArgs, claimed = false): Promise<{ outcome: Outcome; opened: boolean }> {
    let opened = false;
    // The board has no word of its own for `open` (task-board, "Board file").
    const outcome = await this.slotOperation(args.name, "recycle", async (change) => {
      if (!claimed) this.claim(args.name, "starts");
      try {
        const text = await this.openSlot(args, change);
        opened = true;
        return text;
      } finally {
        this.atWork.delete(args.name);
      }
    });
    return { outcome, opened };
  }

  async init(args: { names: string[] } & StartedWith): Promise<Outcome> {
    if (args.names.length === 0) return { ok: false, text: "init needs at least one slot name." };
    const lines: string[] = [];
    let ok = true;
    // All the names at once: what is dispatched to a later one meanwhile would be taken from it again in its turn.
    const claimed = new Set(args.names.filter((name) => !this.atWork.has(name)));
    for (const name of claimed) this.atWork.set(name, "starts");
    try {
      for (const name of args.names) {
        const { outcome, opened } = await this.openNamed({ name, model: args.model, effort: args.effort, permissionMode: args.permissionMode }, claimed.delete(name));
        ok &&= outcome.ok;
        lines.push(`${name}: ${opened ? "opened" : "failed"}. ${outcome.text}`);
      }
    } finally {
      for (const name of claimed) this.atWork.delete(name);
    }
    return { ok, text: lines.join("\n") };
  }

  /** Gives the slot `name` to the call that does `work` in it, until that call deletes it from `atWork`; refuses while another has it. */
  private claim(name: string, work: SlotWork): void {
    if (this.atWork.has(name)) throw new Refusal(`Another call is already opening "${name}"; nothing was opened.`);
    this.atWork.set(name, work);
  }

  adopt(args: { name: string }): Promise<Outcome> {
    return attempt(() => this.adoptSlot(args.name));
  }

  status(): Promise<Outcome> {
    return attempt(async () => {
      const slots = this.roster.read();
      if (slots.length === 0) return "The roster has no slots.";
      const sessions = await this.deps.sessions.list();
      const looked = this.lookRecords.entries();
      const stateOf = ({ name }: Slot): string => {
        const resolved = this.resolveIn(sessions, name);
        if (resolved.state !== "gone") return `${name}: ${this.describeResolved(resolved)}`;
        // session-workspace-idle-stop::REQ-003/AC-02, claude-session-pool::US-005/AC-04
        const mark = this.hibernation(name);
        const entry = looked.get(name);
        const hibernated = mark === undefined ? "" : `, hibernated at ${mark.hibernatedAt}`;
        return `${name}: gone${hibernated}${entry === undefined ? "" : `, ${describeLastSeen(entry)}`}`;
      };
      // claude-session-pool::US-005/AC-07
      let held: ReturnType<TaskBoard["held"]>;
      try {
        held = this.board.held();
      } catch (error) {
        return [...slots.map(stateOf), `Which task each slot holds is not known: ${messageOf(error)}`].join("\n");
      }
      return slots.map((slot) => `${stateOf(slot)}; ${describeHeld(held.get(slot.name))}`).join("\n");
    });
  }

  /** Keep each call's board error until its normal pool result (or failure) is known. */
  private async slotOperation(name: string, action: SlotAction, run: (change: SlotStep) => Promise<string>): Promise<Outcome> {
    let boardFailure: string | undefined;
    const outcome = await attempt(() => run(step => this.board.changeSlot(name, action, step, error => {
      boardFailure = `Any dispatch on ${name} could not be ended: ${messageOf(error)}`;
    })));
    return boardFailure === undefined ? outcome : { ok: false, text: `${outcome.text} ${boardFailure}` };
  }

  clear(args: { name: string }): Promise<Outcome> {
    return this.slotOperation(args.name, "clear", async change => this.afterNewConversation(args.name, await this.clearSlot(args.name, change)));
  }

  /**
   * Records the task name `task` for the slot `name` of a dispatcher session the desktop app started, and sends its
   * session nothing (session-workspace::REQ-002/AC-04).
   */
  assign(args: { name: string; task: string }): Promise<Outcome> {
    return attempt(async () => {
      if (!this.startedByApp) throw new Refusal("assign names the work of a dispatcher session the desktop app started; nothing was recorded.");
      checkSlotName(args.name);
      const task = checkTaskName(args.task, args.name);
      // Any slot of the roster, also one whose session has ended (session-workspace::REQ-002/AC-04).
      await this.updateRoster((slots) => {
        if (!slots.some((slot) => slot.name === args.name)) throw new Refusal(`"${args.name}" is not a slot in this pool's roster; nothing was done.`);
        return slots.map((slot) => (slot.name === args.name ? { ...slot, task } : slot));
      });
      return `Recorded the task name "${task}" for "${args.name}"; nothing was sent to its session.`;
    });
  }

  writeBoard(operation: () => string): Promise<Outcome> {
    return attempt(() => this.exclusive(operation));
  }

  dispatch(args: { task: number; slot: string }): Promise<Outcome> {
    return attempt(async () => {
      const broughtBack = await this.bringBackToDispatch(args.task, args.slot);
      if (broughtBack === undefined) return this.dispatchNow(args);
      try {
        return `${broughtBack}\n${await this.dispatchNow(args)}`;
      } catch (error) {
        // task-conversation::REQ-004/AC-03: the worker stays back whatever stopped the dispatch, and the refusal says so.
        throw new Refusal(`${broughtBack}\n${messageOf(error)}`);
      }
    });
  }

  private dispatchNow(args: { task: number; slot: string }): Promise<string> {
    return this.exclusive(async () => {
      checkSlotName(args.slot);
      if (!this.roster.read().some(({ name }) => name === args.slot)) throw new Refusal(`"${args.slot}" is not a slot in this pool's roster. Nothing was changed.`);
      // Listed in the call's turn, so that no other call starts or ends a session between the listing and the record of it.
      const seen = await this.observe(args.slot);
      this.refuseBesideStart(args, seen);
      const dispatch = this.board.dispatch(args.task, args.slot, seen.state === "live" ? seen.session.sessionId : undefined);
      const failures = dispatch.cleanupFailure ? [dispatch.cleanupFailure] : [];
      if (this.startedByApp) {
        try { this.roster.write(this.roster.read().map((slot) => slot.name === args.slot ? { ...slot, task: dispatch.taskName } : slot)); }
        catch (error) { failures.push(`The dispatch stands, but its task name could not be recorded: ${messageOf(error)}`); }
      }
      if (failures.length) throw new Refusal(`${dispatch.text} ${failures.join(" ")}`);
      return dispatch.text;
    });
  }

  /**
   * task-conversation::REQ-004/AC-04: refuses a dispatch while another call starts or replaces the slot's session, as the
   * step of that call would take the task from the slot again. One that only starts a session does nothing to a slot that
   * has one, as `seen` says of it, and refuses in its own turn.
   */
  private refuseBesideStart({ task, slot }: { task: number; slot: string }, seen: Observed): void {
    const work = this.atWork.get(slot);
    if (work === undefined || (work === "starts" && (seen.state === "live" || seen.state === "ambiguous"))) return;
    throw new Refusal(`Another call is at work on the slot "${slot}": it is ${work === "starts" ? "starting" : "replacing"} the slot's session. Task #${task} was not dispatched, and nothing was changed on the board.`);
  }

  /**
   * Brings back the hibernated slot `slot` before the task `task` is dispatched to it (session-workspace-idle-stop::US-004):
   * once the board would take the dispatch, as `restore` brings it back, or with a new conversation where it had none
   * (session-workspace-idle-stop::US-001/AC-06). Says what it did; does nothing for a slot that is not hibernated. Refuses,
   * starting nothing, a dispatch the board would refuse, and a dispatch for a slot that another call is bringing back or
   * at work on (task-conversation::REQ-004/AC-04); refuses with the reason when the slot cannot be brought back. The board
   * is not changed in any of these.
   */
  private async bringBackToDispatch(task: number, slot: string): Promise<string | undefined> {
    checkSlotName(slot);
    // The mark is removed as the worker is started, so a second dispatch meanwhile would find none and dispatch at once.
    if (this.bringingBack.has(slot)) {
      throw new Refusal(`Another call is bringing back the hibernated slot "${slot}", so task #${task} was not dispatched and nothing was changed on the board.`);
    }
    // At once, without waiting for this call's turn.
    if (this.atWork.has(slot)) this.refuseBesideStart({ task, slot }, await this.observe(slot));
    const mark = this.hibernation(slot);
    if (mark === undefined || !this.roster.read().some(({ name }) => name === slot)) return undefined;
    this.bringingBack.add(slot);
    try {
      // A slot that runs under its name is not hibernated (session-workspace-idle-stop::US-001/AC-05).
      if ((await this.resolve(slot)).state !== "gone") return undefined;
      this.board.checkDispatch(task, slot);
      try {
        return await this.bringBack(slot);
      } catch (error) {
        throw new Refusal(
          `The slot "${slot}" is hibernated and could not be brought back, so task #${task} was not dispatched and nothing was changed on the board: ${messageOf(error)}`,
        );
      }
    } finally {
      this.bringingBack.delete(slot);
    }
  }

  private async bringBack(name: string): Promise<string> {
    const slot = this.requireSlot(name);
    const judgement = judgeRestore(slot, await this.deps.sessions.list(), this.directory, canonical, this.lookRecords.read(), this.sessionNameOf(name));
    // session-workspace-idle-stop::US-001/AC-06: a conversation without work, or whose transcript holds no prompt or response, is none.
    const none = judgement.verdict === "no work" || (judgement.verdict === "restore" && this.deps.transcripts.conversation(judgement.entry.sessionId) === "none");
    if (none) {
      this.claim(name, "starts");
      try {
        return `The slot "${name}" was hibernated without a conversation and was started anew. ${await this.openSlot({ name }, stepAlone)}`;
      } finally {
        this.atWork.delete(name);
      }
    }
    return `The slot "${name}" was hibernated and was brought back. ${await this.restoreSlot(name, {})}`;
  }

  /**
   * The hibernation mark of the slot `name` of a dispatcher session the desktop app started; none where it has none, or
   * one that cannot be read or is not in its form (docs/specs/session-workspace-idle-stop.md, "Failure modes and
   * boundaries"). A slot is hibernated while it is `gone` and has a mark.
   */
  private hibernation(name: string): HibernationMark | undefined {
    if (this.deps.app === undefined) return undefined;
    const mark = readHibernationMark(this.deps.rosterRoot, this.directory, this.sessionNameOf(name));
    return mark === "unusable" ? undefined : mark;
  }

  compact(args: { name: string; timeoutMinutes?: number }): Promise<Outcome> {
    return attempt(() => this.compactSlot(args.name, args.timeoutMinutes ?? LIMITS.compactDefaultMinutes));
  }

  close(args: { name: string; force?: boolean }): Promise<Outcome> {
    return this.slotOperation(args.name, "close", change => this.closeSlot(args.name, args.force ?? false, false, change));
  }

  recycle(args: OpenArgs & { force?: boolean }): Promise<Outcome> {
    return this.slotOperation(args.name, "recycle", async change => {
      checkSlotName(args.name);
      const startWith = this.startValues(args);
      this.claim(args.name, "replaces");
      try {
        const closed = await this.afterNewConversation(args.name, await this.closeSlot(args.name, args.force ?? false, true, change));
        try {
          // The close step has taken from the slot what it held.
          return `${closed}\n${await this.openSlot(args, stepAlone, startWith)}`;
        } catch (error) {
          const state = this.describeObserved(await this.observe(args.name));
          throw new Refusal(
            `${closed}\nNo new session was confirmed: ${messageOf(error)}\nThe slot "${args.name}" stays in the roster and is now ${state}.`,
          );
        }
      } finally {
        this.atWork.delete(args.name);
      }
    });
  }

  /** claude-session-pool::US-008. */
  async restore(args: RestoreArgs): Promise<Outcome> {
    const lines: string[] = [];
    let ok = true;
    try {
      for await (const { name, outcome, text } of this.restoreSlots(args)) {
        ok &&= outcome !== "not restored";
        lines.push(`${name}: ${outcome === "restored" ? "restored" : "not restored"}. ${text}`);
      }
    } catch (error) {
      return { ok: false, text: messageOf(error) };
    }
    if (lines.length === 0) return { ok: true, text: "No slot of the roster is gone; nothing was restored." };
    return { ok, text: lines.join("\n") };
  }

  /**
   * What `restore` does, slot by slot: each name in turn, or without names each gone slot of the roster in its order,
   * given as soon as it is done with. Throws, before any slot, when it acts on none.
   */
  async *restoreSlots(args: RestoreArgs): AsyncGenerator<SlotRestore> {
    if (args.names !== undefined && args.names.length === 0) throw new Refusal("names lists no slot; nothing was restored.");
    checkGiven(args);
    const turns: Turn[] = args.names === undefined ? await this.restoreCandidates() : args.names.map((name) => ({ name }));
    for (const { name, named } of turns) {
      if (named !== undefined) {
        const only: SlotRestore = { name, outcome: "named", text: named.text };
        if (named.reason !== undefined) only.refusal = named.reason;
        yield only;
        continue;
      }
      let done: SlotRestore;
      try {
        done = { name, outcome: "restored", text: await this.restoreSlot(name, args) };
      } catch (error) {
        done = { name, outcome: "not restored", text: messageOf(error) };
        if (error instanceof RestoreRefusal) done.refusal = error.reason;
      }
      yield done;
    }
  }

  /** How `restore` would judge each slot of the roster now, in the roster's order. */
  async judge(): Promise<SlotJudgement[]> {
    const slots = this.roster.read();
    const sessions = await this.deps.sessions.list();
    const look = this.lookRecords.read();
    return slots.map((slot) => {
      const sessionName = this.sessionNameOf(slot.name);
      const judgement = judgeRestore(slot, sessions, this.directory, canonical, look, sessionName);
      const judged: SlotJudgement = { name: slot.name, sessionName, verdict: judgement.verdict };
      if ("entry" in judgement) judged.sessionId = judgement.entry.sessionId;
      if (judgement.verdict === "restore") judged.transcript = this.deps.transcripts.mark(judgement.entry.sessionId) !== undefined;
      return judged;
    });
  }

  /**
   * The `gone` slots of the roster, in its order, for a `restore` without names (claude-session-pool::US-008/AC-03). A
   * slot whose entry gives no conversation with work in it is only named, with the reason.
   */
  private async restoreCandidates(): Promise<Turn[]> {
    const slots = this.roster.read();
    const sessions = await this.deps.sessions.list();
    const look = this.lookRecords.read();
    return slots.flatMap((slot) => {
      const judgement = judgeRestore(slot, sessions, this.directory, canonical, look, this.sessionNameOf(slot.name));
      if (judgement.verdict === "not gone") return [];
      // session-workspace-idle-stop::REQ-002/AC-03
      const mark = this.hibernation(slot.name);
      if (mark !== undefined) {
        const text = `The slot "${slot.name}" is hibernated, since ${mark.hibernatedAt}; restore without names leaves it alone. Name it to bring it back; task_dispatch to it brings it back too.`;
        return [{ name: slot.name, named: { text } }];
      }
      if (judgement.verdict !== "no entry" && judgement.verdict !== "no work" && judgement.verdict !== "ended by recycle") return [{ name: slot.name }];
      return [{ name: slot.name, named: { text: this.describeRefusal(slot.name, judgement), reason: judgement.verdict } }];
    });
  }

  private async restoreSlot(name: string, args: RestoreArgs): Promise<string> {
    checkSlotName(name);
    this.requireSlot(name);
    this.claim(name, "starts");
    try {
      const { session, start } = await this.launch(name, () => this.settleRestore(name, args), false, stepAlone);
      const { model, effort, permissionMode } = start.startedWith;
      const passed = [
        model === undefined ? "no --model" : `--model ${model}`,
        permissionMode === undefined ? "no --permission-mode" : `--permission-mode ${permissionMode}`,
        effort === undefined ? "no --effort" : effort === "auto" ? "the effort auto (no --effort)" : `--effort ${effort}`,
      ];
      const own = model === undefined || effort === undefined || permissionMode === undefined ? " Claude Code chose what was not passed." : "";
      return `Session ${session.sessionId} is idle in a new window${this.answersTo(name)}; the look record last saw it ${start.entry.state} at ${start.entry.seenAt}. Passed ${passed[0]}, ${passed[1]} and ${passed[2]}.${own}`;
    } finally {
      this.atWork.delete(name);
    }
  }

  /** What `restore` starts in the slot `name`, or its refusal (claude-session-pool::US-008/AC-02, claude-session-pool::US-008/AC-04), as the slot is now. */
  private async settleRestore(name: string, args: RestoreArgs): Promise<Start & { entry: LookEntry }> {
    const slot = this.requireSlot(name);
    const judgement = judgeRestore(slot, await this.deps.sessions.list(), this.directory, canonical, this.lookRecords.read(), this.sessionNameOf(name));
    if (judgement.verdict !== "restore") throw new RestoreRefusal(this.describeRefusal(name, judgement), judgement.verdict);
    const { entry } = judgement;
    if (!this.deps.transcripts.mark(entry.sessionId)) {
      throw new RestoreRefusal(
        `The transcript of session ${entry.sessionId}, which the look record names for "${name}", cannot be found; nothing was opened.`,
        "no transcript",
      );
    }
    const startedWith: StartedWith = {
      model: args.model ?? slot.model,
      effort: args.effort ?? slot.effort,
      permissionMode: args.permissionMode ?? slot.permissionMode,
    };
    try {
      checkGiven(startedWith);
    } catch (error) {
      throw new Refusal(
        `The roster records for "${name}" a value that may not be passed: ${messageOf(error)} Nothing was opened; pass model, effort and permissionMode to start it with others.`,
      );
    }
    const argv = ["claude", "-n", this.sessionNameOf(name), "--resume", entry.sessionId];
    if (startedWith.model !== undefined) argv.push("--model", startedWith.model);
    if (startedWith.permissionMode !== undefined) argv.push("--permission-mode", startedWith.permissionMode);
    argv.push(...effortArguments(startedWith.effort), ...this.workerArguments());
    return { argv, startedWith, keepsSlot: true, resumes: entry.sessionId, entry };
  }

  /** Why `restore` does not act on the slot `name` (claude-session-pool::US-008/AC-04). */
  private describeRefusal(name: string, judgement: Exclude<RestoreJudgement, { verdict: "restore" }>): string {
    const anew = `open starts a new session under the name.`;
    switch (judgement.verdict) {
      case "not gone":
        return `The slot "${name}" is ${this.describeResolved(judgement.resolved)}, not gone; nothing was opened.`;
      case "name taken":
        return nameTaken(this.sessionNameOf(name), judgement.session);
      case "no look record":
        return `The pool has no look record (${this.lookRecords.path}), so nothing says which conversation "${name}" had; nothing was opened.`;
      case "no entry":
        return `The look record has no entry for "${name}"; nothing was opened.`;
      case "no work":
        return `The look record says that the conversation of "${name}" (session ${judgement.entry.sessionId}) had no work in it; nothing was opened. ${anew}`;
      case "ended by recycle":
        return `Session ${judgement.entry.sessionId}, which the look record names for "${name}", is the one recycle ended for it; nothing was opened. ${anew}`;
      case "conversation held": {
        const { pid, name: holder, cwd } = judgement.session;
        const called = holder === undefined ? "with no name" : `named "${holder}"`;
        return `Session ${judgement.entry.sessionId}, which the look record names for "${name}", is already held by a live session (pid ${pid}, ${called}, in ${cwd}); nothing was opened.`;
      }
    }
  }

  release(args: { name: string }): Promise<Outcome> {
    return this.slotOperation(args.name, "release", async change => {
      checkSlotName(args.name);
      this.requireSlot(args.name);
      await this.exclusive(() => change(() => this.dropRosterSlot(args.name)));
      return `Released "${args.name}": it was removed from the roster. Its session was not touched.`;
    });
  }

  /** Opens a session for the slot, which the caller has claimed; `recycleValues` are those of `recycle`, whose close step has ended the slot's last one. */
  private async openSlot(args: OpenArgs, change: SlotStep, recycleValues?: Required<StartedWith>): Promise<string> {
    const { name } = args;
    checkSlotName(name);
    const recycling = recycleValues !== undefined;
    const { model, effort, permissionMode } = recycleValues ?? this.startValues(args);
    const sessionName = this.sessionNameOf(name);
    const slash = model.indexOf("/");
    const useBypass = !this.startedByApp && args.permissionMode === undefined && permissionMode === "auto" &&
      slash > 0 && slash < model.length - 1 && terminalWorkerBypassEnabled(this.deps.terminalUserSettings);
    const argv = ["claude", "-n", sessionName, "--model", model, "--permission-mode", useBypass ? "bypassPermissions" : permissionMode, ...effortArguments(effort), ...this.workerArguments()];
    const settle = async (): Promise<Start> => {
      // claude-session-pool::US-001/AC-05
      const taken = sessionNamed(await this.deps.sessions.list(), sessionName);
      if (taken) throw new Refusal(nameTaken(sessionName, taken));
      // A name that is already a slot stays in the roster whatever happens next.
      return { argv, startedWith: { model, effort, permissionMode }, keepsSlot: recycling || this.roster.read().some((slot) => slot.name === name) };
    };
    const { session } = await this.launch(name, settle, recycling, change);
    return `Opened "${name}"${this.answersTo(name)}: idle, session ${session.sessionId}.`;
  }

  /**
   * The values resolved before any launch-only permission substitution: each value that `args` gives, and otherwise that of the
   * worker settings (claude-session-pool::US-001/AC-02). The worker settings file is read only when an argument is
   * missing.
   */
  private startValues(args: StartedWith): Required<StartedWith> {
    checkGiven(args);
    const { model, effort, permissionMode } = args;
    if (model !== undefined && effort !== undefined && permissionMode !== undefined) return { model, effort, permissionMode };
    const settings = readWorkerSettings(this.workerSettings);
    return { model: model ?? settings.model, effort: effort ?? settings.effort, permissionMode: permissionMode ?? settings.permissionMode };
  }

  /**
   * Opens a new window for the slot `name` that runs what `settle` gives, waits until its session is idle and records its
   * restore options in the roster. `settle` judges the slot, and refuses, in the call's turn: another call's step before it
   * can take up to 15 seconds, and meanwhile a worker can come back, which is then to keep its session and its task.
   * `change` takes the opening of the window as the call's step.
   */
  private async launch<S extends Start>(name: string, settle: () => Promise<S>, recycling: boolean, change: SlotStep): Promise<{ session: LiveSession; start: S }> {
    const { start, windowId } = await this.exclusive(async () => {
      const start = await settle();
      const { windowId } = await change(() => {
        if (this.deps.app !== undefined) {
          // session-workspace-idle-stop::US-001/AC-05: a session started under the slot's name is no longer hibernated.
          try {
            removeHibernationMark(this.deps.rosterRoot, this.directory, this.sessionNameOf(name));
          } catch (error) {
            throw new Refusal(`The hibernation mark of "${name}" could not be removed, so nothing was opened: ${messageOf(error)}`);
          }
        }
        return this.deps.terminal.open({ directory: this.directory, argv: start.argv, slot: name });
      });
      return { start, windowId };
    });
    const { startedWith, keepsSlot, resumes } = start;
    const deadline = this.deps.clock.now() + LIMITS.openReadyMs;
    const started = (session: LiveSession) => resumes === undefined || session.sessionId === resumes;
    let seen: Observed;
    for (;;) {
      seen = await this.observe(name);
      if (seen.state === "live" && seen.session.status === "idle" && started(seen.session)) {
        await this.recordOpened(name, seen.session.pid, startedWith, resumes !== undefined);
        return { session: seen.session, start };
      }
      if (this.deps.clock.now() >= deadline) break;
      await this.deps.clock.sleep(LIMITS.pollMs);
    }
    const other = seen.state === "live" && !started(seen.session) ? seen.session : undefined;
    // A slot that stays in the roster must record the session just opened for it, or forget the one it recorded.
    if (keepsSlot) await this.recordOpened(name, seen.state === "live" && !other ? seen.session.pid : undefined, startedWith, resumes !== undefined);
    const visible = await this.deps.terminal
      .lastLines(windowId)
      .catch((error: unknown) => `(the window's contents could not be read: ${messageOf(error)})`);
    const kept = recycling
      ? "Its window was left open."
      : keepsSlot
        ? `Its window was left open. "${name}" stays in the roster.`
        : `Its window was left open and "${name}" was not added to the roster.`;
    const listing = seen.state === "unknown" ? ` The sessions could not be listed: ${seen.error}` : "";
    const notResumed = !other
      ? ""
      : other.sessionId === undefined
        ? ` A session that the listing gives no session ID answers to "${name}", so it is not confirmed that it resumed session ${resumes}, which the look record names.`
        : ` Session ${other.sessionId} answers to "${name}", not session ${resumes}, which the look record names; the conversation was not resumed.`;
    throw new Refusal(
      `A window was opened for "${name}", but its session was not idle after ${LIMITS.openReadyMs / 1000} seconds. ${kept}${notResumed}${listing} The window shows:\n${quoted(visible)}`,
    );
  }

  private async adoptSlot(name: string): Promise<string> {
    checkSlotName(name);
    // session-workspace::REQ-002/AC-02
    if (this.startedByApp) throw new Refusal(`A dispatcher session the desktop app started adopts no session; "${name}" was not adopted.`);
    if (this.roster.read().some((slot) => slot.name === name)) return `"${name}" is already a slot; nothing changed.`;
    const named = (await this.deps.sessions.list()).filter(
      (session): session is LiveSession => session.kind === "interactive" && session.pid !== undefined && session.name === name,
    );
    const here = named.filter((session) => canonical(session.cwd) === this.directory);
    if (here.length === 0) {
      throw new Refusal(
        named[0]
          ? `The session named "${name}" runs in ${named[0].cwd}, not in this pool's directory ${this.directory}; it was not adopted.`
          : `No live interactive session answers to "${name}"; nothing was adopted.`,
      );
    }
    if (here.length > 1) {
      throw new Refusal(`${here.length} sessions in this pool's directory answer to "${name}"; none was adopted.`);
    }
    const session = here[0]!;
    if (session.pid === this.deps.dispatcherPid) {
      throw new Refusal(`"${name}" is the dispatcher session itself and cannot be a slot.`);
    }
    if (!(await this.findTab(session.pid))) {
      throw new Refusal(`The session "${name}" (pid ${session.pid}) does not run in a Terminal window; it was not adopted.`);
    }
    await this.updateRoster((slots) => (slots.some((slot) => slot.name === name) ? slots : [...slots, { name, origin: "adopted" }]));
    return `Adopted "${name}": ${describeSession(session)}, session ${session.sessionId}.`;
  }

  private async clearSlot(name: string, change: SlotStep): Promise<string> {
    const before = await this.awaitIdle(name, "nothing was typed or written");
    // A hook record for the session's present session ID shows that the plugin's hooks run in it. The plugin loads its mod
    // with its hooks, but nothing shows that the mod runs: an order that nothing acts on is reported as not confirmed.
    if (before.sessionId !== undefined && this.deps.wake.hookRecord(before.pid)?.sessionId === before.sessionId) {
      return this.clearByOrder(name, before, before.sessionId, change);
    }
    await this.typeIntoIdle(name, before, "/clear", undefined, change);
    const typed = `"/clear" was typed into the slot "${name}"`;
    const replacedBy = await this.confirmClear(name, before, typed, () => "The command was not typed again.");
    return `${replacedBy} Delivered by typing "/clear", because no hook record shows that the plugin's hooks run in this session.`;
  }

  /** Leaves a clear order for the mod in the idle session `before`, and waits for the session ID to change. */
  private async clearByOrder(name: string, before: LiveSession, sessionId: string, change: SlotStep): Promise<string> {
    await this.exclusive(() => change(() => this.deps.wake.writeClearOrder(sessionId, this.deps.clock.now())));
    let removal: string | undefined;
    const removeOrder = () =>
      (removal ??= ((): string => {
        try {
          this.deps.wake.removeClearOrder(sessionId);
          return "The order was removed.";
        } catch (error) {
          return `The order could not be removed (${messageOf(error)}); it applies to no session 60 seconds after it was written.`;
        }
      })());
    try {
      const replacedBy = await this.confirmClear(name, before, `A clear order was written for the slot "${name}"`, () => `${removeOrder()} Nothing was typed.`);
      return `${replacedBy} Delivered as a clear order; nothing was typed.`;
    } finally {
      removeOrder();
    }
  }

  /** Polls until the session ID of the slot `before` has changed, or says why that is not confirmed. */
  private async confirmClear(name: string, before: LiveSession, delivered: string, afterwards: () => string): Promise<string> {
    const deadline = this.deps.clock.now() + LIMITS.clearConfirmMs;
    for (;;) {
      await this.deps.clock.sleep(LIMITS.pollMs);
      const seen = await this.observe(name);
      if (seen.state === "live" && seen.session.pid === before.pid && seen.session.sessionId !== before.sessionId) {
        return `Cleared "${name}": session ${before.sessionId} was replaced by session ${seen.session.sessionId}.`;
      }
      if (this.sessionReplaced(seen, before)) {
        throw new Refusal(`${delivered}, and the slot is now ${this.describeReplaced(seen, before)}: not confirmed.`);
      }
      if (this.deps.clock.now() >= deadline) {
        const observed =
          seen.state === "unknown" ? `the sessions could not be listed (${seen.error})` : `its session ID was still ${before.sessionId}`;
        throw new Refusal(`${delivered}, but ${observed} after ${LIMITS.clearConfirmMs / 1000} seconds: not confirmed. ${afterwards()}`);
      }
    }
  }

  private async compactSlot(name: string, timeoutMinutes: number): Promise<string> {
    checkTimeoutMinutes(timeoutMinutes);
    let mark: TranscriptMark | undefined;
    const before = await this.typeInto(name, "/compact", (session) => {
      mark = session.sessionId === undefined ? undefined : this.deps.transcripts.mark(session.sessionId);
    });
    const typed = `"/compact" was typed into the slot "${name}"`;
    if (!mark) {
      throw new Refusal(
        `unconfirmed: ${typed}, but the transcript of session ${before.sessionId} could not be found or read, so the compaction cannot be confirmed.`,
      );
    }
    const typedAt = this.deps.clock.now();
    const deadline = typedAt + timeoutMinutes * 60_000;
    let sawBusy = false;
    let idleSince: number | undefined;
    for (;;) {
      await this.deps.clock.sleep(LIMITS.compactPollMs);
      if (this.deps.transcripts.compactedSince(mark)) {
        return `Compacted "${name}": the transcript of session ${before.sessionId} records a compaction that finished after the command was typed.`;
      }
      const now = this.deps.clock.now();
      const seen = await this.observe(name);
      if (this.sessionReplaced(seen, before)) {
        throw new Refusal(`unconfirmed: ${typed}, and the slot is now ${this.describeReplaced(seen, before)}.`);
      }
      if (seen.state !== "live") {
        // The state is not known on this poll, so neither early-return rule applies; only the time limit does.
      } else if (seen.session.status !== "idle") {
        sawBusy = true;
        idleSince = undefined;
      } else if (sawBusy) {
        idleSince ??= now;
        if (now - idleSince >= LIMITS.compactRecordAfterIdleMs) {
          throw new Refusal(
            `unconfirmed: ${typed}; the session became busy and returned to idle, and its transcript records no compaction ${LIMITS.compactRecordAfterIdleMs / 1000} seconds later.`,
          );
        }
      } else if (now - typedAt >= LIMITS.compactStartMs) {
        throw new Refusal(
          `unconfirmed: ${typed}, but the session had not become busy ${LIMITS.compactStartMs / 1000} seconds later, so the command seems to have had no effect.`,
        );
      }
      if (now >= deadline) {
        const listing = seen.state === "unknown" ? ` The sessions could not be listed: ${seen.error}` : "";
        throw new Refusal(
          `unconfirmed: ${typed}, and its transcript records no compaction after ${timeoutMinutes} minutes. The command was not typed again.${listing}`,
        );
      }
    }
  }

  private async closeSlot(name: string, force: boolean, keepSlot: boolean, change: SlotStep): Promise<string> {
    checkSlotName(name);
    // Judged now, so that a refusal does not wait for the call's turn, and again in its turn: another call's step before it
    // can take up to 15 seconds, and meanwhile the session can end, start a turn or come back.
    const before = await this.closable(name, force);
    const hostBefore = before.session && (await this.hostOf(before.slot, before.session));
    const closed = await this.exclusive(async () => {
      const { slot, session } = await this.closable(name, force);
      if (session === undefined) {
        await change(() => { if (!keepSlot) this.dropRosterSlot(name); });
        return undefined;
      }
      if (before.session === undefined) {
        throw new Refusal(`The slot "${name}" was gone and is now ${describeSession(session)}, session ${session.sessionId}: its session came back while this call waited its turn. Nothing was done.`);
      }
      const host = hostBefore && session.pid === before.session.pid ? hostBefore : await this.hostOf(slot, session);
      const ended = `Closed "${name}": its session (pid ${session.pid}) ended.`;
      await change(async () => {
        this.deps.processes.terminate(session.pid);
        const deadline = this.deps.clock.now() + LIMITS.exitMs;
        while (this.deps.processes.isAlive(session.pid)) {
          if (this.deps.clock.now() >= deadline) {
            throw new Refusal(
              `The session of the slot "${name}" (pid ${session.pid}) had not exited ${LIMITS.exitMs / 1000} seconds after it was asked to end. The slot stays in the roster and no window was closed.`,
            );
          }
          await this.deps.clock.sleep(LIMITS.pollMs);
        }
      });
      // recycle: until a new session is recorded for the slot, the roster says which conversation was ended, so that
      // `restore` does not resume it (docs/specs/claude-session-pool.md, "Roster file").
      if (keepSlot && session.sessionId !== undefined) {
        const endedSessionId = session.sessionId;
        try {
          this.roster.write(this.roster.read().map(candidate => candidate.name === name ? { ...candidate, endedSessionId } : candidate));
        } catch (error) {
          throw new Refusal(`${ended} The roster could not be updated, so no new session was opened: ${messageOf(error)}`);
        }
      }
      if (!keepSlot) {
        try {
          this.dropRosterSlot(name);
        } catch (error) {
          throw new Refusal(`${ended} The roster could not be updated, so the slot is still listed: ${messageOf(error)}`);
        }
      }
      return { ended, ...host };
    });
    if (closed === undefined) return `No live session answered to "${name}"${keepSlot ? "." : "; it was removed from the roster."}`;
    const { ended, serverOpened, tty, tab, group } = closed;
    if (!serverOpened) {
      return `${ended} Its ${this.host.window} was left open, because the roster does not record this session as one the server opened.`;
    }
    if (!tab || tty === undefined) return `${ended} No ${this.host.window} was found for it.`;
    if (tab.tabCount > 1) return `${ended} Its tab was left open, because its window has other tabs and Terminal cannot close a single tab.`;
    // Terminal asks before closing a window in which a process still runs, and the question keeps it open, so the
    // window is closed only once what the session started has left its tab too.
    const stillThere = await this.awaitEmptyTab(tty, group);
    if (stillThere) return `${ended} Its ${this.host.window} was left open, because ${stillThere}`;
    try {
      await this.exclusive(() => this.deps.terminal.close(tab.windowId));
    } catch (error) {
      throw new Refusal(`${ended} Its ${this.host.window} could not be closed: ${messageOf(error)}`);
    }
    return `${ended} Its ${this.host.window} was closed.`;
  }

  /** The slot `name` with the session that closing it ends, none while it is gone; refuses where closing it may not (claude-session-pool::US-006/AC-03). */
  private async closable(name: string, force: boolean): Promise<{ slot: Slot; session?: LiveSession }> {
    const slot = this.requireSlot(name);
    const resolved = await this.resolve(name);
    if (resolved.state === "gone") return { slot };
    if (resolved.state === "ambiguous") throw new Refusal(`${resolved.count} sessions answer to the slot "${name}"; none was ended.`);
    const { session } = resolved;
    this.refuseDispatcher(session, name, "it was not closed");
    if (session.status !== "idle" && !force) {
      throw new Refusal(`The slot "${name}" is ${describeSession(session)}; it was not closed. Pass force to close it anyway.`);
    }
    return { slot, session };
  }

  /** Where the running `session` of `slot` runs, for closing its window once it has ended: the server closes only a window it opened itself, the one that hosts the session it opened for the slot. */
  private async hostOf(slot: Slot, session: LiveSession) {
    const serverOpened = slot.origin === "opened" && slot.pid === session.pid;
    const tty = serverOpened ? await this.deps.processes.ttyOf(session.pid) : undefined;
    const tab = tty === undefined ? undefined : await this.deps.terminal.findTab(tty);
    // Taken while the session runs: the group its tab's processes share, which a window opened later on the same device does not.
    const group = tab === undefined ? undefined : await this.deps.processes.groupOf(session.pid);
    return { serverOpened, tty, tab, group };
  }

  /** Types a command into an idle slot's Terminal tab and returns the session as it was just before. */
  private async typeInto(name: string, command: string, beforeTyping?: (session: LiveSession) => void): Promise<LiveSession> {
    const session = await this.awaitIdle(name, "nothing was typed");
    await this.typeIntoIdle(name, session, command, beforeTyping);
    return session;
  }

  /** Waits up to 60 seconds for the slot's session to be idle, and returns it; `nothing` says what was not done when that fails. */
  private async awaitIdle(name: string, nothing: string): Promise<LiveSession> {
    checkSlotName(name);
    this.requireSlot(name);
    const deadline = this.deps.clock.now() + LIMITS.idleBeforeTypingMs;
    for (;;) {
      const resolved = await this.resolve(name);
      if (resolved.state !== "live") {
        throw new Refusal(`The slot "${name}" is ${this.describeResolved(resolved)}; ${nothing}.`);
      }
      this.refuseDispatcher(resolved.session, name, nothing);
      if (resolved.session.status === "idle") return resolved.session;
      if (this.deps.clock.now() >= deadline) {
        throw new Refusal(
          `The slot "${name}" is ${describeSession(resolved.session)} and did not become idle within ${LIMITS.idleBeforeTypingMs / 1000} seconds; ${nothing}.`,
        );
      }
      await this.deps.clock.sleep(LIMITS.pollMs);
    }
  }

  private async typeIntoIdle(name: string, session: LiveSession, command: string, beforeTyping?: (session: LiveSession) => void, change?: SlotStep): Promise<void> {
    const tab = await this.findTab(session.pid);
    if (!tab) {
      throw new Refusal(`No ${this.host.tab} hosts the slot "${name}" (pid ${session.pid}); nothing was typed.`);
    }
    beforeTyping?.(session);
    const type = () => this.deps.terminal.typeCommand(tab, command);
    await this.exclusive(() => change ? change(type) : type());
  }

  private refuseDispatcher(session: LiveSession, name: string, consequence: string): void {
    if (session.pid === this.deps.dispatcherPid) {
      throw new Refusal(`The slot "${name}" is answered by the dispatcher session itself; ${consequence}.`);
    }
  }

  private requireSlot(name: string): Slot {
    const slot = this.roster.read().find((candidate) => candidate.name === name);
    if (!slot) throw new Refusal(`"${name}" is not a slot in this pool's roster; nothing was done.`);
    return slot;
  }

  /** Records the session opened for a slot. A failure here follows an opened window, so the error says so. */
  private async recordOpened(name: string, pid: number | undefined, startedWith: StartedWith, resumed: boolean): Promise<void> {
    try {
      await this.registerOpened(name, pid, startedWith, resumed);
    } catch (error) {
      throw new Refusal(`A window was opened for "${name}", but the roster could not be updated: ${messageOf(error)}`);
    }
  }

  /** Whether the session a command was typed into is no longer the one, and the only one, that answers to the name. */
  private sessionReplaced(seen: Observed, before: LiveSession): boolean {
    return seen.state === "gone" || seen.state === "ambiguous" || (seen.state === "live" && seen.session.pid !== before.pid);
  }

  private describeReplaced(seen: Observed, before: LiveSession): string {
    const state = this.describeObserved(seen);
    return seen.state === "live" && seen.session.pid !== before.pid
      ? `${state}, in another process (pid ${seen.session.pid}, not ${before.pid})`
      : state;
  }

  /**
   * Records a new session the server opened for the slot; what an earlier session of the slot left in the roster goes.
   * Where no session is recorded (`pid` undefined: none alone answers to the name, or, for `restore`, the one that
   * answers has not the entry's session ID), the conversation `recycle` ended stays recorded
   * (docs/specs/claude-session-pool.md, "Roster file").
   */
  private registerOpened(name: string, pid: number | undefined, { model, effort, permissionMode }: StartedWith, resumed: boolean): Promise<void> {
    return this.updateRoster((slots) => {
      const slot: Slot = { name, origin: "opened" };
      if (pid !== undefined) slot.pid = pid;
      else {
        const endedSessionId = slots.find((candidate) => candidate.name === name)?.endedSessionId;
        if (endedSessionId !== undefined) slot.endedSessionId = endedSessionId;
      }
      if (model !== undefined) slot.model = model;
      if (effort !== undefined) slot.effort = effort;
      if (permissionMode !== undefined) slot.permissionMode = permissionMode;
      // The task name holds for the conversation, which `restore` resumes and `open` replaces (session-workspace::REQ-002/AC-07).
      const task = resumed ? slots.find((candidate) => candidate.name === name)?.task : undefined;
      if (task !== undefined) slot.task = task;
      return [...slots.filter((candidate) => candidate.name !== name), slot];
    });
  }

  /**
   * `done`, once the slot `name` has a new conversation or none, with its task name dropped
   * (session-workspace::REQ-002/AC-07). A slot without one is left as it is, so that a roster without task names is not
   * written.
   */
  private async afterNewConversation(name: string, done: string): Promise<string> {
    try {
      await this.exclusive(() => {
        const slots = this.roster.read();
        if (!slots.some((slot) => slot.name === name && slot.task !== undefined)) return;
        this.roster.write(slots.map((slot) => (slot.name === name ? withoutTask(slot) : slot)));
      });
    } catch (error) {
      throw new Refusal(`${done} The task name of "${name}" could not be dropped: ${messageOf(error)}`);
    }
    return done;
  }

  private dropRosterSlot(name: string): void {
    this.roster.write(this.roster.read().filter(slot => slot.name !== name));
  }

  private updateRoster(change: (slots: Slot[]) => Slot[]): Promise<void> {
    return this.exclusive(() => {
      this.roster.write(change(this.roster.read()));
    });
  }

  /**
   * Waits up to `LIMITS.windowEmptyMs` for no process of the process group `group` to be left on the terminal device
   * `tty`, or for no process at all when the group is not known. Returns undefined once none is, or else what was still
   * there at the limit, worded to follow "because".
   */
  private async awaitEmptyTab(tty: string, group: number | undefined): Promise<string | undefined> {
    const deadline = this.deps.clock.now() + LIMITS.windowEmptyMs;
    const limit = `${LIMITS.windowEmptyMs / 1000} seconds after the session ended`;
    for (;;) {
      let seen: string;
      try {
        const left = (await this.deps.processes.onTty(tty)).filter((process) => group === undefined || process.group === group);
        if (left.length === 0) return undefined;
        seen = `processes still ran in its tab ${limit}: ${left.map((process) => `${process.pid} ${process.command}`).join(", ")}`;
      } catch (error) {
        seen = `the processes in its tab could not be listed ${limit}: ${messageOf(error)}`;
      }
      if (this.deps.clock.now() >= deadline) return seen;
      await this.deps.clock.sleep(LIMITS.pollMs);
    }
  }

  private async findTab(pid: number): Promise<TabRef | undefined> {
    const tty = await this.deps.processes.ttyOf(pid);
    return tty === undefined ? undefined : this.deps.terminal.findTab(tty);
  }

  private async resolve(name: string): Promise<Resolved> {
    return this.resolveIn(await this.deps.sessions.list(), name);
  }

  /** The slot's state during a wait. A listing that fails is reported as "unknown", so that the wait can go on. */
  private async observe(name: string): Promise<Observed> {
    try {
      return await this.resolve(name);
    } catch (error) {
      return { state: "unknown", error: messageOf(error) };
    }
  }

  private describeObserved(observed: Observed): string {
    return observed.state === "unknown" ? `in an unknown state (${observed.error})` : this.describeResolved(observed);
  }

  private resolveIn(sessions: SessionEntry[], name: string): Resolved {
    return resolveSlot(sessions, this.sessionNameOf(name), this.directory, canonical);
  }

  /** The name the session of the slot `name` answers to (claude-session-pool::REQ-010/AC-02, session-workspace::REQ-002/AC-03). */
  private sessionNameOf(name: string): string {
    return this.deps.app === undefined ? name : `${this.deps.app.sessionName}.${name}`;
  }

  /** The session name a result gives for a session opened for the slot `name`, where it is not the slot's name. */
  private answersTo(name: string): string {
    return this.deps.app === undefined ? "" : ` as "${this.sessionNameOf(name)}"`;
  }

  /** claude-session-pool::REQ-010/AC-03. */
  private workerArguments(): string[] {
    return this.deps.app?.workerArguments() ?? [];
  }

  private describeResolved(resolved: Resolved): string {
    if (resolved.state === "gone") return "gone";
    if (resolved.state === "ambiguous") return `ambiguous, ${resolved.count} sessions answer to this name`;
    return `${describeSession(resolved.session)}, session ${resolved.session.sessionId}`;
  }

  /** Runs one step at a time, so that two calls never interleave keystrokes or lose a roster update. */
  private exclusive<T>(step: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(step, step);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

function withoutTask(slot: Slot): Slot {
  const rest = { ...slot };
  delete rest.task;
  return rest;
}

/** Refuses a model, an effort or a permission mode that is given and may not be passed (claude-session-pool::CON-003). */
function checkGiven({ model, effort, permissionMode }: StartedWith): void {
  if (model !== undefined) checkModel(model);
  if (effort !== undefined) checkEffort(effort);
  if (permissionMode !== undefined) checkPermissionMode(permissionMode);
}

/** The arguments that start a session with `effort`: none for `auto`, which leaves the effort the owner chose for Claude Code (claude-session-pool::REQ-009/AC-01). */
function effortArguments(effort: string | undefined): string[] {
  return effort === undefined || effort === "auto" ? [] : ["--effort", effort];
}

/** The refusal of a name that a live session already answers to (claude-session-pool::US-001/AC-05). */
function nameTaken(name: string, session: LiveSession): string {
  return `A live session already answers to "${name}" (pid ${session.pid}, in ${session.cwd}); nothing was opened.`;
}

/** The task a slot holds, and whether it is on it or has reported it, or that it holds none (claude-session-pool::US-005/AC-07). */
function describeHeld(held: HeldTask | undefined): string {
  if (held === undefined) return "holds no task";
  return `${held.reported ? "has reported" : "on"} task #${held.task}`;
}

/** A `gone` slot with an entry in the look record (claude-session-pool::US-005/AC-04): what the last look that found it live found. */
function describeLastSeen(entry: LookEntry): string {
  return `last seen ${entry.state} at ${entry.seenAt}, session ${entry.sessionId}, whose conversation had ${entry.worked ? "work" : "no work"} in it`;
}

function quoted(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}
