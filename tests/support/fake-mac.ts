import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Clock, Launch, Processes, SessionEntry, SessionLister, TabRef, Terminal } from "../../src/ports.ts";

export type FakeSession = SessionEntry & {
  tty?: string;
  /** The process group of the session, which is that of the window it runs in. */
  group?: number;
  model?: string;
  effort?: string;
  permissionMode?: string;
  /** Text that sits in the session's input box, not yet submitted. */
  inputBox?: string;
  /** Where the cursor sits in `inputBox`, counted from its start. Left out: at its end. */
  cursor?: number;
  /** Texts that were submitted during a turn and wait for it to end. */
  queued?: string[];
};

/**
 * `group`: the process group of the window's tab, that of its login process, which the session it runs and what that session starts are in.
 * `startsNext`: whether another session can start in it once its session has ended: the server opened it. `next`: the one that is to.
 */
type FakeWindow = { id: number; tty: string; group: number; open: boolean; tabCount: number; text: string; startsNext: boolean; next?: Launch };

/**
 * A stand-in for the Mac the pool runs on: Claude Code's session listing, the Terminal application, process
 * signals and time. Time is virtual. It moves only when every running operation is waiting on `clock.sleep`.
 */
export class FakeMac {
  now = 0;
  sessions: FakeSession[] = [];
  windows: FakeWindow[] = [];
  launches: Launch[] = [];
  /** Everything typed into a tab. `interrupt` tells whether the input box was discarded first. */
  typed: { at: number; windowId: number; tab: number; command: string; interrupt: boolean }[] = [];
  terminated: number[] = [];
  closedWindows: number[] = [];

  /** How long after its window opens a new session is listed as idle. `undefined`: it is listed busy and stays so. Until it is listed its process runs all the same. */
  startupMs: number | undefined = 4000;
  /** Whether a session asks a question at its start, and is not listed until `answer` has answered it. */
  asksAtStart = false;
  /** The session ID a session started with `--resume` gets instead of the one it resumes. */
  resumedUnder: string | undefined;
  /** What a typed `/clear` does. */
  clearEffect: "new-session-id" | "nothing" = "new-session-id";
  /** What a typed `/compact` does. */
  compactEffect: "compacts" | "nothing" | "busy-then-idle" | "busy-forever" = "compacts";
  /** Whether a text typed during a turn is recorded in the transcript as queued. */
  recordsQueue = true;
  /** Whether a session ends when asked to. */
  endsWhenAsked = true;
  /** How long a session that ends when asked to takes to end. */
  endsAfterMs = 2000;
  /**
   * How long the processes a session started stay on its terminal device after the session's own process ended, as a
   * tool server that is slow to quit does. `"forever"`: they never leave. Left out: they end with the session.
   */
  childrenOutliveMs: number | "forever" | undefined;
  /** Processes that stay on a terminal device after the session that started them ended; gone once `until` has passed. */
  lingering: { tty: string; pid: number; group: number; command: string; until: number }[] = [];
  /** The terminal device the next window gets, as the system gives a device that no process uses any more to a window opened later. */
  nextWindowTty: string | undefined;
  /** Makes looking up a process's group find nothing. */
  groupsUnknown = false;
  /** Makes listing the processes on a terminal device fail with this message. */
  processListingFailure: string | undefined;
  /** Where compaction records are appended: `<transcriptRoot>/<project>/<sessionId>.jsonl`. */
  transcriptRoot: string | undefined;
  /** Makes every Terminal call fail with this message. */
  terminalFailure: string | undefined;
  /** Makes opening a window fail with this message, while the rest of Terminal keeps working. */
  openFailure: string | undefined;
  /** The seconds since the last session of a slot ended, while another is about to start in its place, as the app's tmux server gives it. */
  aboutToStart: number | undefined;
  /** Makes reading a window's contents fail with this message. */
  contentsFailure: string | undefined;
  /** Makes closing a window fail with this message, while the rest of Terminal keeps working. */
  closeFailure: string | undefined;
  /** Whether closing a window ends the session in it, as closing a tmux session does. Left out: the window stays open while a program runs in it, as in Terminal. */
  closingEndsSession = false;
  /** Makes the session listing fail with this message. */
  listingFailure: string | undefined;
  /** How long typing one command takes. */
  typingMs = 0;
  /** How long finding the tab on a terminal device takes. */
  tabLookupMs = 0;
  /** Makes typing fail with this message, while the rest of Terminal keeps working. */
  typingFailure: string | undefined;
  /**
   * The plugin's hook program, as Claude Code runs it in every session: it is given the event and the process ID of
   * the session. Left out: the plugin's hooks do not run.
   */
  hooks: ((input: Record<string, unknown>, sessionPid: number) => { exitCode: number; stderr: string }) | undefined;
  /** Every turn a hook started by waking a session: when, in which session, and what the model was handed. */
  woken: { at: number; pid: number; sessionId: string; text: string }[] = [];
  /** The largest number of commands that were being typed at the same moment. */
  mostTypingAtOnce = 0;
  /**
   * The directory where clear orders appear, which the plugin's mod watches in every session of this Mac. Left out:
   * nothing is watched. Claude Code tells the mod about a file one second after it appears or changes. The mod then
   * runs `/clear` in the session that the file is named after, once that session is idle, when the file's content
   * names the session, is version 1 and is less than 60 seconds old; a busy session is looked at again when its
   * turn ends.
   */
  modWatches: string | undefined;
  /** Whether Claude Code loads the plugin's mod. When it does not, a clear order appears and nothing acts on it. */
  modRuns = true;
  /** Every file that appeared or changed under `modWatches`: when, its name and what it held. */
  ordersSeen: { at: number; file: string; content: unknown }[] = [];

