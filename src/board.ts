// A pool's task board (docs/specs/task-board.md): a SQLite database that the plugin's servers change, each change in one
// transaction (task-board::CON-001, ADR-0012). Every operation opens the file, acts and closes it, so that no state is
// kept between two calls and every process sees what the others committed.
import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SESSION_ID_FORM, SLOT_NAME, groupKey, poolKey } from "../plugin/hooks/pool-rule.ts";
import { sendBoardMessage } from "./board-messages.ts";
import { writeJsonFile } from "./json-file.ts";
import { Refusal } from "./validate.ts";

/** The board's file for a pool: under `pool-boards` for a dispatcher session the start-up command started, else under `group-boards` (task-board, "Board file"). */
export function boardPath(root: string, directory: string, dispatcher?: string): string {
  return dispatcher === undefined ? join(root, "pool-boards", `${poolKey(directory)}.sqlite`) : join(root, "group-boards", `${groupKey(directory, dispatcher)}.sqlite`);
}

/** task-board::REQ-005: how long a change waits for another writer's lock. */
export const LOCK_WAIT_MS = 5000;

class BoardBusy extends Refusal {}

export type SlotAction = "clear" | "close" | "release" | "recycle";

/**
 * The task `task` that the slot `slot` holds, given to it by `dispatch`: it is on the task, or has `reported` it
 * (task-board::REQ-007/AC-01). `conversation` is the session ID of the conversation that reported the task or, while the
 * slot is on it, of the one its dispatch gave it; null where the board does not record it (task-conversation::US-003/AC-01).
 */
export type HeldTask = { slot: string; task: number; dispatch: string; reported: boolean; conversation: string | null };

/**
 * What the board says of the conversation that a task is to have when it is dispatched to a slot. `back`: the dispatch
 * sends the task back to the conversation that reported it, null where the board does not record which one that is
 * (task-conversation::US-002/AC-01, task-conversation::US-002/AC-03); without it the task gets a new one. `given`: the
 * conversations that a task was given before (task-conversation::REQ-001/AC-02).
 */
export type DispatchPlan = { back?: { conversation: string | null }; given: ReadonlySet<string> };

const VERSION = 1;
const STATUSES = ["pending", "ready", "dispatched", "awaiting_acceptance", "gated", "failed", "completed"] as const;
type Status = (typeof STATUSES)[number];
const TIERS = ["light", "standard", "core"] as const;
type Tier = (typeof TIERS)[number];

/** The tables as the plugin's first version created them. `ADDED` has the columns that came later. */
const TABLES = `
CREATE TABLE board (directory TEXT NOT NULL, dispatcher TEXT, next_number INTEGER NOT NULL);
CREATE TABLE tasks (
  number INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  tier TEXT CHECK (tier IN ('light', 'standard', 'core')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'dispatched', 'awaiting_acceptance', 'gated', 'failed', 'completed')),
  created_at TEXT NOT NULL
);
CREATE TABLE dependencies (
  task INTEGER NOT NULL REFERENCES tasks (number),
  depends_on INTEGER NOT NULL REFERENCES tasks (number),
  PRIMARY KEY (task, depends_on)
);
CREATE TABLE dispatches (
  id TEXT PRIMARY KEY,
  task INTEGER NOT NULL REFERENCES tasks (number),
  slot TEXT NOT NULL,
  dispatched_at TEXT NOT NULL,
  ended_at TEXT,
  ended_by TEXT CHECK (ended_by IN ('report', 'status', 'dispatch', 'clear', 'recycle', 'close', 'release'))
);
CREATE TABLE reports (
  dispatch TEXT PRIMARY KEY REFERENCES dispatches (id),
  outcome TEXT NOT NULL,
  summary TEXT NOT NULL,
  reported_at TEXT NOT NULL
);
CREATE TABLE gates (
  id INTEGER PRIMARY KEY,
  task INTEGER NOT NULL REFERENCES tasks (number),
  question TEXT NOT NULL,
  options TEXT,
  put_at TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT
);
`;

/**
 * The columns that a file which an earlier version of the plugin created lacks, each a text or null, by their table. A
 * server adds them with its first change to the file, and until then they are read as null (task-board, "Board file").
 */
const ADDED = { dispatches: ["session_id", "left_at"], reports: ["session_id", "status_set_at"] } as const;
type Extended = keyof typeof ADDED;

type Row = Record<string, unknown>;

type Task = { number: number; title: string; description: string | null; tier: Tier | null; status: Status; dependsOn: number[] };

/** The tasks of one pool and the operations of the dispatcher session on them. Every operation returns the tool's text or throws a `Refusal`. */
export class TaskBoard {
  readonly path: string;
  private readonly directory: string;
  private readonly dispatcher: string | undefined;
  private readonly boardSocket: string | undefined;
  private readonly noticesGo: ((task: number) => void) | undefined;

  /**
   * `boardSocket` is the path of the desktop app's board socket, where the session has one (task-board, "Board messages").
   * `noticesGo` is called with a task's number once a change has been committed that removes the task's notices, right
   * before it removes them (task-board::REQ-003/AC-02): none of the task's dispatches before the change is in force then.
   */
  constructor(path: string, directory: string, dispatcher?: string, boardSocket?: string, noticesGo?: (task: number) => void) {
    this.path = path;
    this.directory = directory;
    this.dispatcher = dispatcher;
    this.boardSocket = boardSocket;
    this.noticesGo = noticesGo;
  }

