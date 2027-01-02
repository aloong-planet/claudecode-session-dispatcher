// The keeper (ADR-0015; docs/specs/session-workspace-idle-stop.md): at each look over the app's tmux server it notes which
// conversation each dispatcher and standalone session is in, and hibernates the dispatcher, worker and standalone sessions
// that are due, writing each one's hibernation mark before it ends the session's Claude Code process and tmux session.
import type { Clock, Processes, SessionEntry, SessionLister } from "./ports.ts";
import { writeConversationRecord } from "./conversations.ts";
import { resolvedFolder } from "./folder.ts";
import { hibernationSettingsPath, readHibernationSettings, removeHibernationMark, writeHibernationMark } from "./hibernation.ts";
import { messageOf } from "./report.ts";
import { lastSeenAt } from "./seen-records.ts";

/**
 * How often the keeper looks (session-workspace-idle-stop::US-001/AC-03). The app reckons with it (`SEEN_AGAIN_WITHIN` in
 * desktop/src-tauri/src/conversation.rs).
 */
export const LOOK_INTERVAL_MS = 60_000;

/** How long the keeper waits for a session's Claude Code process to exit before it ends the tmux session all the same. */
const EXIT_WAIT_MS = 10_000;
const EXIT_POLL_MS = 200;

/** One tmux session of the app's server, with the user options by which the app knows it; an option it does not have is empty. */
export type TmuxSessionRow = {
  /** `$<n>`. */
  id: string;
  /**
   * When its session was started, in milliseconds since the epoch: the time its pool gives for one that it replaced
   * there, and otherwise when the tmux session was created (session-workspace::US-002/AC-02).
   */
  started: number;
  /** The process running in its pane: Claude Code itself once the login shell has handed over; none while the session in it is being replaced. */
  panePid: number | undefined;
  project: string;
  /** A dispatcher's name. */
  dispatcher: string;
  /** A standalone session's name. */
  standalone: string;
  /** The folder a dispatcher or standalone session was started in. */
  folder: string;
  /** A worker's dispatcher's session name, its pool's folder with symbolic links resolved, and its slot. */
  workerOf: string;
  workerFolder: string;
  slot: string;
};

/** One client of the app's server: its last keystroke in milliseconds since the epoch, and the tmux session it shows. */
export type TmuxClientRow = { name: string; activity: number; sessionId: string };

/** The app's tmux server as the keeper sees it. */
export interface AppServer {
  /**
   * The server's tmux sessions; none when no server runs. One in which no program runs is left out 15 seconds after its
   * start (docs/specs/session-workspace.md, "A worker's tmux session").
   */
  sessions(): Promise<TmuxSessionRow[]>;
  /** The server's clients; none when no server runs. */
  clients(): Promise<TmuxClientRow[]>;
  /**
   * Ends the tmux session `id` whose session was started at `started`, and leaves it once its pool has set out to start
   * another session in it; one that is gone already counts as ended.
   */
  kill(id: string, started: number): Promise<void>;
}

export interface ConversationTranscripts {
  /** Whether the conversation `sessionId` has a transcript; throws when it cannot be looked for. */
  exists(sessionId: string): boolean;
  /**
   * The time of the last prompt or response in the transcript of the conversation `sessionId`, compaction records not
   * counted; undefined when it has no transcript or none. The transcript's modification time when its content cannot be
   * read (session-workspace-idle-stop::REQ-001/AC-03); throws when that cannot be read either.
   */
  lastExchangeAt(sessionId: string): number | undefined;
  /**
   * When the last turn of the conversation `sessionId` ended, for a session in it that Claude Code lists as `idle` and that
   * started at `started`; undefined when it has not, when the owner interrupted it, and when its transcript does not say.
   */
  turnEndedAt(sessionId: string, started: number): number | undefined;
}

export type KeeperDeps = {
  /** The state directory, which holds the hibernation settings file, the marks, the conversation records and the app's seen records. */
  root: string;
  server: AppServer;
  sessions: SessionLister;
  transcripts: ConversationTranscripts;
  /**
   * The background session that Claude Code moved the session of the process `pid` to, by the ID under which it lists that
   * one; undefined while the session runs in the process itself, and when it cannot be told.
   */
  movedTo: (pid: number) => string | undefined;
  /**
   * When the task that a worker is on was dispatched to its slot, in milliseconds since the epoch; undefined while it is
   * on none. Throws when the task board of its pool, that of the dispatcher session `dispatcher` in `folder`, cannot be used.
   */
  dispatchedAt: (folder: string, dispatcher: string, slot: string) => number | undefined;
  processes: Pick<Processes, "terminate" | "isAlive">;
  clock: Clock;
  /** Where the keeper says what it did and what failed. */
  log: (line: string) => void;
};

type Kind = "dispatcher" | "worker" | "standalone";