  private seenOrderFiles = new Map<string, string>();
  private stopped = false;
  private typingNow = 0;
  private nextPid = 5000;
  private nextGroup = 90000;
  private nextWindowId = 100;
  private nextSessionNumber = 1;
  /** The sessions that a window was given for a slot, listed or not, by process ID. */
  private started = new Map<number, { launch: Launch; at: number; window: FakeWindow }>();
  /** The sessions among them whose process runs and that are not listed yet. */
  private unlisted: FakeSession[] = [];
  private timers: { at: number; run: () => void }[] = [];
  private pumping = false;

  readonly clock: Clock = {
    now: () => this.now,
    sleep: (ms) =>
      new Promise((resolve) => {
        this.at(ms, resolve);
      }),
  };

  readonly lister: SessionLister = {
    list: () =>
      soon(() => {
        if (this.listingFailure) throw new Error(this.listingFailure);
        return this.sessions.map(({ kind, cwd, pid, name, sessionId, status, waitingFor }) => ({ kind, cwd, pid, name, sessionId, status, waitingFor }));
      }),
  };

  readonly terminal: Terminal = {
    open: (launch) => soon(() => {
      this.failIfTerminalBroken();
      if (this.openFailure) throw new Error(this.openFailure);
      const window = this.addWindow();
      window.startsNext = true;
      this.start(launch, window);
      return { windowId: window.id, tty: window.tty };
    }),
    // As in Terminal, where the window's program starts the next session by itself once the last one has ended.
    prepare: ({ pid }, launch) => soon(() => {
      const session = this.sessions.find((candidate) => candidate.pid === pid);
      const window = session && this.windowOf(session);
      if (!window?.startsNext) return undefined;
      window.next = launch;
      return {
        start: () => Promise.resolve(),
        cancel: () => soon(() => {
          const inTime = window.next !== undefined;
          window.next = undefined;
          return inTime;
        }),
      };
    }),
    findTab: async (tty) => {
      this.failIfTerminalBroken();
      if (this.tabLookupMs > 0) await this.clock.sleep(this.tabLookupMs);
      // A tab whose processes all ended still answers its old device, so only a tab in which a process runs counts.
      const window = this.windows.find((candidate) => candidate.open && candidate.tty === tty && this.processesOf(candidate).length > 0);
      return window && { windowId: window.id, tab: 1, tabCount: window.tabCount };
    },
    typeCommand: async (tab, command) => {
      this.failIfTerminalBroken();
      if (this.typingFailure) throw new Error(this.typingFailure);
      this.typingNow += 1;
      this.mostTypingAtOnce = Math.max(this.mostTypingAtOnce, this.typingNow);
      if (this.typingMs > 0) await this.clock.sleep(this.typingMs);
      this.typingNow -= 1;
      this.typed.push({ at: this.now, windowId: tab.windowId, tab: tab.tab, command, interrupt: true });
      const session = this.sessionIn(tab);
      if (session) session.inputBox = undefined;
      this.applyTyped(tab, command);
    },
    typeText: (tab, text) => soon(() => {
      this.failIfTerminalBroken();
      if (this.typingFailure) throw new Error(this.typingFailure);
      this.typed.push({ at: this.now, windowId: tab.windowId, tab: tab.tab, command: text, interrupt: false });
      const session = this.sessionIn(tab);
      if (!session) return;
      // Claude Code puts what is typed at the cursor of whatever already sits in the input box, and submits the whole.
      const box = session.inputBox ?? "";
      const cursor = session.cursor ?? box.length;
      const submitted = `${box.slice(0, cursor)}${text}${box.slice(cursor)}`;
      session.inputBox = undefined;
      session.cursor = undefined;
      if (session.status !== "busy") {
        this.applyTyped(tab, submitted);
        return;
      }
      (session.queued ??= []).push(submitted);
      if (this.recordsQueue) this.appendQueueRecord(session.sessionId!, "enqueue", submitted);
    }),
    // As in the app's tmux server, where a program left on the device of a session keeps the tmux session after its end.
    startedFor: ({ directory, slot }) =>
      soon(() => [
        ...(this.aboutToStart === undefined ? [] : [{ seconds: this.aboutToStart }]),
        ...[...this.started].flatMap(([pid, { launch, at, window }]) =>
          launch.directory === directory && launch.slot === slot && this.processesOf(window).length > 0 ? [{ pid, seconds: Math.round((this.now - at) / 1000) }] : [],
        ),
      ]),
    lastLines: ({ windowId }) =>
      soon(() => {
        if (this.contentsFailure) throw new Error(this.contentsFailure);
        return this.windows.find((window) => window.id === windowId)?.text ?? "";
      }),
    close: (windowId) => soon(() => {
      this.failIfTerminalBroken();
      if (this.closeFailure) throw new Error(this.closeFailure);
      const window = this.windows.find((candidate) => candidate.id === windowId);
      if (window && this.closingEndsSession) for (const { pid } of this.processesOf(window)) this.endSession(pid);
      // Terminal asks whether to terminate the processes still running in the window, and the window stays open.
      if (window && this.processesOf(window).length > 0) throw new Error(`Terminal did not close window ${windowId} within 10 seconds.`);
      if (window) window.open = false;
      this.closedWindows.push(windowId);
    }),
  };

