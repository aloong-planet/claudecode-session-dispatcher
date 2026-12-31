import type { SessionEntry } from "../plugin/hooks/pool-rule.ts";

export type { SessionEntry };

export interface SessionLister {
  list(): Promise<SessionEntry[]>;
}

/** One entry of Claude Code's listing of installed plugins (`claude plugin list --json`). */
export type InstalledPlugin = {
  /** `<plugin>@<marketplace>`. */
  id: string;
  /** Whether the plugin is enabled in the directory the listing was run in; as printed, so not always a boolean. */
  enabled: unknown;
  /** The directory a plugin used in place is read from. */
  readFromFolder?: string;
};

export interface PluginLister {
  /** The installed plugins, as seen from the directory the listing runs in. Rejects when they cannot be listed. */
  installed(): Promise<InstalledPlugin[]>;
}

/** What a worker's window runs: change to `directory`, then start `argv`. */
export type Launch = {
  /** The pool directory. */
  directory: string;
  /** `claude` and its arguments. */
  argv: string[];
  /** The slot the session is opened for. */
  slot: string;
};

export type TabRef = {
  windowId: number;
  /** 1-based index of the tab within its window. */
  tab: number;
  /** How many tabs the window has. */
  tabCount: number;
};

/** A session that was started for a slot: its process, which can have ended just now, and how many seconds ago it was started. Without `pid` it is about to start where another one has ended. */
export type StartedSession = { pid?: number; seconds: number };

/** The next session of a place that `Terminal.prepare` has made ready for it. */
export interface NextStart {
  /**
   * Starts it where the last one ran, once that one has ended, and resolves when it has begun there. Rejects, with the
   * reason, when none begins there; none will after that, so that the session can be started elsewhere.
   */
  start(): Promise<void>;
  /**
   * Takes it back, as the last one has not ended in time. False when that one ended all the same just now, in which
   * case the next one is to be started, or has been already.
   */
  cancel(): Promise<boolean>;
}

export interface Terminal {
  /**
   * Opens a new window, starts `launch` in it, and puts the previously frontmost window back in front. Undefined when the
   * session was started and the window that hosts it could not be told.
   */
  open(launch: Launch): Promise<{ windowId: number; tty: string } | undefined>;
  /**
   * The sessions that were started for the slot, by whatever process, and that run or are about to, whether or not Claude
   * Code lists them (task-conversation::REQ-005).
   */
  startedFor(slot: Pick<Launch, "directory" | "slot">): Promise<StartedSession[]>;
  /**
   * Makes the place where the session process `pid` runs, whose terminal device is `tty`, ready for `launch` to start
   * there after it (task-conversation::REQ-002/AC-01): no window opens, closes or comes to the front. Undefined where
   * nothing can start after that session (task-conversation::REQ-002/AC-02).
   */
  prepare(session: { pid: number; tty: string }, launch: Launch): Promise<NextStart | undefined>;
  /**
   * The tab whose terminal device is `tty` and in which Terminal lists a process, if it has one. A tab whose processes
   * have all ended is passed over: it still answers its old device, which the system may since have given another tab.
   */
  findTab(tty: string): Promise<TabRef | undefined>;
  /** Discards whatever sits in the program's input box, then types `command` followed by Return. */
  typeCommand(tab: TabRef, command: string): Promise<void>;
  /** Types `text` followed by Return and leaves the program's input box as it is. */
  typeText(tab: TabRef, text: string): Promise<void>;
  /** The last non-empty lines visible in the tab. */
  lastLines(tab: Pick<TabRef, "windowId" | "tab">): Promise<string>;
  close(windowId: number): Promise<void>;
}

export interface Processes {
  /** The controlling terminal device of a process, such as `/dev/ttys007`. */
  ttyOf(pid: number): Promise<string | undefined>;
  /** The process group of a process, or undefined when it cannot be found. */
  groupOf(pid: number): Promise<number | undefined>;
  /**
   * The processes whose controlling terminal device is `tty`, such as `/dev/ttys007`, each with its process group.
   * Rejects when they cannot be listed.
   */
  onTty(tty: string): Promise<{ pid: number; group: number; command: string }[]>;
  /** The parent of a process, with its command line, or undefined when either cannot be found. */
  parentOf(pid: number): Promise<{ pid: number; command: string } | undefined>;
  /** Every process on this Mac, with its parent, how many seconds ago it was started and its command line. Rejects when they cannot be listed. */
  all(): Promise<{ pid: number; parent: number; seconds: number; command: string }[]>;
  /** Asks the process to end. */
  terminate(pid: number): void;
  isAlive(pid: number): boolean;
}

/** A position in a session's transcript, taken before a command is typed. */
export type TranscriptMark = {
  path: string;
  offset: number;
};

export interface Transcripts {
  /** The current end of the session's transcript, or undefined when it cannot be found or read. */
  mark(sessionId: string): TranscriptMark | undefined;
  /**
   * Whether the session has a conversation: "none" when its transcript does not exist or holds no prompt or response
   * (docs/specs/session-workspace-idle-stop.md, "Prompts and responses"); "unknown" when whether it exists cannot be told.
   */
  conversation(sessionId: string): "some" | "none" | "unknown";
  /** Whether a finished compaction was recorded after `mark`. */
  compactedSince(mark: TranscriptMark): boolean;
  /** The texts that were queued for the session after `mark`, oldest first. */
  queuedSince(mark: TranscriptMark): string[];
}

export interface SelfCompactionTranscripts extends Pick<Transcripts, "mark" | "queuedSince"> {
  /** Input tokens of the latest main assistant request in the current turn, if its usage can be verified. */
  latestInputTokens(mark: TranscriptMark): number | undefined;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