/** A session of the workspace: a tmux session the app or a dispatcher's pool started, named as its hibernation mark names it. */
type AppSession = {
  kind: Kind;
  tmuxId: string;
  started: number;
  panePid: number | undefined;
  /** Its Claude Code session name (session-workspace::REQ-002/AC-03). */
  name: string;
  /** Its folder, symbolic links resolved: a worker's dispatcher's. */
  folder: string;
  /** A worker's dispatcher's session name, and its slot. */
  dispatcherName?: string;
  slot?: string;
};

export class Keeper {
  private readonly deps: KeeperDeps;
  /** The `client_activity` each client had at the last look, by client name. */
  private readonly clientActivity = new Map<string, number>();
  /** The last keystroke counted for each tmux session (session-workspace-idle-stop::REQ-001/AC-02), by tmux session ID. */
  private readonly keystrokes = new Map<string, number>();

  constructor(deps: KeeperDeps) {
    this.deps = deps;
  }

  /** One look: notes the sessions' conversations, and hibernates each session of the workspace that is due, the workers before the dispatchers. */
  async look(): Promise<void> {
    const { hours } = readHibernationSettings(hibernationSettingsPath(this.deps.root));
    const running = await this.appSessions();
    await this.countKeystrokes();
    // session-workspace-idle-stop::US-001/AC-05
    for (const session of running) this.attempt(`remove the mark of ${session.name}`, () => removeHibernationMark(this.deps.root, session.folder, session.name));
    const seenAt = this.deps.clock.now();
    let listed: SessionEntry[];
    try {
      listed = await this.deps.sessions.list();
    } catch (error) {
      this.deps.log(`The sessions could not be listed, so none was judged and no conversation noted: ${messageOf(error)}`);
      return;
    }
    for (const session of running) this.noteConversation(session, listed, seenAt);
    if (hours === null) return;
    const timeoutMs = hours * 3_600_000;
    // session-workspace-idle-stop::US-001/AC-03: the due workers go first, so that their dispatchers are judged after them.
    for (const worker of running.filter((session) => session.kind === "worker")) {
      if (this.isDue(worker, listed, timeoutMs)) await this.hibernate(worker, hours);
    }
    const stillRunning = await this.appSessions();
    for (const session of stillRunning.filter((candidate) => candidate.kind !== "worker")) {
      if (!this.isDue(session, listed, timeoutMs)) continue;
      // session-workspace-idle-stop::US-001/AC-02
      const workers = stillRunning.filter((worker) => worker.kind === "worker" && worker.dispatcherName === session.name && worker.folder === session.folder);
      if (session.kind === "dispatcher" && workers.length > 0) continue;
      await this.hibernate(session, hours);
    }
  }

  /** The sessions of the workspace running in the app's tmux server, the keeper's own and any other tmux session left out. */
  private async appSessions(): Promise<AppSession[]> {
    return (await this.deps.server.sessions()).flatMap((row): AppSession[] => {
      const common = { tmuxId: row.id, started: row.started, panePid: row.panePid };
      if (row.workerOf !== "" && row.workerFolder !== "" && row.slot !== "") {
        return [{ ...common, kind: "worker", name: `${row.workerOf}.${row.slot}`, folder: row.workerFolder, dispatcherName: row.workerOf, slot: row.slot }];
      }
      if (row.project === "" || row.folder === "") return [];
      const folder = resolvedFolder(row.folder);
      if (row.dispatcher !== "") return [{ ...common, kind: "dispatcher", name: `${row.project}.${row.dispatcher}`, folder }];
      if (row.standalone !== "") return [{ ...common, kind: "standalone", name: `${row.project}.${row.standalone}`, folder }];
      return [];
    });
  }

  /** Counts a client's keystroke for the session it shows at the look that first finds the keystroke (session-workspace-idle-stop::REQ-001/AC-02). */
  private async countKeystrokes(): Promise<void> {
    for (const client of await this.deps.server.clients()) {
      if (this.clientActivity.get(client.name) === client.activity) continue;
      this.clientActivity.set(client.name, client.activity);
      this.keystrokes.set(client.sessionId, Math.max(this.keystrokes.get(client.sessionId) ?? 0, client.activity));
    }
  }

  /**
   * Notes the conversation in which `listed`, which was read after `seenAt`, has the dispatcher or standalone session, once
   * that has a transcript (docs/specs/session-workspace-idle-stop.md, "Conversation record"). It is noted anew while it
   * stays, as the app goes by who saw the session later.
   */
  private noteConversation(session: AppSession, listed: readonly SessionEntry[], seenAt: number): void {
    const sessionId = session.kind === "worker" ? undefined : (listedFor(session, listed) ?? this.inBackground(session, listed))?.sessionId;
    if (sessionId === undefined) return;
    const { name, folder } = session;
    this.attempt(`note the conversation of ${name}`, () => {
      if (this.deps.transcripts.exists(sessionId)) writeConversationRecord(this.deps.root, { name, folder, sessionId, seenAt: new Date(seenAt).toISOString() });
    });
  }