  readonly processes: Processes = {
    ttyOf: (pid) => soon(() => this.running(pid)?.tty),
    groupOf: (pid) => soon(() => (this.groupsUnknown ? undefined : this.running(pid)?.group)),
    onTty: (tty) =>
      soon(() => {
        if (this.processListingFailure) throw new Error(this.processListingFailure);
        return this.processesOn(tty);
      }),
    parentOf: (pid) => soon(() => (this.running(pid) ? { pid: 1, command: "/sbin/launchd" } : undefined)),
    all: () => soon(() => [...this.sessions, ...this.unlisted].map(({ pid }) => ({ pid: pid!, parent: 1, seconds: 0, command: "claude" }))),
    terminate: (pid) => {
      this.terminated.push(pid);
      if (this.endsWhenAsked) this.at(this.endsAfterMs, () => this.endSession(pid));
    },
    isAlive: (pid) => this.running(pid) !== undefined,
  };

  /** The session whose process `pid` runs, listed or not. */
  private running(pid: number): FakeSession | undefined {
    return [...this.sessions, ...this.unlisted].find((session) => session.pid === pid);
  }

  /** Drops every pending timer, so that nothing the fake scheduled runs after a test has cleaned up. */
  stop(): void {
    this.stopped = true;
    this.timers = [];
  }

  /** Runs `run` once virtual time has advanced by `delayMs`. */
  at(delayMs: number, run: () => void): void {
    if (this.stopped) return;
    this.timers.push({ at: this.now + delayMs, run });
    this.pump();
  }

  /** A session the owner started by hand in its own Terminal window. */
  addSession(overrides: Partial<FakeSession> & { name: string; cwd: string }): FakeSession {
    const window = overrides.tty === undefined ? this.addWindow() : undefined;
    const session: FakeSession = {
      kind: "interactive",
      pid: this.nextPid++,
      sessionId: this.newSessionId(),
      status: "idle",
      tty: window?.tty,
      group: window?.group,
      ...overrides,
    };
    this.sessions.push(session);
    this.sessionStarted(session, "startup");
    return session;
  }