  /** task-board::US-001/AC-01 and AC-02. */
  create(args: { title: string; description?: string; dependsOn?: number[]; tier?: string }): string {
    const title = checkTitle(args.title);
    const tier = args.tier === undefined ? null : checkTier(args.tier);
    const description = args.description === undefined ? null : checkDescription(args.description);
    const dependsOn = [...new Set(args.dependsOn ?? [])];
    return this.change((db) => {
      const unknown = dependsOn.filter((number) => this.task(db, number) === undefined);
      if (unknown.length > 0) throw new Refusal(`${numbers(unknown)} ${unknown.length === 1 ? "is" : "are"} not on the board, so the task cannot depend on ${unknown.length === 1 ? "it" : "them"}. Nothing was added.`);
      const number = Number(db.prepare("SELECT next_number AS n FROM board").get()!.n);
      const status = this.allCompleted(db, dependsOn) ? "ready" : "pending";
      db.prepare("INSERT INTO tasks (number, title, description, tier, status, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(number, title, description, tier, status, new Date().toISOString());
      for (const dependency of dependsOn) db.prepare("INSERT INTO dependencies (task, depends_on) VALUES (?, ?)").run(number, dependency);
      db.prepare("UPDATE board SET next_number = ?").run(number + 1);
      return `Task #${number} was added, ${status}.`;
    });
  }

  /** task-board::US-001/AC-03. */
  update(args: { task: number; title?: string; description?: string; dependsOn?: number[]; tier?: string }): string {
    if (args.title === undefined && args.description === undefined && args.dependsOn === undefined && args.tier === undefined) {
      throw new Refusal("task_update needs at least one of title, description, dependsOn and tier. Nothing was changed.");
    }
    const title = args.title === undefined ? undefined : checkTitle(args.title);
    const description = args.description === undefined ? undefined : checkDescription(args.description);
    const tier = args.tier === undefined ? undefined : args.tier === "none" ? null : checkTier(args.tier);
    const dependsOn = args.dependsOn === undefined ? undefined : [...new Set(args.dependsOn)];
    return this.change((db) => {
      const task = this.task(db, args.task);
      if (task === undefined) throw notOnTheBoard(args.task);
      if (dependsOn !== undefined) {
        const unknown = dependsOn.filter((number) => this.task(db, number) === undefined);
        if (unknown.length > 0) throw new Refusal(`${numbers(unknown)} ${unknown.length === 1 ? "is" : "are"} not on the board, so #${task.number} cannot depend on ${unknown.length === 1 ? "it" : "them"}. Nothing was changed.`);
        for (const dependency of dependsOn) {
          if (dependency === task.number) throw new Refusal(`#${task.number} cannot depend on itself. Nothing was changed.`);
          if (this.reaches(db, dependency, task.number)) {
            throw new Refusal(`#${task.number} cannot depend on #${dependency}: #${dependency} already depends on #${task.number}, directly or through other tasks. Nothing was changed.`);
          }
        }
        db.prepare("DELETE FROM dependencies WHERE task = ?").run(task.number);
        for (const dependency of dependsOn) db.prepare("INSERT INTO dependencies (task, depends_on) VALUES (?, ?)").run(task.number, dependency);
        if (task.status === "pending" || task.status === "ready") {
          db.prepare("UPDATE tasks SET status = ? WHERE number = ?").run(this.allCompleted(db, dependsOn) ? "ready" : "pending", task.number);
        }
      }
      if (title !== undefined) db.prepare("UPDATE tasks SET title = ? WHERE number = ?").run(title, task.number);
      if (description !== undefined) db.prepare("UPDATE tasks SET description = ? WHERE number = ?").run(description, task.number);
      if (tier !== undefined) db.prepare("UPDATE tasks SET tier = ? WHERE number = ?").run(tier, task.number);
      return `Task #${task.number} was changed, ${this.task(db, task.number)!.status}.`;
    }, args.task);
  }

  /**
   * task-board::US-003. `slot` is the slot of the session that reports, and `listedId` the session ID the session listing
   * gives that session, if any.
   */
  report(args: { dispatch: string; outcome: string; summary: string }, slot: string, listedId: string | null | undefined): string {
    const { dispatch, outcome, summary } = args;
    const sessionId = conversation(listedId);
    if (outcome !== "succeeded" && outcome !== "failed") throw new Refusal("The outcome must be succeeded or failed.");
    if (!summary.trim() || [...summary].length > 2000) throw new Refusal("The summary must be nonempty and at most 2,000 characters.");
    checkUnicode(summary, "summary");
    const unknown = () => new Refusal(`Unknown dispatch ${dispatch} in this pool. Nothing was changed.`);
    if (!this.present()) throw unknown();
    const path = this.noticePath(dispatch);
    const { task, staged } = this.change((db) => {
      const row = db.prepare("SELECT d.task, d.slot, d.ended_at, t.title FROM dispatches d JOIN tasks t ON t.number = d.task WHERE d.id = ?").get(dispatch);
      if (!row) throw unknown();
      if (row.ended_at !== null) throw new Refusal(`Dispatch ${dispatch} has ended. Nothing was changed.`);
      if (row.slot !== slot) throw new Refusal(`This session does not hold the dispatched slot ${String(row.slot)}. Nothing was changed.`);
      const reportedAt = new Date().toISOString();
      db.prepare("UPDATE dispatches SET ended_at = ?, ended_by = 'report' WHERE id = ?").run(reportedAt, dispatch);
      db.prepare("INSERT INTO reports (dispatch, outcome, summary, reported_at, session_id) VALUES (?, ?, ?, ?, ?)").run(dispatch, outcome, summary, reportedAt, sessionId);
      db.prepare("UPDATE tasks SET status = ? WHERE number = ?").run(outcome === "succeeded" ? "awaiting_acceptance" : "failed", row.task!);
      // Stage under the board lock. A later dispatcher change can cancel publication even
      // if it runs between this commit and the rename that makes the notice visible.
      try {
        writeJsonFile(`${path}.pending`, { version: 1, task: row.task, title: row.title, slot, sessionId, outcome, summary, reportedAt });
        return { task: row.task, staged: true };
      } catch { return { task: row.task, staged: false }; }
    });
    const result = `Task #${String(task)}: report accepted (${outcome}).`;
    if (staged) {
      try { renameSync(`${path}.pending`, path); return result; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return result; }
    }
    return `${result} The notice could not be written; the dispatcher session will not be told of it.`;
  }

  /**
   * Takes `step` of a pool tool on `slot` and returns what it returned. A task the slot holds leaves it with the step: its
   * dispatch in force ends by `reason` (task-board::REQ-002/AC-01), and a reported task keeps its status
   * (task-board::REQ-007/AC-02). The write is reserved before the step; a failed step rolls it back, and later cleanup
   * cannot undo the commit. With a board that cannot be used, tells `boardFailed` why and takes the step without it.
   */
  async changeSlot<T>(slot: string, reason: SlotAction, step: () => T | Promise<T>, boardFailed: (error: unknown) => void): Promise<T> {
    let db: DatabaseSync | undefined;
    try {
      const holds = this.read((reader) => reader !== undefined && this.heldBySlots(reader).some((held) => held.slot === slot));
      if (!holds) return Promise.resolve().then(step);
      db = this.guarded(() => new DatabaseSync(this.path, { timeout: LOCK_WAIT_MS }));
      const writer = db;
      this.guarded(() => {
        writer.exec("BEGIN IMMEDIATE");
        this.inspect(writer);
        const held = this.heldBySlots(writer).find((each) => each.slot === slot);
        if (held === undefined) return;
        addColumns(writer);
        if (held.reported) return this.leave(writer, [held]);
        const task = this.task(writer, held.task)!;
        writer.prepare("UPDATE dispatches SET ended_at = ?, ended_by = ? WHERE id = ?").run(new Date().toISOString(), reason, held.dispatch);
        writer.prepare("UPDATE tasks SET status = ? WHERE number = ?").run(this.allCompleted(writer, task.dependsOn) ? "ready" : "pending", task.number);
      });
    } catch (error) {
      db?.close();
      if (error instanceof BoardBusy) throw error;
      boardFailed(error);
      return step();
    }
    try {
      const done = await step();
      try { db.exec("COMMIT"); this.committed(); }
      catch (error) { boardFailed(error); }
      return done;
    } finally { db.close(); }
  }

  /**
   * What a dispatch of the task `number` to `slot` does about the task's conversation. Refuses, as `dispatch` would and
   * changing nothing, one that task-board::US-002/AC-01 does not allow.
   */
  planDispatch(number: number, slot: string): DispatchPlan {
    return this.read((db) => {
      if (!db) throw notOnTheBoard(number);
      this.dispatchable(db, number, slot);
      const given = new Set(columnsOf(db, "dispatches").has("session_id") ? db.prepare("SELECT session_id FROM dispatches WHERE session_id IS NOT NULL").all().map((row) => String(row.session_id)) : []);
      const back = this.sentBack(db, number, slot);
      return back === undefined ? { given } : { back, given };
    });
  }

  /** The conversation that a dispatch of the task `number` to `slot` sends it back to, null where it is not recorded; undefined for one that does not send it back. */
  private sentBack(db: DatabaseSync, number: number, slot: string): DispatchPlan["back"] {
    const report = db.prepare(`SELECT slot, ${added(db, "reports")} FROM reports JOIN dispatches ON dispatches.id = dispatch WHERE task = ? ORDER BY reports.rowid DESC LIMIT 1`).get(number);
    if (report === undefined || report.slot !== slot || report.status_set_at !== null) return undefined;
    // `inspect` has checked that the column holds a session ID or null.
    const conversation = report.session_id as string | null;
    // Without a record of it, the slot's conversation is that of the task only while the slot has taken no other since.
    if (conversation === null && !this.heldBySlots(db).some((held) => held.task === number && held.slot === slot)) return undefined;
    return { conversation };
  }

  /** The task `number`, when task-board::US-002/AC-01 allows dispatching it to `slot`; otherwise the refusal of task-board::US-002/AC-02. */
  private dispatchable(db: DatabaseSync, number: number, slot: string): Task {
    const task = this.task(db, number);
    if (!task) throw notOnTheBoard(number);
    const held = db.prepare("SELECT task FROM dispatches WHERE slot = ? AND ended_at IS NULL").get(slot);
    if (held) throw new Refusal(`Slot ${slot} already holds task #${String(held.task)}. Nothing was changed.`);
    if (db.prepare("SELECT 1 FROM gates WHERE task = ? AND answer IS NULL").get(number)) throw new Refusal(`Task #${number} has an unanswered gate. Nothing was changed.`);
    if (!this.allCompleted(db, task.dependsOn)) throw new Refusal(`Task #${number} has an uncompleted dependency. Nothing was changed.`);
    if (!["ready", "awaiting_acceptance", "failed"].includes(task.status)) throw new Refusal(`Task #${number} is ${task.status}; dispatch requires ready, awaiting_acceptance or failed. Nothing was changed.`);
    return task;
  }

  /**
   * task-board::US-002. `listedId` is the session ID the session listing gives the slot's session, if any: that of the
   * conversation the dispatch gives its task.
   */
  dispatch(number: number, slot: string, listedId?: string | null) {
    const { result, cleanupFailure } = this.changeAndClearNotices(number, (db) => {
      const task = this.dispatchable(db, number, slot);
      // A reported task leaves its slot when it is dispatched again, and when the slot is given another.
      this.leave(db, this.heldBySlots(db).filter((held) => held.task === number || held.slot === slot));
      const id = randomBytes(6).toString("hex");
      db.prepare("INSERT INTO dispatches (id, task, slot, dispatched_at, session_id) VALUES (?, ?, ?, ?, ?)").run(id, number, slot, new Date().toISOString(), conversation(listedId));
      db.prepare("UPDATE tasks SET status = 'dispatched' WHERE number = ?").run(number);
      const taskName = `#${number} ${task.title}`;
      return { id, taskName, text: `Dispatch ${id}. Pass this text to ${slot}: ${taskName}. End the task with task_report naming dispatch ${id}.` };
    });
    return { ...result, cleanupFailure };
  }

  /** task-board::US-004/AC-01 to AC-03. */
  setStatus(args: { task: number; status: string }): string {
    const requested = args.status;
    if (requested !== "completed" && requested !== "failed" && requested !== "ready") {
      throw new Refusal(`"${requested}" is not a status task_status sets: use completed, failed or ready. Nothing was changed.`);
    }
    const { result, cleanupFailure } = this.changeAndClearNotices(args.task, (db) => {
      const task = this.task(db, args.task);
      if (task === undefined) throw notOnTheBoard(args.task);
      if (task.status === "gated") throw new Refusal(`Task #${task.number} is gated. Answer its gate first. Nothing was changed.`);
      const status: Status = requested === "ready" ? (this.allCompleted(db, task.dependsOn) ? "ready" : "pending") : requested;
      const now = new Date().toISOString();
      if (task.status === "dispatched") db.prepare("UPDATE dispatches SET ended_at = ?, ended_by = 'status' WHERE task = ? AND ended_at IS NULL").run(now, task.number);
      // It leaves its slot, or had left it under an earlier version.
      this.recordLeft(db, task.number, now);
      db.prepare(`UPDATE reports SET status_set_at = ? WHERE status_set_at IS NULL AND rowid =
        (SELECT max(reports.rowid) FROM reports JOIN dispatches ON dispatches.id = dispatch WHERE task = ?)`).run(now, task.number);
      db.prepare("UPDATE tasks SET status = ? WHERE number = ?").run(status, task.number);
      const dependents = this.tasks(db).filter((other) => other.dependsOn.includes(task.number));
      const moved: string[] = [];
      if (status === "completed" && task.status !== "completed") {
        for (const dependent of dependents.filter((other) => other.status === "pending" && this.allCompleted(db, other.dependsOn))) {
          db.prepare("UPDATE tasks SET status = 'ready' WHERE number = ?").run(dependent.number);
          moved.push(`#${dependent.number} is ready`);
        }
      } else if (status !== "completed" && task.status === "completed") {
        for (const dependent of dependents.filter((other) => other.status === "ready")) {
          db.prepare("UPDATE tasks SET status = 'pending' WHERE number = ?").run(dependent.number);
          moved.push(`#${dependent.number} is pending again`);
        }
      }
      return `Task #${task.number} is now ${status}.${moved.length === 0 ? "" : ` ${moved.join("; ")}.`}`;
    });
    if (cleanupFailure) throw new Refusal(`${result} ${cleanupFailure}`);
    return result;
  }

  putGate(args: { task: number; question: string; options?: string[] }): string {
    const { result, cleanupFailure } = this.changeAndClearNotices(args.task, (db) => {
      const task = this.task(db, args.task);
      if (!task) throw notOnTheBoard(args.task);
      if (!["pending", "ready", "awaiting_acceptance", "failed"].includes(task.status)) {
        throw new Refusal(`Task #${task.number} is ${task.status}; it cannot take a gate. Nothing was changed.`);
      }
      const question = gateText(args.question, "question");
      if (args.options !== undefined && args.options.length < 2) throw new Refusal("Give at least two options or omit them. Nothing was changed.");
      const options = args.options?.map((option) => gateText(option, "option"));
      const now = new Date().toISOString();
      // A gate takes no reported task from its slot, nor gives one back that had left it under an earlier version.
      if (!this.heldBySlots(db).some((held) => held.task === task.number)) this.recordLeft(db, task.number, now);
      db.prepare("INSERT INTO gates (task, question, options, put_at) VALUES (?, ?, ?, ?)").run(task.number, question, options === undefined ? null : JSON.stringify(options), now);
      db.prepare("UPDATE tasks SET status = 'gated' WHERE number = ?").run(task.number);
      return `Task #${task.number} is now gated.`;
    });
    if (cleanupFailure) throw new Refusal(`${result} ${cleanupFailure}`);
    return result;
  }

  answerGate(args: { task: number; answer: string }): string {
    return this.change((db) => {
      const task = this.task(db, args.task);
      if (!task) throw notOnTheBoard(args.task);
      const gate = db.prepare("SELECT id, options FROM gates WHERE task = ? AND answer IS NULL").get(task.number);
      if (!gate) throw new Refusal(`Task #${task.number} has no unanswered gate. Nothing was changed.`);
      const answer = gateText(args.answer, "answer");
      if (gate.options !== null && !(JSON.parse(String(gate.options)) as string[]).includes(answer)) {
        throw new Refusal("The answer is not one of the gate's options. Nothing was changed.");
      }
      const status = this.allCompleted(db, task.dependsOn) ? "ready" : "pending";
      db.prepare("UPDATE gates SET answer = ?, answered_at = ? WHERE id = ?").run(answer, new Date().toISOString(), gate.id!);
      db.prepare("UPDATE tasks SET status = ? WHERE number = ?").run(status, task.number);
      return `Task #${task.number} is now ${status}.`;
    }, args.task);
  }

  /** task-board::US-001/AC-04: the board in number order. */
  list(): string {
    return this.read((db) => {
      if (!db) return "The board has no tasks.";
      const tasks = this.tasks(db);
      if (tasks.length === 0) return "The board has no tasks.";
      const gates = new Map<number, string[]>();
      for (const row of db.prepare("SELECT task, question, options, answer FROM gates ORDER BY id").iterate()) {
        const number = Number(row.task);
        const lines = gates.get(number) ?? [];
        lines.push(`  gate: ${JSON.stringify(row.question)}`);
        if (row.options !== null) lines.push(`    options: ${String(row.options)}`);
        lines.push(`    answer: ${row.answer === null ? "(unanswered)" : JSON.stringify(row.answer)}`);
        gates.set(number, lines);
      }
      const held = new Map(this.heldBySlots(db).map((each) => [each.task, each]));
      const latest = db.prepare("SELECT slot, outcome, summary, reported_at FROM dispatches d JOIN reports r ON r.dispatch = d.id WHERE d.task = ? ORDER BY r.rowid DESC LIMIT 1");
      return tasks.map((task) => {
        const holder = held.get(task.number);
        const report = latest.get(task.number);
        return [describeTask(task), ...(gates.get(task.number) ?? [])].join("\n") + (holder ? `\n  slot: ${holder.slot} (${holder.reported ? "has reported it" : "on it"})` : "") + (report ? `\n  latest report: ${String(report.outcome)} from ${String(report.slot)} at ${String(report.reported_at)}: ${String(report.summary)}` : "");
      }).join("\n\n");
    });
  }

  /** The task each slot holds, by the slot's name (task-board::REQ-007); a slot that holds none is not in it. */
  held(): Map<string, HeldTask> {
    return this.read((db) => new Map(db === undefined ? [] : this.heldBySlots(db).map((held) => [held.slot, held])));
  }

  /** When the task that the slot is on was dispatched to it, in milliseconds since the epoch; undefined while it is on none. */
  dispatchedAt(slot: string): number | undefined {
    return this.read((db) => {
      const row = db?.prepare("SELECT dispatched_at FROM dispatches WHERE slot = ? AND ended_at IS NULL").get(slot);
      return row === undefined ? undefined : Date.parse(String(row.dispatched_at));
    });
  }

  // --- reading and changing the file ---

  private noticePath(dispatch: string): string {
    return join(this.path.replace(/\.sqlite$/, ".notices"), `${dispatch}.json`);
  }

  private changeAndClearNotices<T>(task: number, action: (db: DatabaseSync) => T) {
    const { result, reports } = this.change(db => {
      const result = action(db);
      const reports = db.prepare("SELECT id FROM dispatches WHERE task = ? AND ended_by = 'report'").all(task);
      return { result, reports };
    }, task);
    const failed: string[] = [];
    try { this.noticesGo?.(task); }
    catch (error) { failed.push(`The change stands, but the roster still records the task’s last dispatch for its slot: ${error instanceof Error ? error.message : String(error)}`); }
    // Only remove reports preceding this commit. A new dispatch may have reported since.
    const failures: string[] = [];
    for (const { id } of reports) {
      const path = this.noticePath(String(id));
      for (const file of [`${path}.pending`, path]) {
        try { unlinkSync(file); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "ENOTDIR") failures.push(error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (failures.length > 0) failed.push(`The change stands. The task’s earlier notices could not be removed: ${failures.join("; ")}. An earlier task report may still be reported.`);
    return { result, cleanupFailure: failed.length > 0 ? failed.join(" ") : undefined };
  }

  /** Runs `action` in one transaction on the board, created if it is missing, and commits it unless it throws. */
  private change<T>(action: (db: DatabaseSync) => T, existingTask?: number): T {
    return this.guarded(() => {
      if (!this.present()) {
        if (existingTask !== undefined) throw notOnTheBoard(existingTask);
        mkdirSync(dirname(this.path), { recursive: true });
        // Publish a closed, complete database without replacing one that a competing first writer just published.
        const temp = mkdtempSync(`${this.path}.`);
        try {
          const candidate = join(temp, "board.sqlite");
          const result = this.transaction(candidate, action, true);
          try {
            linkSync(candidate, this.path);
            this.committed();
            return result;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          }
        } finally {
          rmSync(temp, { recursive: true, force: true });
        }
      }
      const result = this.transaction(this.path, action, false);
      this.committed();
      return result;
    });
  }

  /** task-board::REQ-006/AC-01: tells the desktop app of a committed change to the board of a dispatcher session it started. */
  private committed(): void {
    if (this.dispatcher !== undefined && this.boardSocket !== undefined) sendBoardMessage(this.boardSocket, basename(this.path, ".sqlite"));
  }

  private present(): boolean {
    try {
      if (!lstatSync(this.path).isFile()) throw this.unusable("it is not a regular file");
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  private transaction<T>(path: string, action: (db: DatabaseSync) => T, fresh: boolean): T {
    const db = new DatabaseSync(path, { timeout: LOCK_WAIT_MS });
    try {
      if (fresh) db.exec("PRAGMA journal_mode=WAL");
      db.exec("BEGIN IMMEDIATE");
      if (fresh) this.initialize(db);
      else {
        this.inspect(db);
        addColumns(db);
      }
      const result = action(db);
      db.exec("COMMIT");
      return result;
    } finally {
      db.close(); // Closing rolls back any uncommitted transaction.
    }
  }

  private read<T>(action: (db: DatabaseSync | undefined) => T): T {
    return this.guarded(() => {
      if (!this.present()) return action(undefined);
      const db = new DatabaseSync(this.path, { readOnly: true, timeout: LOCK_WAIT_MS });
      try {
        db.exec("BEGIN");
        this.inspect(db);
        return action(db);
      } finally { db.close(); }
    });
  }

  /** Turns a failure of the database into the tool's error: a lock held too long, or a file that cannot be used. The file is not rewritten. */
  private guarded<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof Refusal) throw error;
      const { errcode, message } = error as { errcode?: number; message?: string };
      // SQLITE_BUSY and SQLITE_LOCKED: another writer held the lock for the whole wait.
      if (errcode === 5 || errcode === 6) {
        throw new BoardBusy(`The task board ${this.path} was locked by another writer for ${LOCK_WAIT_MS / 1000} seconds. Nothing was changed. You can retry this call.`);
      }
      throw this.unusable(`it cannot be read (${message ?? String(error)})`);
    }
  }

  private inspect(db: DatabaseSync): void {
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (version !== VERSION) throw this.unusable(`its user_version is ${version}, and this server reads version ${VERSION}`);
    if (db.prepare("PRAGMA journal_mode").get()!.journal_mode !== "wal") throw this.unusable("it is not in WAL mode");
    const rows = db.prepare("SELECT directory, dispatcher, next_number FROM board").all();
    if (rows.length !== 1) throw this.unusable("it does not hold exactly one board row");
    const { directory, dispatcher } = rows[0]!;
    if (directory !== this.directory) throw this.unusable(`it belongs to the directory ${JSON.stringify(directory)}`);
    if ((dispatcher ?? undefined) !== this.dispatcher) throw this.unusable(`it belongs to the dispatcher session ${JSON.stringify(dispatcher)}`);
    // A row outside the forms of the file makes the whole file one that cannot be read.
    const taskNumbers = new Set(this.tasks(db).map((task) => task.number));
    const strays = Number(db.prepare("SELECT count(*) AS n FROM dependencies WHERE task NOT IN (SELECT number FROM tasks) OR depends_on NOT IN (SELECT number FROM tasks)").get()!.n);
    if (strays > 0) throw this.unusable("a dependency in it names a task that is not on the board");
    if (db.prepare("SELECT 1 FROM dependencies GROUP BY task, depends_on HAVING count(*) > 1").get()) throw this.unusable("a dependency is repeated");
    const highest = db.prepare("SELECT coalesce(max(number), 0) AS n FROM tasks").get()!.n;
    if (rows[0]!.next_number !== Number(highest) + 1 || !Number.isSafeInteger(rows[0]!.next_number)) throw this.unusable("its next task number does not follow its highest number");
    if (db.prepare("PRAGMA foreign_key_check").get()) throw this.unusable("a row references a missing record");
    for (const row of db.prepare("SELECT created_at FROM tasks").iterate()) {
      if (!timestamp(row.created_at)) throw this.unusable("a creation time is not a UTC timestamp");
    }
    for (const row of db.prepare(`SELECT id, task, slot, dispatched_at, ended_at, ended_by, ${added(db, "dispatches")} FROM dispatches`).iterate()) {
      if (typeof row.task !== "number" || !taskNumbers.has(row.task)) throw this.unusable("a dispatch references a missing task");
      if (typeof row.id !== "string" || !/^[0-9a-f]{12}$/.test(row.id) || typeof row.slot !== "string" || !SLOT_NAME.test(row.slot) || !timestamp(row.dispatched_at) ||
          !(row.ended_at === null && row.ended_by === null || timestamp(row.ended_at) && ["report", "status", "dispatch", "clear", "recycle", "close", "release"].includes(String(row.ended_by))) ||
          !(row.session_id === null || isSessionId(row.session_id)) || !(row.left_at === null || row.ended_by === "report" && timestamp(row.left_at))) throw this.unusable("a dispatch is not in the expected form");
    }
    if (db.prepare("SELECT task FROM dispatches WHERE ended_at IS NULL GROUP BY task HAVING count(*) > 1").get()) throw this.unusable("a task has more than one dispatch in force");
    for (const row of db.prepare(`SELECT outcome, summary, reported_at, ended_by, ${added(db, "reports")} FROM reports LEFT JOIN dispatches ON dispatches.id = reports.dispatch`).iterate()) {
      if (row.ended_by !== "report" || !(row.outcome === "succeeded" || row.outcome === "failed") || typeof row.summary !== "string" || !row.summary.trim() || [...row.summary].length > 2000 || !timestamp(row.reported_at) ||
          !(row.session_id === null || isSessionId(row.session_id)) || !(row.status_set_at === null || timestamp(row.status_set_at))) throw this.unusable("a report is not in the expected form");
    }
    if (db.prepare(`SELECT number FROM tasks WHERE (status = 'gated') !=
      (number IN (SELECT task FROM gates WHERE answer IS NULL))`).get()) throw this.unusable("a task's status and its unanswered gate disagree");
    if (db.prepare(`SELECT number FROM tasks WHERE (status = 'dispatched') !=
      (number IN (SELECT task FROM dispatches WHERE ended_at IS NULL))`).get()) throw this.unusable("a task's status and its dispatch in force disagree");
    if (db.prepare(`SELECT number FROM tasks WHERE status = 'awaiting_acceptance' AND number NOT IN
      (SELECT d.task FROM reports r JOIN dispatches d ON d.id = r.dispatch)`).get()) throw this.unusable("a task awaiting acceptance has no report");
    for (const row of db.prepare("SELECT id,task,question,options,put_at,answer,answered_at FROM gates").iterate()) {
      if (typeof row.task !== "number" || !taskNumbers.has(row.task)) throw this.unusable("a gate references a missing task");
      const options: unknown = row.options === null ? null : JSON.parse(String(row.options));
      if (typeof row.question !== "string" || !row.question.trim() || !timestamp(row.put_at) ||
          !(row.options === null || Array.isArray(options) && options.length >= 2 && options.every((o: unknown) => typeof o === "string")) ||
          !(row.answer === null && row.answered_at === null || typeof row.answer === "string" && row.answer.trim() && timestamp(row.answered_at) && (row.options === null || Array.isArray(options) && options.includes(row.answer)))) throw this.unusable("a gate is not in the expected form");
    }
  }

  private initialize(db: DatabaseSync): void {
    db.exec(TABLES);
    addColumns(db);
    db.prepare("INSERT INTO board (directory, dispatcher, next_number) VALUES (?, ?, 1)").run(this.directory, this.dispatcher ?? null);
    db.exec(`PRAGMA user_version = ${VERSION}`);
  }

  private unusable(reason: string): Refusal {
    return new Refusal(`The task board ${this.path} cannot be used: ${reason}. It was left unchanged.`);
  }

  // --- queries ---

  private tasks(db: DatabaseSync): Task[] {
    const dependencies = new Map<number, number[]>();
    for (const row of db.prepare("SELECT task, depends_on FROM dependencies ORDER BY depends_on").all()) {
      const list = dependencies.get(Number(row.task)) ?? [];
      list.push(Number(row.depends_on));
      dependencies.set(Number(row.task), list);
    }
    return db.prepare("SELECT number, title, description, tier, status FROM tasks ORDER BY number").all().map((row) => this.toTask(row, dependencies.get(Number(row.number)) ?? []));
  }

  private task(db: DatabaseSync, number: number): Task | undefined {
    const row = db.prepare("SELECT number, title, description, tier, status FROM tasks WHERE number = ?").get(number);
    if (row === undefined) return undefined;
    const dependsOn = db.prepare("SELECT depends_on FROM dependencies WHERE task = ? ORDER BY depends_on").all(number).map((dependency) => Number(dependency.depends_on));
    return this.toTask(row, dependsOn);
  }

  private toTask(row: Row, dependsOn: number[]): Task {
    const { number, title, description, tier, status } = row;
    const valid =
      typeof number === "number" && Number.isSafeInteger(number) && number > 0 &&
      typeof title === "string" && title.trim() !== "" &&
      (description === null || typeof description === "string") &&
      (tier === null || TIERS.includes(tier as Tier)) &&
      STATUSES.includes(status as Status);
    if (!valid) throw this.unusable("a task in it is not in the expected form");
    return { number, title, description, tier: tier as Tier | null, status: status as Status, dependsOn };
  }

  /**
   * The slots that hold a task, each with that task, by the records (task-board, "Task status and records"). The desktop
   * app applies the same rule to the same file (`desktop/src-tauri/src/task_board/held.rs`).
   */
  private heldBySlots(db: DatabaseSync): HeldTask[] {
    // The latest dispatch of a slot, and of a task, is the last one written: the one with the greatest rowid.
    const latestOfSlot = new Map<unknown, Row>();
    const latestOfTask = new Map<unknown, Row>();
    // Beside the dispatch's own `session_id`.
    const reportedIn = columnsOf(db, "reports").has("session_id") ? "reports.session_id" : "NULL";
    for (const row of db.prepare(`SELECT id, task, slot, status, ended_at, outcome, reported_at, ${reportedIn} AS reported_in, ${added(db, "dispatches")}
      FROM dispatches JOIN tasks ON tasks.number = task LEFT JOIN reports ON reports.dispatch = id ORDER BY dispatches.rowid`).iterate()) {
      latestOfSlot.set(row.slot, row);
      latestOfTask.set(row.task, row);
    }
    const answered = db.prepare("SELECT task, answered_at FROM gates WHERE answered_at IS NOT NULL").all();
    /** Whether the task of the reported dispatch `row` still is as its report, or a gate put on it since, left it. */
    const reported = (row: Row): boolean => {
      if (row.reported_at === null || row.left_at !== null || latestOfTask.get(row.task) !== row) return false;
      if (row.status === "awaiting_acceptance" || row.status === "gated") return true;
      if (row.status === "failed") return row.outcome === "failed";
      return (row.status === "ready" || row.status === "pending") && answered.some((gate) => gate.task === row.task && moment(gate.answered_at) > moment(row.reported_at));
    };
    return [...latestOfSlot.values()]
      .filter((row) => row.ended_at === null || reported(row))
      .map((row) => {
        const reported = row.ended_at !== null;
        // Both columns hold a session ID or null, as `inspect` has checked.
        return { slot: String(row.slot), task: Number(row.task), dispatch: String(row.id), reported, conversation: (reported ? row.reported_in : row.session_id) as string | null };
      });
  }

  /** Records that the tasks of `held` that were reported have left their slots now (task-board::REQ-007/AC-02). */
  private leave(db: DatabaseSync, held: HeldTask[]): void {
    for (const { dispatch, reported } of held) {
      if (reported) db.prepare("UPDATE dispatches SET left_at = ? WHERE id = ?").run(new Date().toISOString(), dispatch);
    }
  }

  /**
   * Records that a task whose latest dispatch ended by its report has left that dispatch's slot, where nothing records it
   * yet. An earlier version did not: after a change to the task that this version makes, its slot could count as holding
   * it again.
   */
  private recordLeft(db: DatabaseSync, task: number, at: string): void {
    db.prepare(`UPDATE dispatches SET left_at = ? WHERE left_at IS NULL AND ended_by = 'report' AND rowid =
      (SELECT max(rowid) FROM dispatches WHERE task = ?)`).run(at, task);
  }

  /** Whether every task in `numbers` is `completed`. */
  private allCompleted(db: DatabaseSync, numbers: number[]): boolean {
    return numbers.every((number) => this.task(db, number)?.status === "completed");
  }

  /** Whether `target` is `from` or a task that `from` depends on, directly or through other tasks. */
  private reaches(db: DatabaseSync, from: number, target: number): boolean {
    const seen = new Set<number>();
    const pending = [from];
    while (pending.length > 0) {
      const number = pending.pop()!;
      if (number === target) return true;
      if (seen.has(number)) continue;
      seen.add(number);
      for (const row of db.prepare("SELECT depends_on FROM dependencies WHERE task = ?").all(number)) pending.push(Number(row.depends_on));
    }
    return false;
  }
}

/** What a query selects for the columns of `ADDED` in `table`: null for one that the file lacks. */
function added(db: DatabaseSync, table: Extended): string {
  const present = columnsOf(db, table);
  return ADDED[table].map((column) => `${present.has(column) ? `${table}.${column}` : "NULL"} AS ${column}`).join(", ");
}

/** Adds the columns of `ADDED` that the tables of `db` lack, within the transaction `db` is in. */
function addColumns(db: DatabaseSync): void {
  for (const table of ["dispatches", "reports"] as const) {
    const present = columnsOf(db, table);
    for (const column of ADDED[table]) if (!present.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
}

function columnsOf(db: DatabaseSync, table: Extended): Set<unknown> {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_FORM.test(value);
}

/** The session ID `listed` as the board records a conversation: null where the session listing gave none in the form of one. */
function conversation(listed: string | null | undefined): string | null {
  return isSessionId(listed) ? listed : null;
}

/** Compare the calendar fields too: Date.parse normalizes 30 February to a day in March. */
function timestamp(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

/** The moment that `time` names, a value that `timestamp` takes, as a text that orders as time does: its whole seconds, and its fraction without the zeros at its end. */
function moment(time: unknown): string {
  const [whole, fraction = ""] = String(time).replace(/(?:Z|\+00:00)$/, "").split(".");
  return `${whole}.${fraction.replace(/0+$/, "")}`;
}

function checkUnicode(text: string, field: string): void {
  if (/\p{Surrogate}/u.test(text)) throw new Refusal(`The ${field} is not well-formed Unicode. Nothing was changed.`);
}

function checkDescription(text: string): string | null {
  checkUnicode(text, "description");
  return text.trim() === "" ? null : text;
}

function checkTitle(title: string): string {
  checkUnicode(title, "title");
  const trimmed = title.trim();
  if (trimmed === "") throw new Refusal("The title is empty. Nothing was changed.");
  return trimmed;
}

function checkTier(tier: string): Tier {
  if (!TIERS.includes(tier as Tier)) throw new Refusal(`"${tier}" is not a risk tier: use light, standard or core. Nothing was changed.`);
  return tier as Tier;
}

function gateText(text: string, field: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new Refusal(`The gate ${field} is empty. Nothing was changed.`);
  checkUnicode(text, `gate ${field}`);
  return trimmed;
}

function notOnTheBoard(number: number): Refusal {
  return new Refusal(`#${number} is not on the board. Nothing was changed.`);
}

function numbers(list: number[]): string {
  return list.map((number) => `#${number}`).join(", ");
}

function describeTask(task: Task): string {
  const lines = [`#${task.number} ${task.title}`, `  status: ${task.status}`];
  if (task.tier !== null) lines.push(`  tier: ${task.tier}`);
  if (task.dependsOn.length > 0) lines.push(`  depends on: ${numbers(task.dependsOn)}`);
  if (task.description !== null) lines.push(`  description: ${task.description.replace(/\n/g, "\n    ")}`);
  return lines.join("\n");
}
