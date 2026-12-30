import { randomUUID } from "node:crypto";
import { type LiveSession, type LookEntry, type Resolved, type RestoreJudgement, SESSION_ID_FORM, judgeRestore, resolveSlot, sessionNamed } from "../plugin/hooks/pool-rule.ts";
import { type HeldTask, type SlotAction, TaskBoard, boardPath } from "./board.ts";
import { type HibernationMark, readHibernationMark, removeHibernationMark } from "./hibernation.ts";
import { LookRecordStore } from "./look-records.ts";
import { terminalWorkerBypassEnabled } from "./plugin-options.ts";
import { canonical } from "./pool-directory.ts";
import type { Clock, Launch, NextStart, Processes, SessionEntry, SessionLister, StartedSession, TabRef, Terminal, TranscriptMark, Transcripts } from "./ports.ts";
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
  /** How long after it has marked a session the keeper can still be ending it: it lists the sessions, and waits 10 seconds for the end. */
  hibernatingMs: 30_000,
};

/** What a wait saw on one poll: the slot's state, or nothing because the sessions could not be listed. */
type Observed = Resolved | { state: "unknown"; error: string };

/** The model, effort and permission mode supplied or recorded for a session. */
type StartedWith = { model?: string; effort?: string; permissionMode?: string };
/** What the roster records of how a slot's session was started, `permissionModeOmitted` as docs/specs/claude-session-pool.md, "Roster file", states it. */
type Recorded = StartedWith & Pick<Slot, "permissionModeOmitted">;
type OpenArgs = { name: string } & StartedWith;
type RestoreArgs = { names?: string[]; force?: boolean } & StartedWith;
/** How a call restores: `goneOnly`, no slot whose session is live, as the desktop app's restore does (session-workspace::US-003/AC-11). */
type RestoreHow = { goneOnly?: boolean };

/** Why `restore` does not act on a slot: its judgement's verdict (claude-session-pool::US-008/AC-04, task-conversation::US-003/AC-03), or that the conversation's transcript cannot be found. */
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
  /** The conversation the judgement is of: that of the task the slot holds, or the one the look record names for the slot. */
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

/** What a call that is at work on a slot does there, as a refusal beside it says. */
const WORK = {
  starts: "starting the slot's session",
  replaces: "replacing the slot's session",
  dispatches: "dispatching a task to the slot",
  clears: "clearing the slot's conversation",
  closes: "closing the slot",
  releases: "releasing the slot",
};
type SlotWork = keyof typeof WORK;
/** The work during which no other call may change the slot (task-conversation::REQ-004/AC-04). */
const ALONE: readonly SlotWork[] = ["starts", "replaces", "dispatches"];

/** That a call is at work on a slot, from its beginning until it is done with the slot. */
type Claim = {
  readonly name: string;
  work: SlotWork;
  /** While the call judges whether it acts on the slot at all: settled, never rejected, once it knows, with the claim gone when it does not. */
  judging?: Promise<unknown>;
  /** The `close` that was at work on the slot as the call began, which the call does not keep from the slot. */
  readonly after?: Claim;
  /** The slot's session as the call judged the slot at its beginning, the only one that it ends; undefined where it has not judged, as behind a `close`. */
  found?: { session?: LiveSession };
  /** Whether the call has gone on, from its last look at the slot, to end or start a session. */
  acted?: boolean;
};

/** Which calls keep another one from a slot: not its `own` claim; with `any`, also those that clear, close or release the slot. */
type Beside = { own?: Claim; any?: boolean };

/** A tab of a window, in which what a session shows can be read. */
type Tab = Pick<TabRef, "windowId" | "tab">;

/** What a call starts in a slot, settled in the call's turn. */
type Start = {
  goesOn?: undefined;
  argv: string[];
  startedWith: Recorded;
  /** Whether the slot stays in the roster when the session is not idle in time. */
  keepsSlot: boolean;
  /**
   * The session ID that `argv` gives it, that of the conversation it resumes or one made for a new conversation: only a
   * session with it is the one started, and another that answers to the name is neither waited for nor recorded
   * (docs/specs/claude-session-pool.md, "While a call waits for the session that it started").
   */
  sessionId: string;
  /** What names the conversation it resumes, said after its session ID; undefined for a new one. */
  resumes?: string;
  /** The slot's live session, which is ended first and in whose place the new one starts (task-conversation::REQ-002). */
  ends?: LiveSession;
  /** Whether `recycle` starts it, which says itself that the slot stays in the roster. */
  recycling?: boolean;
};

/** That a call starts nothing in a slot, whose live session `goesOn` has the conversation already. */
type GoesOn = { goesOn: LiveSession; ends?: undefined };

/** Settles what a call starts in a slot, if anything (`G`), or refuses, as the slot is now; from the sessions `listed`, or listing them itself. */
type Settle<S extends Start, G extends GoesOn = never> = (listed?: SessionEntry[]) => Promise<S | G>;

/** What `restore` starts: `task` is the one whose conversation it resumes, and `entry` that of the look record where that names the conversation. */
type Restoring = Start & { resumes: string; task?: number; entry?: LookEntry };

/** Of the conversation that a dispatch gives its task: whether it is new, or the one that reported the task (task-conversation::US-001/AC-01, task-conversation::US-002/AC-01). */
type Given = { isNew: boolean };

/** A session of a slot that a call may end. `isUnlisted`: it was started for the slot, and Claude Code does not list it (task-conversation::REQ-005). */
type SlotSession = LiveSession & { isUnlisted?: boolean };

/** How `restore` judges a slot, and the task whose conversation it judges, where the slot holds one that the board records a conversation of. */
type Judged = { judgement: RestoreJudgement; task?: number };

/**
 * What hosts a session, as the pool finds it before it ends the session. `serverOpened`: the window is one the server opened
 * for that session, the only kind it closes. `failure`: why the tab could not be looked for.
 */
type Host = { serverOpened: boolean; tty?: string; tab?: TabRef; group?: number; failure?: string };

/**
 * Where a call has begun a slot's session: `tab`, where it is known. `noneStarted`, when it has only ended the slot's last
 * session yet, as no other starts where that one ran, with the reason where one was to start there.
 */
type Place = { tab?: Tab; noneStarted?: { reason?: string } };

/** A session that has come up: `told`, where it runs, as a result says it after "is idle"; `left`, what became of the window of the session ended for it, where the new one is not in it. */
type Started<S extends Start> = { goesOn?: undefined; session: LiveSession; start: S; told: string; left: string };

/**
 * A slot that `restore` takes in its turn, with the reason it only names the slot where it does; a hibernated slot is
 * named with no reason of claude-session-pool::US-008/AC-04 (session-workspace-idle-stop::REQ-002/AC-03).
 */
type Turn = { name: string; named?: { text: string; reason?: RestoreRefusalReason } };

/** A refusal that says already in which state the slot is now. */
class StateTold extends Refusal {}

/** Why a dispatch is not recorded, though the call has settled it: the slot or the task is no longer as it was then. `hasLeft`: the slot has left the session that has the task's conversation. */
class Moved extends Refusal {
  readonly hasLeft: boolean;