  session(name: string): FakeSession {
    const found = this.sessions.filter((session) => session.name === name);
    if (found.length !== 1) throw new Error(`expected exactly one fake session named ${name}, found ${found.length}`);
    return found[0]!;
  }

  /** The session that was started for the slot `slot` and is not listed. */
  unlistedSession(slot: string): FakeSession {
    const found = this.unlisted.filter(({ pid }) => this.started.get(pid!)!.launch.slot === slot);
    if (found.length !== 1) throw new Error(`expected exactly one unlisted session of ${slot}, found ${found.length}`);
    return found[0]!;
  }

  /** The owner answers the question at which the session started for the slot `slot` waits: it is listed as idle at once. */
  answer(slot: string): FakeSession {
    const session = this.unlistedSession(slot);
    this.windowOf(session).text = "";
    this.list(session);
    return session;
  }

  /** What the desktop app's restore does for a slot: it starts the session of `launch` in a window of its own, `secondsAgo` seconds ago. */
  startBeside(launch: Launch, secondsAgo = 0): FakeSession {
    const window = this.addWindow();
    window.startsNext = true;
    const session = this.start(launch, window);
    this.started.get(session.pid!)!.at -= secondsAgo * 1000;
    return session;
  }

  endSession(pid: number): void {
    const session = this.running(pid);
    const window = session?.tty === undefined ? undefined : this.windows.find((candidate) => candidate.tty === session.tty && candidate.group === session.group);
    this.sessions = this.sessions.filter((candidate) => candidate.pid !== pid);
    this.unlisted = this.unlisted.filter((candidate) => candidate.pid !== pid);
    if (window?.next !== undefined) {
      const { next } = window;
      window.next = undefined;
      this.start(next, window);
    }
    if (session?.tty === undefined || this.childrenOutliveMs === undefined) return;
    const until = this.childrenOutliveMs === "forever" ? Number.POSITIVE_INFINITY : this.now + this.childrenOutliveMs;
    for (const command of ["npm exec chrome-devtools-mcp@1.13.0", "node"]) {
      this.lingering.push({ tty: session.tty, pid: this.nextPid++, group: session.group!, command, until });
    }
  }

  /** Ends the turn a session is in. A `/compact` that was queued during the turn then runs, as it does in Claude Code. */
  endTurn(session: FakeSession): void {
    const queued = session.queued ?? [];
    session.queued = [];
    session.status = "idle";
    if (queued.includes("/compact")) this.compact(session, 0);
    this.modActsOnOrder(session);
  }

  /** A compaction that Claude Code starts on its own, finished at once. */
  compactOnItsOwn(session: FakeSession): void {
    this.appendCompactionRecord(session.sessionId!, "auto");
    this.compactionFinished(session, "auto");
  }

  windowOf(session: FakeSession): FakeWindow {
    const window = this.windows.find((candidate) => candidate.tty === session.tty && candidate.group === session.group);
    if (!window) throw new Error(`fake session ${session.name} has no window`);
    return window;
  }

  openWindowIds(): number[] {
    return this.windows.filter((window) => window.open).map((window) => window.id);
  }

  /** Appends a record shaped like the one Claude Code 2.1.318 writes when a compaction finishes. */
  appendCompactionRecord(sessionId: string, trigger: "manual" | "auto" = "manual"): void {
    appendFileSync(this.transcriptPath(sessionId), `${JSON.stringify(compactionRecord(sessionId, trigger))}\n`);
  }

  /** Appends a record shaped like the one Claude Code 2.1.322 writes when a text is put on, or taken off, a session's queue. */
  appendQueueRecord(sessionId: string, operation: "enqueue" | "dequeue", content?: string): void {
    const record = { type: "queue-operation", operation, timestamp: "2026-11-11T06:41:11.708Z", sessionId, content };
    appendFileSync(this.transcriptPath(sessionId), `${JSON.stringify(record)}\n`);
  }

  /** Appends transcript records for a turn, or just its ordinary tools-used record. */
  appendTurnRecord(sessionId: string, records?: string): void {
    const record = { type: "tools-used", tools: ["SendMessage", "Read"], sessionId };
    appendFileSync(this.transcriptPath(sessionId), records ?? `${JSON.stringify(record)}\n`);
  }

  private transcriptPath(sessionId: string): string {
    if (!this.transcriptRoot) throw new Error("the fake has no transcript root");
    const directory = join(this.transcriptRoot, "-Users-someone-project");
    mkdirSync(directory, { recursive: true });
    return join(directory, `${sessionId}.jsonl`);
  }