  /**
   * The entry of the background session that the session was moved to (docs/specs/session-workspace.md, "A session moved to the
   * background"). One without a process has ended, and names the conversation it began with.
   */
  private inBackground({ panePid }: AppSession, listed: readonly SessionEntry[]): SessionEntry | undefined {
    const background = panePid === undefined ? undefined : this.deps.movedTo(panePid);
    return background === undefined ? undefined : listed.find(({ id, pid }) => id === background && pid !== undefined);
  }

  /** session-workspace-idle-stop::US-001/AC-01, session-workspace-idle-stop::REQ-001/AC-01 */
  private isDue(session: AppSession, listed: readonly SessionEntry[], timeoutMs: number): boolean {
    const entry = listedFor(session, listed);
    if (entry?.status !== "idle") return false;
    const { transcripts } = this.deps;
    let exchange: number | undefined;
    let ended: number | undefined;
    try {
      if (entry.sessionId !== undefined) {
        exchange = transcripts.lastExchangeAt(entry.sessionId);
        // A worker is never unseen (session-workspace-waiting::US-008/AC-01).
        if (session.kind !== "worker") ended = transcripts.turnEndedAt(entry.sessionId, session.started);
      }
    } catch (error) {
      this.deps.log(`The transcript of ${session.name} could not be read, so it was not judged: ${messageOf(error)}`);
      return false;
    }
    const seen = session.kind === "worker" ? undefined : lastSeenAt(this.deps.root, session.folder, session.name);
    if (ended !== undefined && (seen === undefined || ended > seen)) return false;
    const isOver = (since: number) => this.deps.clock.now() - since >= timeoutMs;
    return isOver(Math.max(session.started, exchange ?? 0, this.keystrokes.get(session.tmuxId) ?? 0, seen ?? 0)) && isOver(this.dispatchedAt(session));
  }

  /** When the task that a worker is on was dispatched to it, as the text that hands it over reaches it only after that; 0 for any other session. */
  private dispatchedAt({ name, folder, dispatcherName, slot }: AppSession): number {
    if (dispatcherName === undefined || slot === undefined) return 0;
    try {
      return this.deps.dispatchedAt(folder, dispatcherName, slot) ?? 0;
    } catch (error) {
      this.deps.log(`${messageOf(error)} ${name} was judged as on no task.`);
      return 0;
    }
  }

  /** Marks the session, then ends its Claude Code process and its tmux session, unless it is no longer due (session-workspace-idle-stop::US-001/AC-03). */
  private async hibernate(session: AppSession, hours: number): Promise<void> {
    const { root } = this.deps;
    const mark = { name: session.name, folder: session.folder, hibernatedAt: new Date(this.deps.clock.now()).toISOString(), afterHours: hours };
    if (!this.attempt(`write the mark of ${session.name}, so it was not ended`, () => writeHibernationMark(root, mark))) return;
    const seenAt = this.deps.clock.now();
    let listed: SessionEntry[] = [];
    try {
      listed = await this.deps.sessions.list();
    } catch (error) {
      this.deps.log(`The sessions could not be listed again, so ${session.name} was not ended: ${messageOf(error)}`);
    }
    const pid = listedFor(session, listed)?.pid;
    if (pid === undefined || !this.isDue(session, listed, hours * 3_600_000)) {
      this.attempt(`remove the mark of ${session.name}, which is no longer due`, () => removeHibernationMark(root, session.folder, session.name));
      return;
    }
    this.noteConversation(session, listed, seenAt);
    if (!this.attempt(`end the process ${pid} of ${session.name}`, () => this.deps.processes.terminate(pid))) {
      this.attempt(`remove the mark of ${session.name}, which was not ended`, () => removeHibernationMark(root, session.folder, session.name));
      return;
    }
    const deadline = this.deps.clock.now() + EXIT_WAIT_MS;
    while (this.deps.processes.isAlive(pid) && this.deps.clock.now() < deadline) await this.deps.clock.sleep(EXIT_POLL_MS);
    try {
      await this.deps.server.kill(session.tmuxId, session.started);
    } catch (error) {
      this.deps.log(`The tmux session ${session.tmuxId} of ${session.name} could not be ended: ${messageOf(error)}`);
    }
    this.deps.log(`Hibernated ${session.name} in ${session.folder}.`);
  }

  /** Runs `step`; when it throws, says that the keeper could not `what` and returns false. */
  private attempt(what: string, step: () => void): boolean {
    try {
      step();
      return true;
    } catch (error) {
      this.deps.log(`Could not ${what}: ${messageOf(error)}`);
      return false;
    }
  }
}

/** The entry Claude Code lists for the session's Claude Code process (docs/specs/session-workspace.md, "Session state"). */
function listedFor(session: AppSession, listed: readonly SessionEntry[]): SessionEntry | undefined {
  return session.panePid === undefined ? undefined : listed.find((entry) => entry.pid === session.panePid);
}