  constructor(message: string, { hasLeft = false } = {}) {
    super(message);
    this.hasLeft = hasLeft;
  }
}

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
  /** The slots that calls are at work on (task-conversation::REQ-004/AC-04). */
  private readonly claims = new Set<Claim>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: PoolDeps) {
    this.deps = deps;
    this.directory = canonical(deps.directory);
    this.roster = new RosterStore(deps.rosterRoot, this.directory, deps.app?.sessionName);
    this.board = new TaskBoard(boardPath(deps.rosterRoot, this.directory, deps.app?.sessionName), this.directory, deps.app?.sessionName, deps.boardSocket, (task) => this.forgetDispatch(({ dispatch }) => dispatch?.task === task));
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
   * the same. `given`: the slot's claim, where the caller has one.
   */
  private async openNamed(args: OpenArgs, given?: Claim): Promise<{ outcome: Outcome; opened: boolean }> {
    let opened = false;
    // The board has no word of its own for `open` (task-board, "Board file").
    const outcome = await this.slotOperation(args.name, "recycle", async (change) => {
      const text = await this.openSlot(args, change, given);
      opened = true;
      return text;
    });
    return { outcome, opened };
  }

  async init(args: { names: string[] } & StartedWith): Promise<Outcome> {
    if (args.names.length === 0) return { ok: false, text: "init needs at least one slot name." };
    const lines: string[] = [];
    let ok = true;
    const claims = await this.claimAll(args.names, (name, sessions) => Promise.resolve(sessionNamed(sessions, this.sessionNameOf(name)) ? undefined : {}));
    try {
      for (const name of args.names) {
        const { outcome, opened } = await this.openNamed({ name, model: args.model, effort: args.effort, permissionMode: args.permissionMode }, claims.get(name));
        this.letGo(claims, name);
        ok &&= outcome.ok;
        lines.push(`${name}: ${opened ? "opened" : "failed"}. ${outcome.text}`);
      }
    } finally {
      this.letGo(claims);
    }
    return { ok, text: lines.join("\n") };
  }

  // --- which call has a slot (task-conversation::REQ-004/AC-04) ---

  /**
   * Does `act` in one go with finding that no other call has the slot `name` to itself (`ALONE`); refuses beside one that
   * does, `nothing` saying what was not done. Waits for one that is still judging the slot, as it may not act on it.
   */
  private async unlessTaken<T>(name: string, nothing: string, beside: Beside, act: () => T | Promise<T>): Promise<T> {
    for (let other = this.claimBeside(name, beside); other !== undefined; other = this.claimBeside(name, beside)) {
      if (other.judging === undefined) throw takenBy(other, nothing);
      await other.judging;
    }
    return act();
  }

  private claimBeside(name: string, { own, any = false }: Beside = {}): Claim | undefined {
    const beside = [...this.claims].filter((claim) => claim.name === name && claim !== own && (own === undefined || claim.after !== own));
    return beside.find(({ work }) => any || ALONE.includes(work));
  }

  private addClaim(name: string, work: SlotWork): Claim {
    const after = [...this.claims].find((claim) => claim.name === name && claim.work === "closes");
    const claim: Claim = { name, work, after };
    this.claims.add(claim);
    return claim;
  }

  /**
   * Gives the slot `name` to the calling call for `work`, until it takes the claim out of `claims`; refuses as
   * `unlessTaken` does. Two calls that only clear, close or release a slot do not keep each other out. `judge` says whether
   * the call acts on the slot at all: with its refusal the slot is free again.
   */
  private claim<J>(name: string, work: SlotWork, nothing: string, judge: (claim: Claim) => Promise<J>, beside: Beside = {}): Promise<{ claim: Claim; judged: J }> {
    return this.unlessTaken(name, nothing, beside, () => {
      const claim = this.addClaim(name, work);
      const judging = (async () => {
        try {
          return { claim, judged: await judge(claim) };
        } catch (error) {
          this.claims.delete(claim);
          throw error;
        } finally {
          delete claim.judging;
        }
      })();
      claim.judging = judging.catch(() => undefined);
      return judging;
    });
  }

  /** Runs `run` while the calling call has the slot `name` for `work`, once `judge` has said that it acts on it. */
  private async during<J, T>(name: string, work: SlotWork, nothing: string, judge: (claim: Claim) => Promise<J>, run: (claim: Claim, judged: J) => Promise<T>, beside?: Beside): Promise<T> {
    const { claim, judged } = await this.claim(name, work, nothing, judge, beside);
    try {
      return await run(claim, judged);
    } finally {
      this.claims.delete(claim);
    }
  }

  /**
   * Takes, before a call that goes through several slots does anything, each of `names` that no other call is at work on:
   * what is dispatched to a later one meanwhile would be taken from it again in its turn. Keeps those in which `startIn`
   * gives something to start by the sessions listed, and all of them when they cannot be listed; the call judges each in
   * its turn. `found` takes the session that each one it does not keep has then, as the call may end no other in its turn.
   */
  private async claimAll(
    names: readonly string[],
    startIn: (name: string, sessions: SessionEntry[]) => Promise<Pick<Start, "ends"> | undefined>,
    found = new Map<string, Claim["found"]>(),
  ): Promise<Map<string, Claim>> {
    const claims = new Map<string, Claim>();
    for (const name of new Set(names)) {
      if (this.claimBeside(name)) continue;
      claims.set(name, this.addClaim(name, "starts"));
    }
    const judging = (async () => {
      const sessions = await this.deps.sessions.list().catch(() => undefined);
      if (sessions === undefined) return;
      for (const [name, claim] of claims) {
        const start = await startIn(name, sessions);
        if (start !== undefined) {
          noteJudged(claim, start);
          continue;
        }
        const now = this.resolveIn(sessions, name);
        if (now.state !== "ambiguous") found.set(name, { session: now.state === "live" ? now.session : undefined });
        this.letGo(claims, name);
      }
    })();
    for (const claim of claims.values()) claim.judging = judging;
    await judging;
    for (const claim of claims.values()) delete claim.judging;
    return claims;
  }

  /** Lets go of those of `claims` that are left, or of the one on the slot `name` alone. */
  private letGo(claims: Map<string, Claim>, name?: string): void {
    for (const [each, claim] of claims) {
      if (name !== undefined && each !== name) continue;
      this.claims.delete(claim);
      claims.delete(each);
    }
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
      const states = new Map(slots.map(({ name }) => [name, this.resolveIn(sessions, name)]));
      const stateOf = ({ name }: Slot): string => {
        const resolved = states.get(name)!;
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
      return slots.map((slot) => `${stateOf(slot)}; ${describeHeld(held.get(slot.name), states.get(slot.name)!)}`).join("\n");
    });
  }

  /** Keep each call's board or roster error until its normal pool result (or failure) is known. */
  private async slotOperation(name: string, action: SlotAction, run: (change: SlotStep) => Promise<string>): Promise<Outcome> {
    let failure: string | undefined;
    const outcome = await attempt(() => run(async (step) => {
      const done = await this.board.changeSlot(name, action, step, error => {
        failure = `Any dispatch on ${name} could not be ended: ${messageOf(error)}`;
      });
      // A dispatch that the board still has in force stays in the roster too.
      if (failure !== undefined) return done;
      try {
        this.forgetDispatch((slot) => slot.name === name);
      } catch (error) {
        failure = `The roster still records the last dispatch to ${name}: ${messageOf(error)}`;
      }
      return done;
    }));
    return failure === undefined ? outcome : { ok: false, text: `${outcome.text} ${failure}` };
  }

  /** Drops the dispatch that the roster records for each slot of which `has` says that it has ended or that the notice of its report goes (docs/specs/claude-session-pool.md, "Roster file"). */
  private forgetDispatch(has: (slot: Slot) => boolean): void {
    const slots = this.roster.read();
    if (!slots.some((slot) => slot.dispatch !== undefined && has(slot))) return;
    this.roster.write(slots.map((slot) => (has(slot) ? withoutDispatch(slot) : slot)));
  }

  clear(args: { name: string }): Promise<Outcome> {
    // The slot's conversation changes a second or two after the call's step, and a dispatch must not record the one that is about to go.
    return this.slotOperation(args.name, "clear", (change) =>
      this.during(args.name, "clears", "Nothing was typed or written.", unjudged, async () => this.afterNewConversation(args.name, await this.clearSlot(args.name, change))));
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
      const nothing = `No task name was recorded for "${args.name}".`;
      await this.unlessTaken(args.name, nothing, {}, () => undefined);
      // Any slot of the roster, also one whose session has ended (session-workspace::REQ-002/AC-04).
      await this.exclusive(() => this.unlessTaken(args.name, nothing, {}, () => {
        this.requireSlot(args.name);
        this.roster.write(this.roster.read().map((slot) => (slot.name === args.name ? { ...slot, task } : slot)));
      }));
      return `Recorded the task name "${task}" for "${args.name}"; nothing was sent to its session.`;
    });
  }

  writeBoard(operation: () => string): Promise<Outcome> {
    return attempt(() => this.exclusive(operation));
  }

  /** Gives the slot's session the task's conversation, and then dispatches the task (task-board::US-002, task-conversation::REQ-004). */
  dispatch({ task, slot: name }: { task: number; slot: string }): Promise<Outcome> {
    return attempt(async () => {
      checkSlotName(name);
      const nothing = `Task #${task} was not dispatched, and nothing was changed on the board.`;
      const settle: Settle<Start & Given, GoesOn & Given> = (listed) => this.settleDispatch(task, name, nothing, listed);
      // No other call changes the slot until the task is dispatched, also where its session goes on: one beside this call would take the task from the slot again.
      return this.during(name, "dispatches", nothing, async (claim) => noteJudged(claim, await settle()), async (claim) => {
        let started: Started<Start & Given> | (GoesOn & Given);
        try {
          started = await this.launch(name, settle, stepAlone, claim);
        } catch (error) {
          if (!claim.acted) throw error;
          const state = error instanceof StateTold ? "" : `The slot "${name}" is now ${this.describeObserved(await this.observe(name))}. `;
          throw new Refusal(`${messageOf(error)}\n${state}${nothing}`);
        }
        const conversation = describeConversation(task, name, started);
        const recorded = await this.exclusive(async () => {
          const sessions = await this.deps.sessions.list().catch((error: unknown) => {
            throw new Moved(`The sessions could not be listed: ${messageOf(error)}`);
          });
          // In one go with the record, so that no step of another call comes between.
          this.refuseMoved(task, name, started, sessions);
          return this.recordDispatch(task, name, (started.goesOn ?? started.session).sessionId);
        }).catch((error: unknown) => {
          const moved = error instanceof Moved ? error : undefined;
          // task-conversation::REQ-004/AC-03: whatever stopped the dispatch, the session that was started keeps running, unless the slot has left it.
          if (!started.goesOn && !moved?.hasLeft) throw new Refusal(`${conversation} That session keeps running, but the task was not dispatched: ${messageOf(error)}`);
          if (moved === undefined) throw error;
          throw new Refusal(`${started.goesOn ? "" : `${conversation} `}${moved.message} ${nothing}`);
        });
        const text = `${conversation}\n${recorded.text}`;
        if (recorded.failures.length > 0) throw new Refusal(`${text} ${recorded.failures.join(" ")}`);
        return text;
      }, { any: true });
    });
  }

  /**
   * Refuses right before the dispatch is recorded where the slot's session is no longer in the conversation in which the
   * call has `started` the task or found it, where the keeper is ending the session it found, where the board no longer
   * has the task go on or start anew as it did when the call settled that, or where the conversation it found new is not
   * any more (task-conversation::REQ-004/AC-06): another call's step can have come since.
   */
  private refuseMoved(task: number, name: string, started: Started<Start & Given> | (GoesOn & Given), sessions: SessionEntry[]): void {
    const { pid, sessionId } = started.goesOn ?? started.session;
    const { isNew } = started.goesOn ? started : started.start;
    const now = this.resolveIn(sessions, name);
    if (now.state !== "live" || now.session.pid !== pid || now.session.sessionId !== sessionId) {
      throw new Moved(`The slot "${name}" has left ${sessionId === undefined ? "that session" : `session ${sessionId}`} meanwhile, and is now ${this.describeResolved(now)}.`, { hasLeft: true });
    }
    // The keeper marks a session first and then looks at the board once more, so that it leaves one that this call records a task for before the mark is there.
    const mark = started.goesOn && this.hibernation(name);
    if (mark !== undefined && Math.abs(this.deps.clock.now() - Date.parse(mark.hibernatedAt)) < LIMITS.hibernatingMs) {
      throw new Moved(`The slot "${name}" is being hibernated, since ${mark.hibernatedAt}, and its session is about to end. Dispatch the task again in a few seconds.`);
    }
    const { back, given } = this.board.planDispatch(task, name);
    if ((back === undefined) !== isNew) throw new Moved(`The board has changed since this call began: task #${task} no longer ${isNew ? "gets a new conversation" : "goes on in the conversation that reported it"}.`);
    // One that the call has begun itself is the task's, whatever has started in it.
    if (started.goesOn && isNew && !this.isUnused(now.session, given)) {
      throw new Moved(`Session ${sessionId}, in which task #${task} was to begin, is no longer idle in an empty conversation: the slot "${name}" is now ${this.describeResolved(now)}.`);
    }
  }

  /**
   * Dispatches the task on the board, in the conversation `sessionId`, and records that for the slot in the roster, from
   * which the pool monitor tells a slot that has left the conversation (docs/specs/claude-session-pool.md, "Roster file").
   * `failures`: what else could not be done for the dispatch, which stands.
   */
  private recordDispatch(task: number, name: string, sessionId: string | undefined): { text: string; failures: string[] } {
    const { id, text, taskName, cleanupFailure } = this.board.dispatch(task, name, sessionId);
    const failures = cleanupFailure === undefined ? [] : [cleanupFailure];
    const dispatched = (slot: Slot): Slot => {
      const given = withoutDispatch(slot);
      // Of a session that the listing gives no ID in form nothing can tell whether it has left the conversation.
      if (sessionId !== undefined && SESSION_ID_FORM.test(sessionId)) given.dispatch = { id, task, sessionId };
      if (this.startedByApp) given.task = taskName;
      return given;
    };
    try {
      this.roster.write(this.roster.read().map((slot) => (slot.name === name ? dispatched(slot) : slot)));
    } catch (error) {
      failures.push(`The dispatch stands, but it${this.startedByApp ? " and its task name" : ""} could not be recorded in the roster: ${messageOf(error)}`);
    }
    return { text, failures };
  }

  /**
   * What a dispatch of the task `task` to the slot `name` starts, or the session in which the task goes on, as the board,
   * the roster and the slot are now; or its refusal, which says that `nothing` was done. Changes nothing
   * (task-conversation::REQ-004/AC-01).
   */
  private async settleDispatch(task: number, name: string, nothing: string, listed?: SessionEntry[]): Promise<(Start | GoesOn) & Given> {
    const slot = this.roster.read().find((candidate) => candidate.name === name);
    if (!slot) throw new Refusal(`"${name}" is not a slot in this pool's roster. Nothing was changed.`);
    const { back, given } = this.board.planDispatch(task, name);
    const sessions = listed ?? (await this.deps.sessions.list().catch((error: unknown) => {
      throw new Refusal(`The sessions could not be listed: ${messageOf(error)} ${nothing}`);
    }));
    const resolved = this.resolveIn(sessions, name);
    if (resolved.state === "ambiguous") throw new Refusal(`${resolved.count} sessions answer to the slot "${name}". ${nothing}`);
    await this.refuseUnlisted(name, sessions, nothing);
    const session = resolved.state === "live" ? resolved.session : undefined;
    const isNew = back === undefined;
    // task-conversation::US-002/AC-03: nobody has reported a task from an empty conversation. Of an ID in no form of one no transcript is known.
    const isEmptied = back?.conversation === null && session?.sessionId !== undefined && SESSION_ID_FORM.test(session.sessionId) && this.isEmpty(session.sessionId);
    if (session !== undefined && !isEmptied && (isNew ? this.isUnused(session, given) : back.conversation === null || session.sessionId === back.conversation)) return { goesOn: session, isNew };

    let resumed: string | undefined;
    if (!isNew) {
      // task-conversation::US-002/AC-03: without a session and a record of its own, the conversation is the one the look record names.
      resumed = back.conversation ?? (session === undefined ? this.lookRecords.entries().get(name)?.sessionId : undefined);
      const why = resumed === undefined
        ? `is not known: the board does not record it, and ${session === undefined ? "the look record has no entry for the slot" : `the slot's session is in an empty one, session ${session.sessionId}`}`
        : this.unresumable(resumed, sessions);
      if (why !== undefined) throw new Refusal(`The conversation in which "${name}" reported task #${task} ${why}. The task gets a new conversation once task_status has set it to ready, or when it is dispatched to another slot. ${nothing}`);
    }
    const startedWith = recordedOf(slot);
    try {
      checkGiven(startedWith);
    } catch (error) {
      throw new Refusal(`The roster records for "${name}" a value that may not be passed: ${messageOf(error)} recycle can start the slot with other values. ${nothing}`);
    }
    if (session === undefined) {
      // claude-session-pool::US-001/AC-05
      const taken = sessionNamed(sessions, this.sessionNameOf(name));
      if (taken) throw new Refusal(`${nameTaken(this.sessionNameOf(name), taken)} ${nothing}`);
    } else {
      this.refuseDispatcher(session, name, `nothing was ended, and task #${task} was not dispatched`);
      if (this.inTurn(session)) {
        // Another slot has no part in the conversation that reported the task.
        const [wanted, elsewhere] = resumed === undefined ? ["a new conversation", ", or to another slot"] : [`the conversation that reported it, session ${resumed}`, ""];
        throw new Refusal(`The slot "${name}" is ${describeSession(session)}, session ${session.sessionId}, which would be ended to give task #${task} ${wanted}. Dispatch the task once the turn or the compaction there has ended${elsewhere}. ${nothing}`);
      }
    }
    const start = { startedWith, keepsSlot: true, ends: session, isNew };
    if (resumed !== undefined) return { ...start, argv: this.resumingCommand(name, resumed, startedWith), sessionId: resumed, resumes: `the conversation that reported task #${task}` };
    const sessionId = randomUUID();
    return { ...start, argv: this.freshCommand(name, sessionId, startedWith), sessionId };
  }

  /** Whether the slot's session is idle in a conversation that is empty and that no task was given before, `given` being those that were (task-conversation::US-001/AC-02, task-conversation::REQ-001). */
  private isUnused({ status, sessionId }: LiveSession, given: ReadonlySet<string>): boolean {
    return status === "idle" && sessionId !== undefined && !given.has(sessionId) && this.isEmpty(sessionId);
  }

  /** Why the conversation `sessionId` cannot be resumed, said after what names it (task-conversation::US-002/AC-04); undefined where it can. */
  private unresumable(sessionId: string, sessions: SessionEntry[]): string | undefined {
    const holder = sessions.find((session): session is LiveSession => session.pid !== undefined && session.sessionId === sessionId);
    if (holder) return `is session ${sessionId}, which ${describeHolder(holder)}`;
    if (!this.deps.transcripts.mark(sessionId)) return `is session ${sessionId}, whose transcript cannot be found`;
    return this.deps.transcripts.conversation(sessionId) === "none" ? `is session ${sessionId}, whose transcript holds no prompt or response` : undefined;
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
    const { name, force = false } = args;
    return this.slotOperation(name, "close", (change) =>
      this.during(name, "closes", `"${name}" was not closed.`, async (claim) => { claim.found = await this.closable(name, force); }, (claim) => this.closeSlot(claim, force, change)),
    );
  }

  recycle(args: OpenArgs & { force?: boolean }): Promise<Outcome> {
    const { name, force = false } = args;
    return this.slotOperation(name, "recycle", async (change) => {
      checkSlotName(name);
      const startWith = this.startValues(args);
      return this.during(name, "replaces", NOTHING_DONE, async (claim) => { claim.found = await this.closable(name, force); }, async (claim) => {
        const closed = await this.afterNewConversation(name, await this.closeSlot(claim, force, change));
        try {
          // The close step has taken from the slot what it held.
          return `${closed}\n${await this.openSlot(args, stepAlone, claim, startWith)}`;
        } catch (error) {
          throw new Refusal(`${closed}\n${await this.withoutNewSession(name, error)}`);
        }
      });
    });
  }

  /** What a call says once it has ended the session of the slot `name` and got no new one, for the reason `error`. */
  private async withoutNewSession(name: string, error: unknown): Promise<string> {
    const state = this.describeObserved(await this.observe(name));
    return `No new session was confirmed: ${messageOf(error)}\nThe slot "${name}" stays in the roster and is now ${state}.`;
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
  async *restoreSlots(args: RestoreArgs, how: RestoreHow = {}): AsyncGenerator<SlotRestore> {
    if (args.names !== undefined && args.names.length === 0) throw new Refusal("names lists no slot; nothing was restored.");
    checkGiven(args);
    // Without names no slot is named, so one whose session has come back by its turn keeps it, whatever it runs (task-conversation::US-003/AC-02).
    const each: RestoreHow = { goneOnly: how.goneOnly === true || args.names === undefined };
    const turns: Turn[] = args.names === undefined ? await this.restoreCandidates() : args.names.map((name) => ({ name }));
    const acted = turns.filter(({ named }) => named === undefined).map(({ name }) => name);
    const found = new Map<string, Claim["found"]>();
    const settled = async (name: string, sessions: SessionEntry[]) => {
      try {
        return await this.settleRestore(name, args, each, sessions);
      } catch {
        // Refused, with its reason, in the slot's turn, unless it can be restored by then.
        return undefined;
      }
    };
    const claims = await this.claimAll(acted, settled, found);
    try {
      for (const { name, named } of turns) {
        if (named !== undefined) {
          const only: SlotRestore = { name, outcome: "named", text: named.text };
          if (named.reason !== undefined) only.refusal = named.reason;
          yield only;
          continue;
        }
        let done: SlotRestore;
        try {
          done = { name, outcome: "restored", text: await this.restoreSlot(name, args, each, claims.get(name), found.get(name)) };
        } catch (error) {
          done = { name, outcome: "not restored", text: messageOf(error) };
          if (error instanceof RestoreRefusal) done.refusal = error.reason;
        }
        this.letGo(claims, name);
        yield done;
      }
    } finally {
      this.letGo(claims);
    }
  }

  /** How `restore` would judge each slot of the roster now, in the roster's order. */
  async judge(): Promise<SlotJudgement[]> {
    const slots = this.roster.read();
    const sessions = await this.deps.sessions.list();
    const look = this.lookRecords.read();
    const held = this.heldTasks();
    return slots.map((slot) => {
      const { judgement } = this.judgeSlot(slot, sessions, look, held);
      const judged: SlotJudgement = { name: slot.name, sessionName: this.sessionNameOf(slot.name), verdict: judgement.verdict };
      if ("sessionId" in judgement) judged.sessionId = judgement.sessionId;
      if (judgement.verdict === "restore") judged.transcript = this.deps.transcripts.mark(judgement.sessionId) !== undefined;
      return judged;
    });
  }

  /**
   * How `restore` judges `slot` by the sessions listed, the look record and the tasks the slots hold: a task's
   * conversation goes before what the look record says (task-conversation::US-003/AC-01), and one that is empty has no work
   * in it.
   */
  private judgeSlot(slot: Slot, sessions: SessionEntry[], look: LookEntry[] | undefined, held: ReadonlyMap<string, HeldTask>): Judged {
    const task = held.get(slot.name);
    const conversation = task?.conversation ?? undefined;
    const judgement = judgeRestore(slot, sessions, this.directory, canonical, look, this.sessionNameOf(slot.name), conversation);
    if (task === undefined || conversation === undefined) return { judgement };
    const empty = judgement.verdict === "restore" && this.isEmpty(conversation);
    return { judgement: empty ? { verdict: "no work", sessionId: conversation } : judgement, task: task.task };
  }

  /** The task each slot holds, by the slot's name; none while the board cannot be used (task-conversation::US-003/AC-04). */
  private heldTasks(): Map<string, HeldTask> {
    try {
      return this.board.held();
    } catch {
      return new Map();
    }
  }

  /** Whether no turn has started in the conversation (task-conversation::REQ-001/AC-01). */
  private isEmpty(sessionId: string): boolean {
    return this.deps.wake.activityRecord(sessionId, this.deps.clock.now())?.worked !== true && this.deps.transcripts.conversation(sessionId) === "none";
  }

  /** Whether a slot's session is in a turn (task-conversation::REQ-003). */
  private inTurn({ status, sessionId }: LiveSession): boolean {
    if (status === "idle") return false;
    if (status !== "busy" || sessionId === undefined) return true;
    // Busy with work in the background alone, by what the plugin's mod in the session wrote of it.
    return this.deps.wake.activityRecord(sessionId, this.deps.clock.now())?.turnRunning !== false;
  }

  /**
   * The `gone` slots of the roster, in its order, for a `restore` without names (claude-session-pool::US-008/AC-03). A
   * slot without a conversation that has work in it is only named, with the reason, unless a session that was started for
   * it is not listed, for which its turn refuses it (task-conversation::REQ-005/AC-01).
   */
  private async restoreCandidates(): Promise<Turn[]> {
    const slots = this.roster.read();
    const sessions = await this.deps.sessions.list();
    const look = this.lookRecords.read();
    const held = this.heldTasks();
    const turns: Turn[] = [];
    for (const slot of slots) {
      const { name } = slot;
      const { judgement, task } = this.judgeSlot(slot, sessions, look, held);
      if (judgement.verdict === "not gone") continue;
      // session-workspace-idle-stop::REQ-002/AC-03
      const mark = this.hibernation(name);
      if (mark !== undefined) {
        const text = `The slot "${name}" is hibernated, since ${mark.hibernatedAt}; restore without names leaves it alone. Name it to bring it back; task_dispatch to it starts its session too.`;
        turns.push({ name, named: { text } });
      } else if ((judgement.verdict === "no entry" || judgement.verdict === "no work" || judgement.verdict === "ended by recycle") && (await this.unlisted(name, sessions)) === undefined) {
        turns.push({ name, named: { text: this.describeRefusal(name, judgement, task), reason: judgement.verdict } });
      } else turns.push({ name });
    }
    return turns;
  }

  /** `given`: the slot's claim, where the call has had one from its beginning; `found`: the session that it found there then, where it has not. */
  private async restoreSlot(name: string, args: RestoreArgs, how: RestoreHow, given?: Claim, found?: Claim["found"]): Promise<string> {
    checkSlotName(name);
    this.requireSlot(name);
    const { session, start, told, left } = await this.launch<Restoring>(name, (listed) => this.settleRestore(name, args, how, listed), stepAlone, given, found);
    const { model, effort, permissionMode } = start.startedWith;
    const passed = [
      model === undefined ? "no --model" : `--model ${model}`,
      permissionMode === undefined ? "no --permission-mode" : `--permission-mode ${permissionMode}`,
      effort === undefined ? "no --effort" : effort === "auto" ? "the effort auto (no --effort)" : `--effort ${effort}`,
    ];
    const own = model === undefined || effort === undefined || permissionMode === undefined ? " Claude Code chose what was not passed." : "";
    const ofTask = start.task === undefined ? "" : `, ${start.resumes},`;
    const seen = start.entry === undefined ? "" : `; the look record last saw it ${start.entry.state} at ${start.entry.seenAt}`;
    return `Session ${session.sessionId}${ofTask} is idle${told}${seen}.${left} Passed ${passed[0]}, ${passed[1]} and ${passed[2]}.${own}`;
  }

  /**
   * What `restore` starts in the slot `name`, or its refusal (claude-session-pool::US-008/AC-02,
   * claude-session-pool::US-008/AC-04, task-conversation::US-003), as the slot is now. A live session that runs another
   * conversation than that of the task the slot holds is ended for it.
   */
  private async settleRestore(name: string, args: RestoreArgs, { goneOnly = false }: RestoreHow, listed?: SessionEntry[]): Promise<Restoring> {
    const slot = this.requireSlot(name);
    const sessions = listed ?? (await this.deps.sessions.list());
    await this.refuseUnlisted(name, sessions, "Nothing was opened.");
    const held = this.heldTasks();
    const ends = goneOnly ? undefined : awayFromTask(held.get(name), this.resolveIn(sessions, name));
    if (ends) this.refuseToEnd(name, ends, held.get(name)!.task, args.force ?? false);
    // A slot whose session is ended for it is judged as it will be then.
    const { judgement, task } = this.judgeSlot(slot, ends ? sessions.filter(({ pid }) => pid !== ends.pid) : sessions, this.lookRecords.read(), held);
    if (judgement.verdict !== "restore") throw new RestoreRefusal(this.describeRefusal(name, judgement, task), judgement.verdict);
    const { sessionId, entry } = judgement;
    const known = conversationKnown(task, name);
    if (!this.deps.transcripts.mark(sessionId)) {
      throw new RestoreRefusal(`The transcript of session ${sessionId}, ${known}, cannot be found; nothing was opened.${startedOver(task)}`, "no transcript");
    }
    // An activity record can say of a conversation that a turn has started in it before its transcript holds the prompt.
    if (task !== undefined && this.deps.transcripts.conversation(sessionId) === "none") {
      throw new RestoreRefusal(this.describeRefusal(name, { verdict: "no work", sessionId }, task), "no work");
    }
    const startedWith: Recorded = {
      model: args.model ?? slot.model,
      effort: args.effort ?? slot.effort,
      permissionMode: args.permissionMode ?? slot.permissionMode,
      permissionModeOmitted: args.permissionMode === undefined && slot.permissionModeOmitted,
    };
    try {
      checkGiven(startedWith);
    } catch (error) {
      throw new Refusal(
        `The roster records for "${name}" a value that may not be passed: ${messageOf(error)} Nothing was opened; pass model, effort and permissionMode to start it with others.`,
      );
    }
    return { argv: this.resumingCommand(name, sessionId, startedWith), startedWith, keepsSlot: true, sessionId, resumes: known, ends, task, entry };
  }

  /** The command of a session of the slot `name` that resumes the conversation `sessionId`, with these values (claude-session-pool::US-008/AC-02). */
  private resumingCommand(name: string, sessionId: string, startedWith: StartedWith): string[] {
    return ["claude", "-n", this.sessionNameOf(name), "--resume", sessionId, ...valueArguments(startedWith), ...this.workerArguments()];
  }

  /**
   * The command of a session of the slot `name` with a new conversation, whose session ID is `sessionId`, with these
   * values. In a Terminal pool, `auto` that no call gave is passed as `bypassPermissions` where the owner's switch and the
   * model say so (claude-session-pool::REQ-009/AC-03).
   */
  private freshCommand(name: string, sessionId: string, { model, effort, permissionMode, permissionModeOmitted = false }: Recorded): string[] {
    const slash = model?.indexOf("/") ?? -1;
    const useBypass = !this.startedByApp && permissionModeOmitted && permissionMode === "auto" &&
      slash > 0 && slash < model!.length - 1 && terminalWorkerBypassEnabled(this.deps.terminalUserSettings);
    return ["claude", "-n", this.sessionNameOf(name), "--session-id", sessionId, ...valueArguments({ model, effort, permissionMode: useBypass ? "bypassPermissions" : permissionMode }), ...this.workerArguments()];
  }

  /** Refuses to end the slot's session `session` for the conversation of the task `task` (task-conversation::REQ-002/AC-03, task-conversation::US-003/AC-02). */
  private refuseToEnd(name: string, session: LiveSession, task: number, force: boolean): void {
    this.refuseDispatcher(session, name, "nothing was ended");
    if (!force && this.inTurn(session)) {
      throw new Refusal(`The slot "${name}" is ${describeSession(session)} in session ${session.sessionId}, not in the conversation of task #${task}; nothing was ended. Pass force to end that session anyway and bring the task's conversation back.`);
    }
  }

  /**
   * The session that was started for the slot `name` and that Claude Code does not list among `sessions`, the youngest where
   * there are several: it is coming up, or waits for an answer to a question of its start (task-conversation::REQ-005).
   */
  private async unlisted(name: string, sessions: readonly SessionEntry[]): Promise<StartedSession | undefined> {
    const started = await this.deps.terminal.startedFor({ directory: this.directory, slot: name });
    const left = started.filter(({ pid }) => pid === undefined || (this.deps.processes.isAlive(pid) && !sessions.some((session) => session.pid === pid)));
    return left.toSorted((one, other) => one.seconds - other.seconds)[0];
  }

  /**
   * Refuses for a slot without a listed session while one that was started for it runs without being listed, `nothing`
   * saying what was not done (task-conversation::REQ-005/AC-01). A call that would start a session asks this before it
   * judges anything else of the slot, as the slot has a session and a conversation again once that one is listed.
   */
  private async refuseUnlisted(name: string, sessions: readonly SessionEntry[], nothing: string): Promise<void> {
    if (this.resolveIn(sessions, name).state !== "gone") return;
    const started = await this.unlisted(name, sessions);
    if (started !== undefined) throw new Refusal(await this.describeUnlisted(name, started, nothing));
  }

  private async describeUnlisted(name: string, { pid, seconds }: StartedSession, nothing: string): Promise<string> {
    const since = seconds < 120 ? `${seconds} seconds` : `${Math.floor(seconds / 60)} minutes`;
    const started = `A session was started for the slot "${name}" ${since} ago, and Claude Code does not list it`;
    if (pid === undefined || seconds * 1000 < LIMITS.openReadyMs) return `${started} yet. ${nothing}`;
    const answered = this.roster.read().some((slot) => slot.name === name)
      ? "the slot has its session again; close or recycle with force ends it"
      : `the session answers to "${this.sessionNameOf(name)}" without being in the roster: ${this.startedByApp ? "end it there, and open the slot again" : "adopt takes it in"}`;
    // One that has just been asked to end is not listed for a moment either.
    return `${started}: it waits for an answer in its ${this.host.window}, or is about to end. ${nothing} Once it is answered there, ${answered}. The window shows:\n${await this.quoteWindow(() => this.findTab(pid))}`;
  }

  /** What the tab that `find` gives shows, quoted, or why that is not known. */
  private async quoteWindow(find: () => Tab | undefined | Promise<Tab | undefined>): Promise<string> {
    try {
      const tab = await find();
      return quoted(tab === undefined ? "(which window it is in is not known)" : await this.deps.terminal.lastLines(tab));
    } catch (error) {
      return quoted(`(the window's contents could not be read: ${messageOf(error)})`);
    }
  }

  /**
   * Why `restore` does not act on the slot `name` (claude-session-pool::US-008/AC-04), or, where the judgement is of the
   * conversation of the task `task`, why not for it (task-conversation::US-003/AC-03).
   */
  private describeRefusal(name: string, judgement: Exclude<RestoreJudgement, { verdict: "restore" }>, task: number | undefined): string {
    const anew = `open starts a new session under the name.`;
    const known = conversationKnown(task, name);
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
        if (task !== undefined) return `No transcript of session ${judgement.sessionId}, ${known}, holds a prompt or a response; nothing was opened.${startedOver(task)}`;
        return `The look record says that the conversation of "${name}" (session ${judgement.sessionId}) had no work in it; nothing was opened. ${anew}`;
      case "ended by recycle":
        return `Session ${judgement.sessionId}, ${known}, is the one that recycle or a dispatch ended for it; nothing was opened. ${anew}`;
      case "conversation held":
        return `Session ${judgement.sessionId}, ${known}, ${describeHolder(judgement.session)}; nothing was opened.${startedOver(task)}`;
    }
  }

  release(args: { name: string }): Promise<Outcome> {
    const { name } = args;
    const nothing = `"${name}" was not released.`;
    return this.slotOperation(name, "release", (change) =>
      this.during(name, "releases", nothing, unjudged, async (claim) => {
        checkSlotName(name);
        this.requireSlot(name);
        await this.exclusive(() => this.unlessTaken(name, nothing, { own: claim }, () => change(() => this.dropRosterSlot(name))));
        return `Released "${name}": it was removed from the roster. Its session was not touched.`;
      }),
    );
  }

  /**
   * Opens a session for the slot. `given`: the slot's claim, where the caller has one. `recycleValues` are those of
   * `recycle`, whose close step has ended the slot's last session.
   */
  private async openSlot(args: OpenArgs, change: SlotStep, given?: Claim, recycleValues?: Required<StartedWith>): Promise<string> {
    const { name } = args;
    checkSlotName(name);
    const recycling = recycleValues !== undefined;
    const startedWith: Recorded = { ...(recycleValues ?? this.startValues(args)), permissionModeOmitted: args.permissionMode === undefined };
    const sessionName = this.sessionNameOf(name);
    const sessionId = randomUUID();
    const argv = this.freshCommand(name, sessionId, startedWith);
    const settle: Settle<Start> = async (listed) => {
      const sessions = listed ?? (await this.deps.sessions.list());
      await this.refuseUnlisted(name, sessions, "Nothing was opened.");
      // claude-session-pool::US-001/AC-05
      const taken = sessionNamed(sessions, sessionName);
      if (taken) throw new Refusal(nameTaken(sessionName, taken));
      // A name that is already a slot stays in the roster whatever happens next.
      return { argv, startedWith, keepsSlot: recycling || this.roster.read().some((slot) => slot.name === name), sessionId, recycling };
    };
    const { session } = await this.launch(name, settle, change, given);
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
   * Starts in the slot `name` what `settle` gives, waits until its session is idle and records its restore options in the
   * roster; or starts nothing where `settle` says so. `settle` judges the slot, and refuses, when the call begins, so that
   * one that is refused keeps no other call from the slot for long, and again in the call's turn: another call's step
   * before it can take up to 15 seconds, and meanwhile a worker can come back, which is then to keep its session and its
   * task. `change` takes the start, with the end of the session it replaces, as the call's step. `given`: the slot's claim,
   * where the caller has one; `found`: the session that the caller found in the slot before, where it has not, the only one
   * that is ended.
   */
  private async launch<S extends Start, G extends GoesOn = never>(name: string, settle: Settle<S, G>, change: SlotStep, given?: Claim, found?: Claim["found"]): Promise<Started<S> | G> {
    const claim = given ?? (await this.claimToStart(name, settle, found));
    try {
      const first = await this.exclusive(async () => {
        const { judged: start, host } = await this.lastLook(claim, settle, ({ ends }) => ends, (session) => this.hostOf(name, session, { any: true }));
        if (start.goesOn !== undefined) return start;
        claim.acted = true;
        const { ends } = start;
        if (ends !== undefined) claim.work = "replaces";
        else if (claim.work === "dispatches") claim.work = "starts";
        return { start, host, ...(await change<Place>(() => (ends === undefined || host === undefined ? this.openWindow(name, start) : this.replace(name, start, ends, host)))) };
      });
      if ("goesOn" in first) return first;
      let { start, tab } = first;
      const { ends } = start;
      const { host, noneStarted } = first;
      const inPlace = ends !== undefined && noneStarted === undefined;
      let left = "";
      if (ends !== undefined && host !== undefined && noneStarted !== undefined) {
        const why = noneStarted.reason === undefined ? "" : ` No other could be started where it ran: ${noneStarted.reason}.`;
        // That its window cannot be closed keeps the slot from no new session, which gets a window of its own.
        left = ` ${await this.leaveWindow(`Session ${ends.sessionId} (pid ${ends.pid}) was ended for it.${why}`, host).catch(messageOf)}`;
        try {
          ({ start, tab } = await this.exclusive(async () => {
            const start = await settle();
            if (start.goesOn !== undefined) throw new Refusal(nameTaken(this.sessionNameOf(name), start.goesOn));
            if (start.ends) throw new Refusal(nameTaken(this.sessionNameOf(name), start.ends));
            return { start, ...(await this.openWindow(name, start)) };
          }));
        } catch (error) {
          throw new StateTold(`${left.trimStart()}\n${await this.withoutNewSession(name, error)}`);
        }
      }
      const did = inPlace ? `Session ${ends.sessionId} of "${name}" was ended and another started in its place` : `${left.trimStart()}${left && " "}A window was opened for "${name}"`;
      const session = await this.awaitStarted(name, start, ends, did, tab);
      const told = inPlace ? `${this.answersTo(name)} in the same ${this.host.window} as session ${ends.sessionId}, which was ended for it` : ` in a new window${this.answersTo(name)}`;
      return { session, start, told, left };
    } finally {
      if (claim !== given) this.claims.delete(claim);
    }
  }

  /** Takes the slot `name` for a call that starts what `settle` gives, unless that refuses, or would end another session than the one `found` there before. */
  private async claimToStart(name: string, settle: Settle<Start, GoesOn>, found?: Claim["found"]): Promise<Claim> {
    const { claim } = await this.claim(name, "starts", NOTHING_DONE, async (claim) => {
      // A `close` at work is about to end the session that has the name now, so this call judges in its turn alone.
      if (claim.after !== undefined) return;
      const start = await settle();
      if (start.ends !== undefined) this.refuseAnother(name, found, start.ends);
      noteJudged(claim, start);
    });
    return claim;
  }

  /** Opens a new window for the slot `name` in which `start` begins. */
  private async openWindow(name: string, start: Start): Promise<Place> {
    this.dropHibernationMark(name, "nothing was opened");
    const opened = await this.deps.terminal.open(this.launchOf(name, start));
    return opened === undefined ? {} : { tab: { windowId: opened.windowId, tab: 1 } };
  }

  /**
   * What `judge` says, in the turn of the call that `claim` is of, of the slot's session that the call is to end, and what
   * hosts that session by `find`. Terminal can take long to say what does, so the session is judged once more after that:
   * no turn it has started meanwhile is cut off unseen.
   */
  private async lastLook<J>({ name, found, after }: Claim, judge: () => Promise<J>, endsIn: (judged: J) => SlotSession | undefined, find: (session: SlotSession) => Promise<Host>): Promise<{ judged: J; host?: Host }> {
    const first = await judge();
    const session = endsIn(first);
    if (session === undefined) return { judged: first };
    this.refuseAnother(name, found ?? after?.found, session);
    const host = await find(session);
    const judged = await judge();
    this.refuseAnother(name, { session }, endsIn(judged));
    return { judged, host };
  }

  /** Refuses to end `session`, where the call has `found` another one in the slot `name`, or none: the owner may have started it since, whom nothing tells of the call. */
  private refuseAnother(name: string, found: Claim["found"], session: SlotSession | undefined): void {
    if (found === undefined || session === undefined || found.session?.pid === session.pid) return;
    if (session.isUnlisted) throw new Refusal(`A session was started for the slot "${name}" after this call had begun (pid ${session.pid}), and Claude Code does not list it yet. Nothing was done.`);
    const now: Resolved = { state: "live", session };
    const came = found.session === undefined
      ? `was gone and is now ${this.describeResolved(now)}: its session came back while this call waited its turn`
      : `is now ${this.describeReplaced(now, found.session)}: that session came after this call had begun`;
    throw new Refusal(`The slot "${name}" ${came}. Nothing was done.`);
  }

  /**
   * Ends the session `ends` of the slot `name`, which `host` hosts, and has `start` begin where it ran
   * (task-conversation::REQ-002/AC-01). Where nothing begins there after it, the session is only ended
   * (task-conversation::REQ-002/AC-02).
   */
  private async replace(name: string, start: Start, ends: LiveSession, host: Host): Promise<Place> {
    this.dropHibernationMark(name, "nothing was ended");
    let next: NextStart | undefined;
    try {
      next = host.tty === undefined ? undefined : await this.deps.terminal.prepare({ pid: ends.pid, tty: host.tty }, this.launchOf(name, start));
      // The new session then needs a window, which a Terminal that cannot be scripted opens no more than it finds this one.
      if (next === undefined && host.failure !== undefined) throw new Error(host.failure);
    } catch (error) {
      throw new Refusal(`Nothing was ended, because its place could not be made ready for another session: ${messageOf(error)}`);
    }
    if (next === undefined) {
      await this.endSession(name, ends.pid, "No other session was started, and no window was closed.");
      this.recordReplaced(name, start, ends);
      return { noneStarted: {} };
    }
    try {
      await this.endSession(name, ends.pid, "No other session was started.");
    } catch (error) {
      let inTime: boolean;
      try {
        inTime = await next.cancel();
      } catch (failure) {
        throw new Refusal(`${messageOf(error)} The next session could not be called off, so it may start when this one ends: ${messageOf(failure)}`);
      }
      if (inTime) throw error;
      // It has ended all the same just now, so the next one goes on.
    }
    this.recordReplaced(name, start, ends);
    try {
      await next.start();
    } catch (error) {
      return { noneStarted: { reason: messageOf(error) } };
    }
    return { tab: host.tab };
  }

  /** Records that the session `ends` was ended for a new conversation, where `start` begins one. */
  private recordReplaced(name: string, { resumes }: Start, { sessionId }: LiveSession): void {
    if (resumes !== undefined || sessionId === undefined) return;
    try {
      this.recordEnded(name, sessionId);
    } catch {
      // The new session starts all the same. Its own record then fails for the same reason, and the call says so.
    }
  }

  private launchOf(slot: string, { argv }: Start): Launch {
    return { directory: this.directory, argv, slot };
  }

  /** session-workspace-idle-stop::US-001/AC-05: a session started under the slot's name is no longer hibernated. */
  private dropHibernationMark(name: string, nothing: string): void {
    if (this.deps.app === undefined) return;
    try {
      removeHibernationMark(this.deps.rosterRoot, this.directory, this.sessionNameOf(name));
    } catch (error) {
      throw new Refusal(`The hibernation mark of "${name}" could not be removed, so ${nothing}: ${messageOf(error)}`);
    }
  }

  /**
   * Waits until the session that `start` began in the slot `name` is idle, and records it in the roster. `ended` is the
   * session that was ended for it. When it is not idle in time, refuses with what was done, `did`, and what `tab` shows.
   */
  private async awaitStarted(name: string, start: Start, ended: LiveSession | undefined, did: string, tab: Tab | undefined): Promise<LiveSession> {
    const { keepsSlot, recycling } = start;
    const deadline = this.deps.clock.now() + LIMITS.openReadyMs;
    let seen: Observed;
    let other: LiveSession | undefined;
    for (;;) {
      seen = await this.observe(name);
      // The listing can still have the session that was ended.
      const session = seen.state === "live" && seen.session.pid !== ended?.pid ? seen.session : undefined;
      const started = session?.sessionId === start.sessionId ? session : undefined;
      other = started === undefined ? session : undefined;
      if (started?.status === "idle") {
        await this.recordOpened(name, { pid: started.pid }, start, did);
        return started;
      }
      if (this.deps.clock.now() >= deadline) {
        // A slot that stays in the roster must record the session just opened for it, or forget the one it recorded.
        if (keepsSlot) await this.recordOpened(name, { pid: started?.pid, other: other?.pid }, start, did);
        break;
      }
      await this.deps.clock.sleep(LIMITS.pollMs);
    }
    const kept = recycling
      ? "Its window was left open."
      : keepsSlot
        ? `Its window was left open. "${name}" stays in the roster.`
        : `Its window was left open and "${name}" was not added to the roster.`;
    const listing = seen.state === "unknown" ? ` The sessions could not be listed: ${seen.error}` : "";
    const answered = other === undefined ? "" : ` ${describeOther(name, other, start)}`;
    const waits = seen.state === "gone" && (await this.runsUnlisted(name))
      ? " Claude Code does not list it, so it may wait for an answer there, and no other session is started for the slot while it runs."
      : "";
    throw new Refusal(`${did}, but its session was not idle after ${LIMITS.openReadyMs / 1000} seconds. ${kept}${waits}${answered}${listing} The window shows:\n${await this.quoteWindow(() => tab)}`);
  }

  /** Whether a session that was started for the slot `name` runs and is not listed; false too where that cannot be told. */
  private async runsUnlisted(name: string): Promise<boolean> {
    try {
      return (await this.unlisted(name, await this.deps.sessions.list())) !== undefined;
    } catch {
      return false;
    }
  }

  private async adoptSlot(name: string): Promise<string> {
    checkSlotName(name);
    // session-workspace::REQ-002/AC-02
    if (this.startedByApp) throw new Refusal(`A dispatcher session the desktop app started adopts no session; "${name}" was not adopted.`);
    const nothing = `"${name}" was not adopted.`;
    await this.unlessTaken(name, nothing, {}, () => undefined);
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
    await this.exclusive(() => this.unlessTaken(name, nothing, {}, () => {
      const slots = this.roster.read();
      if (!slots.some((slot) => slot.name === name)) this.roster.write([...slots, { name, origin: "adopted" }]);
    }));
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
    await this.exclusive(() => this.unlessTaken(name, "No clear order was written.", {}, () => change(() => this.deps.wake.writeClearOrder(sessionId, this.deps.clock.now()))));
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
    await this.unlessTaken(name, "Nothing was typed.", {}, () => undefined);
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

  /**
   * Ends the session of the slot that `claim` is of and closes its window; takes the slot from the roster, unless the
   * call replaces its session.
   */
  private async closeSlot(claim: Claim, force: boolean, change: SlotStep): Promise<string> {
    const { name } = claim;
    const keepSlot = claim.work === "replaces";
    const closed = await this.exclusive(async () => {
      await this.unlessTaken(name, `"${name}" was not closed.`, { own: claim }, () => undefined);
      // Judged when the call began, so that a refusal does not wait for the call's turn, and again in its turn: another call's
      // step before it can take up to 15 seconds, and meanwhile the session can end, start a turn or come back.
      const { judged: { session }, host } = await this.lastLook(claim, () => this.closable(name, force), ({ session }) => session, (session) => this.hostOf(name, session));
      if (session === undefined || host === undefined) {
        await change(() => { if (!keepSlot) this.dropRosterSlot(name); });
        return undefined;
      }
      if (host.failure !== undefined) throw new Error(host.failure);
      const ended = `Closed "${name}": its session (pid ${session.pid}) ended.`;
      // In the app's tmux server the process can still be the owner's login shell, which is to run Claude Code in its place: it
      // ignores the request while one of its start-up files waits for an answer or hangs, and ends when its terminal closes.
      const closes = session.isUnlisted && this.startedByApp ? host.tab : undefined;
      await change(() => this.endSession(name, session.pid, "The slot stays in the roster and no window was closed.", closes));
      if (keepSlot && session.sessionId !== undefined) {
        try {
          this.recordEnded(name, session.sessionId);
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
      return { ended, host };
    });
    if (closed === undefined) return `No live session answered to "${name}"${keepSlot ? "." : "; it was removed from the roster."}`;
    return this.leaveWindow(closed.ended, closed.host);
  }

  /**
   * Asks the process `pid` of the slot's session to end and waits for that; refuses, with what follows from it, when it has
   * not in time (claude-session-pool::US-006/AC-05). `closes`: the tab whose window is closed then, which ends what runs in
   * it, before the process is waited for once more; not where Claude Code has come to list the session, which is then asked
   * again itself (task-conversation::REQ-005/AC-02).
   */
  private async endSession(name: string, pid: number, consequence: string, closes?: Tab): Promise<void> {
    const within = `${LIMITS.exitMs / 1000} seconds`;
    const lives = `The session of the slot "${name}" (pid ${pid}) had not exited ${within} after it was asked to end`;
    this.deps.processes.terminate(pid);
    if (await this.hasEnded(pid)) return;
    if (closes === undefined) throw new Refusal(`${lives}. ${consequence}`);
    let isListed: boolean;
    try {
      isListed = (await this.deps.sessions.list()).some((session) => session.pid === pid);
      if (!isListed) await this.deps.terminal.close(closes.windowId);
    } catch (error) {
      throw new Refusal(`${lives}, and its ${this.host.window} could not be closed: ${messageOf(error)} The slot stays in the roster.`);
    }
    if (isListed) return this.endSession(name, pid, consequence);
    if (!(await this.hasEnded(pid))) throw new Refusal(`${lives}, nor ${within} after its ${this.host.window} was closed. The slot stays in the roster.`);
  }

  /** Waits up to `LIMITS.exitMs` for the process `pid` to end, and returns whether it has. */
  private async hasEnded(pid: number): Promise<boolean> {
    const deadline = this.deps.clock.now() + LIMITS.exitMs;
    while (this.deps.processes.isAlive(pid)) {
      if (this.deps.clock.now() >= deadline) return false;
      await this.deps.clock.sleep(LIMITS.pollMs);
    }
    return true;
  }

  /**
   * Closes the window `host` once its session has ended, where the server opened it for that session, it has no other tab
   * and nothing is left in it (claude-session-pool::US-006/AC-01, claude-session-pool::US-006/AC-02). Says what became of
   * it, after `ended`.
   */
  private async leaveWindow(ended: string, { serverOpened, tty, tab, group }: Host): Promise<string> {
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

  /**
   * The slot `name` with the session that closing it ends, none while it is gone; refuses where closing it may not
   * (claude-session-pool::US-006/AC-03, task-conversation::REQ-005/AC-02).
   */
  private async closable(name: string, force: boolean): Promise<{ slot: Slot; session?: SlotSession }> {
    checkSlotName(name);
    const slot = this.requireSlot(name);
    const sessions = await this.deps.sessions.list();
    const resolved = this.resolveIn(sessions, name);
    if (resolved.state === "gone") {
      const started = await this.unlisted(name, sessions);
      if (started === undefined) return { slot };
      if (!force || started.pid === undefined) throw new Refusal(await this.describeUnlisted(name, started, "Nothing was done."));
      return { slot, session: { kind: "interactive", cwd: this.directory, name: this.sessionNameOf(name), pid: started.pid, isUnlisted: true } };
    }
    if (resolved.state === "ambiguous") throw new Refusal(`${resolved.count} sessions answer to the slot "${name}"; none was ended.`);
    const { session } = resolved;
    this.refuseDispatcher(session, name, "it was not closed");
    if (session.status !== "idle" && !force) {
      throw new Refusal(`The slot "${name}" is ${describeSession(session)}; it was not closed. Pass force to close it anyway.`);
    }
    return { slot, session };
  }

  /**
   * What hosts the running `session` of the slot `name`. The server closes only a window it opened itself, the one that hosts
   * the session it opened for the slot, which the roster records only once that session is listed; of any other the tab is
   * looked for only when `any`.
   */
  private async hostOf(name: string, session: SlotSession, { any = false } = {}): Promise<Host> {
    const { origin, pid } = this.requireSlot(name);
    const serverOpened = session.isUnlisted === true || (origin === "opened" && pid === session.pid);
    if (!serverOpened && !any) return { serverOpened };
    const tty = await this.deps.processes.ttyOf(session.pid);
    if (tty === undefined) return { serverOpened };
    try {
      const tab = await this.deps.terminal.findTab(tty);
      // Taken while the session runs: the group its tab's processes share, which a window opened later on the same device does not.
      return tab === undefined ? { serverOpened, tty } : { serverOpened, tty, tab, group: await this.deps.processes.groupOf(session.pid) };
    } catch (error) {
      return { serverOpened, tty, failure: messageOf(error) };
    }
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
      // Nothing is done to the slot yet, so a call that takes it meanwhile goes first (task-conversation::REQ-004/AC-04).
      await this.unlessTaken(name, sentence(nothing), {}, () => undefined);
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
    await this.exclusive(() => this.unlessTaken(name, "Nothing was typed.", {}, () => {
      // The tab can host the slot's next session by now, for which the command is not.
      if (!this.deps.processes.isAlive(session.pid)) throw new Refusal(`The session of the slot "${name}" (pid ${session.pid}) ended before the command could be typed; nothing was typed.`);
      return change ? change(type) : type();
    }));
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

  /** Records the session started for a slot. A failure here follows what was done for it, `did`, so the error says so. */
  private async recordOpened(name: string, answers: { pid?: number; other?: number }, start: Start, did: string): Promise<void> {
    try {
      await this.registerOpened(name, answers, start);
    } catch (error) {
      throw new Refusal(`${did}, but the roster could not be updated: ${messageOf(error)}`);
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
   * Records the new session that `start` began for the slot, by its process `pid`; the slot keeps its place in the roster
   * (task-conversation::REQ-002/AC-05), and what an earlier session of the slot left there goes.
   * Where it is not the only one that answers to the name (`pid` undefined), no session is recorded, and the conversation
   * that was ended for a new one stays recorded (docs/specs/claude-session-pool.md, "Roster file"); but the entry stays as
   * it is where it records the session that answers instead, of the process `other`: the desktop app's restore has started
   * that one meanwhile.
   */
  private registerOpened(name: string, { pid, other }: { pid?: number; other?: number }, { startedWith: { model, effort, permissionMode, permissionModeOmitted }, resumes }: Start): Promise<void> {
    return this.updateRoster((slots) => {
      const slot: Slot = { name, origin: "opened" };
      const at = slots.findIndex((candidate) => candidate.name === name);
      const before = slots[at];
      if (other !== undefined && before?.pid === other) return slots;
      if (pid !== undefined) slot.pid = pid;
      else if (before?.endedSessionId !== undefined) slot.endedSessionId = before.endedSessionId;
      if (model !== undefined) slot.model = model;
      if (effort !== undefined) slot.effort = effort;
      if (permissionMode !== undefined) slot.permissionMode = permissionMode;
      if (permissionModeOmitted) slot.permissionModeOmitted = true;
      // The task name holds for the conversation, which `restore` resumes and `open` replaces (session-workspace::REQ-002/AC-07).
      const task = resumes === undefined ? undefined : before?.task;
      if (task !== undefined) slot.task = task;
      // Where the call has ended the dispatch, its step has dropped it already.
      if (before?.dispatch !== undefined) slot.dispatch = before.dispatch;
      return at === -1 ? [...slots, slot] : slots.with(at, slot);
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

  /**
   * Records that the conversation `endedSessionId` of the slot `name` was ended for a new one, so that `restore` does not
   * resume it until a new session is recorded for the slot (docs/specs/claude-session-pool.md, "Roster file").
   */
  private recordEnded(name: string, endedSessionId: string): void {
    this.roster.write(this.roster.read().map((slot) => (slot.name === name ? { ...slot, endedSessionId } : slot)));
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

  private resolveIn(sessions: readonly SessionEntry[], name: string): Resolved {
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

function withoutDispatch(slot: Slot): Slot {
  const rest = { ...slot };
  delete rest.dispatch;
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

/** The arguments that start a session with these values; one that is not known is not passed. */
function valueArguments({ model, effort, permissionMode }: StartedWith): string[] {
  return [...(model === undefined ? [] : ["--model", model]), ...(permissionMode === undefined ? [] : ["--permission-mode", permissionMode]), ...effortArguments(effort)];
}

/** What the roster's slot records of how its session was started. */
function recordedOf({ model, effort, permissionMode, permissionModeOmitted }: Slot): Recorded {
  return { model, effort, permissionMode, permissionModeOmitted };
}

/** That a live session holds a conversation, said after what names the conversation. */
function describeHolder({ pid, name, cwd }: LiveSession): string {
  return `is already held by a live session (pid ${pid}, ${name === undefined ? "with no name" : `named "${name}"`}, in ${cwd})`;
}

/** In which conversation a dispatch has given `task` to the slot `name`, and what was ended for it (task-conversation::US-001/AC-06). */
function describeConversation(task: number, name: string, given: Started<Start & Given> | (GoesOn & Given)): string {
  const which = (given.goesOn ? given : given.start).isNew ? `Task #${task} has a new conversation:` : `Task #${task} goes on in the conversation that reported it:`;
  if (given.goesOn === undefined) return `${which} session ${given.session.sessionId}${given.told}.${given.left}${describeUnrecorded(given.start.startedWith)}`;
  const { sessionId } = given.goesOn;
  return sessionId === undefined ? `${which} the one "${name}" is in, of which no session ID is listed.` : `${which} session ${sessionId}, which "${name}" is in already.`;
}

/** That a session was started without values that the roster does not record for its slot, as for an adopted one (task-conversation::US-001/AC-03). */
function describeUnrecorded({ model, effort, permissionMode }: StartedWith): string {
  const missing = [model === undefined ? ["model"] : [], effort === undefined ? ["effort"] : [], permissionMode === undefined ? ["permission mode"] : []].flat();
  if (missing.length === 0) return "";
  const last = missing.pop()!;
  return ` The roster records no ${missing.length === 0 ? last : `${missing.join(", ")} or ${last}`} for the slot, so Claude Code chose ${missing.length === 0 ? "it" : "them"}.`;
}

/** That the session `other` answers to the name of the slot `name`, and not the one that `start` began. */
function describeOther(name: string, other: LiveSession, { sessionId, resumes }: Start): string {
  const wanted = `session ${sessionId}, ${resumes ?? "which was started"}`;
  if (other.sessionId === undefined) return `A session that the listing gives no session ID answers to "${name}", so it is not confirmed that it ${resumes === undefined ? "is" : "resumed"} ${wanted}.`;
  return `Session ${other.sessionId} answers to "${name}", not ${wanted}${resumes === undefined ? "" : "; the conversation was not resumed"}.`;
}

/** The refusal of a name that a live session already answers to (claude-session-pool::US-001/AC-05). */
function nameTaken(name: string, session: LiveSession): string {
  return `A live session already answers to "${name}" (pid ${session.pid}, in ${session.cwd}); nothing was opened.`;
}

/** What a call that would start or replace a slot's session has not done when it is refused beside another. */
const NOTHING_DONE = "Nothing was ended or opened.";

/** The judgement of a call that acts on its slot, or refuses, only later. */
const unjudged = () => Promise.resolve();

/** The refusal of a call beside the one that `claim` is of (task-conversation::REQ-004/AC-04). */
function takenBy({ name, work }: Claim, nothing: string): Refusal {
  return new Refusal(`Another call is at work on the slot "${name}": it is ${WORK[work]}. ${nothing}`);
}

/** Notes on the claim of a call that starts a session, if any, what it does with the slot, as it judged that at its beginning. */
function noteJudged(claim: Claim, { goesOn, ends }: { goesOn?: LiveSession; ends?: LiveSession }): void {
  claim.work = goesOn !== undefined ? "dispatches" : ends === undefined ? "starts" : "replaces";
  claim.found = { session: goesOn ?? ends };
}

/** The live session of the slot that holds the task `held`, where it runs another conversation than the task's; none where the board or the listing does not say which it runs. */
function awayFromTask(held: HeldTask | undefined, resolved: Resolved): LiveSession | undefined {
  if (held === undefined || held.conversation === null || resolved.state !== "live") return undefined;
  const { sessionId } = resolved.session;
  return sessionId === undefined || sessionId === held.conversation ? undefined : resolved.session;
}

/** What names the conversation that `restore` judges for the slot `name`, said after its session ID: the task `task` that the slot holds, or the look record. */
function conversationKnown(task: number | undefined, name: string): string {
  return task === undefined ? `which the look record names for "${name}"` : `the conversation of task #${task}`;
}

/** task-conversation::US-003/AC-03, for a refusal that is of the conversation of the task `task`; it follows what the refusal says. */
function startedOver(task: number | undefined): string {
  return task === undefined ? "" : ` task_status can set task #${task} to ready, after which a dispatch gives it a new conversation.`;
}

/**
 * The task a slot holds, and whether it is on it or has reported it, or that it holds none
 * (claude-session-pool::US-005/AC-07); and whether its session runs another conversation than the task's
 * (task-conversation::US-003/AC-05).
 */
function describeHeld(held: HeldTask | undefined, resolved: Resolved): string {
  if (held === undefined) return "holds no task";
  const away = awayFromTask(held, resolved) === undefined ? "" : `, but away from its conversation, session ${held.conversation}`;
  return `${held.reported ? "has reported" : "on"} task #${held.task}${away}`;
}

/** `clause` as a sentence of its own. */
function sentence(clause: string): string {
  return `${clause.charAt(0).toUpperCase()}${clause.slice(1)}.`;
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