  /** The processes that run on a terminal device: the sessions on it and what lingers after them. */
  private processesOn(tty: string): { pid: number; group: number; command: string }[] {
    const sessions = [...this.sessions, ...this.unlisted]
      .filter((session) => session.tty === tty)
      .map((session) => ({ pid: session.pid!, group: session.group ?? session.pid!, command: "claude" }));
    const lingering = this.lingering
      .filter((process) => process.tty === tty && process.until > this.now)
      .map(({ pid, group, command }) => ({ pid, group, command }));
    return [...sessions, ...lingering];
  }

  /** The processes that run in a window's tab: those on its device that are in its tab's process group. */
  private processesOf(window: FakeWindow): { pid: number; group: number; command: string }[] {
    return this.processesOn(window.tty).filter((process) => process.group === window.group);
  }

  private sessionIn(tab: TabRef): FakeSession | undefined {
    const window = this.windows.find((candidate) => candidate.id === tab.windowId);
    return this.sessions.find((candidate) => candidate.tty === window?.tty && candidate.group === window?.group);
  }

  private applyTyped(tab: TabRef, command: string): void {
    const session = this.sessionIn(tab);
    if (!session) return;
    if (command === "/clear" && this.clearEffect === "new-session-id") {
      this.at(1000, () => {
        session.sessionId = this.newSessionId();
        this.sessionStarted(session, "clear");
      });
    }
    if (command === "/compact") this.compact(session, 1000);
  }

  /** What `/compact` does to a session, starting `startsInMs` after the command reaches it. */
  private compact(session: FakeSession, startsInMs: number): void {
    if (this.compactEffect === "nothing") return;
    const sessionId = session.sessionId!;
    this.at(startsInMs, () => {
      session.status = "busy";
    });
    if (this.compactEffect === "busy-forever") return;
    this.at(startsInMs + 7000, () => {
      if (this.compactEffect === "compacts") this.appendCompactionRecord(sessionId);
      session.status = "idle";
      if (this.compactEffect === "compacts") this.compactionFinished(session, "manual");
    });
  }

  /** Claude Code's file watch on `modWatches`: what is new or changed since the last look is told to the mod a second later. */
  private watchOrders(): void {
    if (!this.modWatches) return;
    let names: string[];
    try {
      names = readdirSync(this.modWatches).filter((name) => name.endsWith(".json"));
    } catch {
      names = [];
    }
    for (const file of [...this.seenOrderFiles.keys()]) if (!names.includes(file)) this.seenOrderFiles.delete(file);
    for (const file of names) {
      const text = readFileSync(join(this.modWatches, file), "utf8");
      if (this.seenOrderFiles.get(file) === text) continue;
      this.seenOrderFiles.set(file, text);
      this.ordersSeen.push({ at: this.now, file, content: JSON.parse(text) as unknown });
      this.at(1000, () => {
        for (const session of [...this.sessions]) this.modActsOnOrder(session);
      });
    }
  }

  /** What the mod in `session` does about the clear order named after the session's present session ID. */
  private modActsOnOrder(session: FakeSession): void {
    if (!this.modWatches || !this.modRuns || session.sessionId === undefined || !this.sessions.includes(session)) return;
    let order: Record<string, unknown>;
    try {
      order = JSON.parse(readFileSync(join(this.modWatches, `${session.sessionId}.json`), "utf8")) as Record<string, unknown>;
    } catch {
      return;
    }
    const requestedAt = typeof order.requestedAt === "string" ? Date.parse(order.requestedAt) : Number.NaN;
    const age = this.now - requestedAt;
    if (order.version !== 1 || order.sessionId !== session.sessionId || !(age >= 0 && age < 60_000)) return;
    if (session.status !== "idle") return;
    session.sessionId = this.newSessionId();
    this.sessionStarted(session, "clear");
  }

  /** Claude Code runs the plugin's `SessionStart` hook whenever a session starts on a conversation. */
  private sessionStarted(session: FakeSession, source: "startup" | "clear" | "compact"): void {
    this.hooks?.({ hook_event_name: "SessionStart", session_id: session.sessionId, source }, session.pid!);
  }

  /**
   * Claude Code runs the plugin's hooks when a compaction has finished. A `PostCompact` hook that exits with code 2
   * makes the idle session start a turn, as one declared with `asyncRewake` was seen to do on Claude Code 2.1.322.
   */
  private compactionFinished(session: FakeSession, trigger: "manual" | "auto"): void {
    if (!this.hooks || !this.sessions.includes(session)) return;
    this.sessionStarted(session, "compact");
    const result = this.hooks({ hook_event_name: "PostCompact", session_id: session.sessionId, trigger }, session.pid!);
    if (result.exitCode !== 2) return;
    this.woken.push({ at: this.now, pid: session.pid!, sessionId: session.sessionId!, text: result.stderr });
    session.status = "busy";
  }

  /** Starts the session of `launch` in `window`; it is listed once it has started up, or once the question it asks has been answered. */
  private start(launch: Launch, window: FakeWindow): FakeSession {
    this.launches.push(launch);
    const session = this.sessionFromLaunch(launch, window);
    this.started.set(session.pid!, { launch, at: this.now, window });
    if (this.startupMs === undefined) {
      session.status = "busy";
      this.sessions.push(session);
      window.text = "Running SessionStart hooks…";
      return session;
    }
    this.unlisted.push(session);
    if (this.asksAtStart) window.text = "Trust this folder?\n❯ No, exit\n  Yes, I trust this folder";
    else this.at(this.startupMs, () => this.list(session));
    return session;
  }

  /** Claude Code lists `session` from now on, unless it has ended. */
  private list(session: FakeSession): void {
    if (!this.unlisted.includes(session)) return;
    this.unlisted = this.unlisted.filter((candidate) => candidate !== session);
    this.sessions.push(session);
    this.sessionStarted(session, "startup");
  }

  private sessionFromLaunch(launch: Launch, window: FakeWindow): FakeSession {
    const option = (flag: string) => {
      const index = launch.argv.indexOf(flag);
      return index === -1 ? undefined : launch.argv[index + 1];
    };
    return {
      kind: "interactive",
      pid: this.nextPid++,
      cwd: launch.directory,
      name: option("-n"),
      // A resumed session keeps the session ID of the conversation it resumes, and a new one has the one it is given.
      sessionId: option("--resume") === undefined ? (option("--session-id") ?? this.newSessionId()) : (this.resumedUnder ?? option("--resume")),
      status: "idle",
      tty: window.tty,
      group: window.group,
      model: option("--model"),
      effort: option("--effort"),
      permissionMode: option("--permission-mode"),
    };
  }

  private addWindow(): FakeWindow {
    const id = this.nextWindowId++;
    const window: FakeWindow = { id, tty: this.nextWindowTty ?? `/dev/ttys${id}`, group: this.nextGroup++, open: true, tabCount: 1, text: "", startsNext: false };
    this.nextWindowTty = undefined;
    this.windows.push(window);
    return window;
  }

  private newSessionId(): string {
    return `00000000-0000-4000-8000-${String(this.nextSessionNumber++).padStart(12, "0")}`;
  }

  private failIfTerminalBroken(): void {
    if (this.terminalFailure) throw new Error(this.terminalFailure);
  }

  /** Advances virtual time to the next timer once nothing else can run. */
  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    setImmediate(() => {
      this.pumping = false;
      this.watchOrders();
      if (this.timers.length === 0) return;
      const next = Math.min(...this.timers.map((timer) => timer.at));
      this.now = next;
      const due = this.timers.filter((timer) => timer.at === next);
      this.timers = this.timers.filter((timer) => timer.at !== next);
      for (const timer of due) timer.run();
      this.pump();
    });
  }
}

/** A promise for what `compute` returns, rejected when it throws: what an adapter that runs a program gives back. */
function soon<T>(compute: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(compute());
  });
}

function compactionRecord(sessionId: string, trigger: "manual" | "auto"): Record<string, unknown> {
  return {
    parentUuid: null,
    logicalParentUuid: "88c6cc0e-f025-4c3a-aa3d-586c335ac6c2",
    isSidechain: false,
    type: "system",
    subtype: "compact_boundary",
    content: "Conversation compacted",
    level: "info",
    compactMetadata: { trigger, preTokens: 57902, postTokens: 10660, cumulativeDroppedTokens: 47242, durationMs: 8908 },
    uuid: "dec74024-2aa2-441e-8dad-edb5e073e5db",
    timestamp: "2026-11-10T15:23:20.408Z",
    userType: "external",
    entrypoint: "cli",
    cwd: "/Users/someone/project",
    sessionId,
    version: "2.1.318",
  };
}
