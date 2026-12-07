// A pool's task board (docs/specs/task-board.md): a SQLite database that the plugin's servers change, each change in one
// transaction (task-board::CON-001, ADR-0012). Every operation opens the file, acts and closes it, so that no state is
// kept between two calls and every process sees what the others committed.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { groupKey, poolKey } from "../plugin/hooks/pool-rule.ts";
import { Refusal } from "./validate.ts";

/** The board's file for a pool: under `pool-boards` for a dispatcher session the start-up command started, else under `group-boards` (task-board, "Board file"). */
export function boardPath(root: string, directory: string, dispatcher?: string): string {
  return dispatcher === undefined ? join(root, "pool-boards", `${poolKey(directory)}.sqlite`) : join(root, "group-boards", `${groupKey(directory, dispatcher)}.sqlite`);
}

/** task-board::REQ-005: how long a change waits for another writer's lock. */
export const LOCK_WAIT_MS = 5000;

const VERSION = 1;
const STATUSES = ["pending", "ready", "dispatched", "awaiting_acceptance", "gated", "failed", "completed"] as const;
type Status = (typeof STATUSES)[number];
const TIERS = ["light", "standard", "core"] as const;
type Tier = (typeof TIERS)[number];

const SCHEMA = `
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

type Row = Record<string, unknown>;

type Task = { number: number; title: string; description: string | null; tier: Tier | null; status: Status; dependsOn: number[] };

/** The tasks of one pool and the operations of the dispatcher session on them. Every operation returns the tool's text or throws a `Refusal`. */
export class TaskBoard {
  readonly path: string;
  private readonly directory: string;
  private readonly dispatcher: string | undefined;

  constructor(path: string, directory: string, dispatcher?: string) {
    this.path = path;
    this.directory = directory;
    this.dispatcher = dispatcher;
  }

  /** task-board::US-001/AC-01 and AC-02. */
  create(args: { title: string; description?: string; dependsOn?: number[]; tier?: string }): string {
    const title = checkTitle(args.title);
    const tier = args.tier === undefined ? null : checkTier(args.tier);
    const description = args.description === undefined || args.description.trim() === "" ? null : args.description;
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
    const tier = args.tier === undefined ? undefined : args.tier === "none" ? null : checkTier(args.tier);
    const dependsOn = args.dependsOn === undefined ? undefined : [...new Set(args.dependsOn)];
    if (!existsSync(this.path)) throw notOnTheBoard(args.task);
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
      if (args.description !== undefined) db.prepare("UPDATE tasks SET description = ? WHERE number = ?").run(args.description.trim() === "" ? null : args.description, task.number);
      if (tier !== undefined) db.prepare("UPDATE tasks SET tier = ? WHERE number = ?").run(tier, task.number);
      return `Task #${task.number} was changed, ${this.task(db, task.number)!.status}.`;
    });
  }

  /** task-board::US-004/AC-01 to AC-03. */
  setStatus(args: { task: number; status: string }): string {
    const requested = args.status;
    if (requested !== "completed" && requested !== "failed" && requested !== "ready") {
      throw new Refusal(`"${requested}" is not a status task_status sets: use completed, failed or ready. Nothing was changed.`);
    }
    if (!existsSync(this.path)) throw notOnTheBoard(args.task);
    return this.change((db) => {
      const task = this.task(db, args.task);
      if (task === undefined) throw notOnTheBoard(args.task);
      const status: Status = requested === "ready" ? (this.allCompleted(db, task.dependsOn) ? "ready" : "pending") : requested;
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
  }

  /** task-board::US-001/AC-04: the board in number order. */
  list(): string {
    return this.read((db) => {
      const tasks = db === undefined ? [] : this.tasks(db);
      if (tasks.length === 0) return "The board has no tasks.";
      return tasks.map(describeTask).join("\n\n");
    });
  }

  // --- reading and changing the file ---

  /** Runs `action` in one transaction on the board, created if it is missing, and commits it unless it throws. */
  private change<T>(action: (db: DatabaseSync) => T): T {
    return this.guarded(() => {
      mkdirSync(dirname(this.path), { recursive: true });
      const db = new DatabaseSync(this.path, { timeout: LOCK_WAIT_MS });
      try {
        if (this.inspect(db) === "new") db.exec("PRAGMA journal_mode = WAL");
        db.exec("BEGIN IMMEDIATE");
        try {
          if (this.inspect(db) === "new") this.initialize(db);
          const result = action(db);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // The transaction is already over; the error that ended it is the one to report.
          }
          throw error;
        }
      } finally {
        db.close();
      }
    });
  }

  /** Runs `action` on a snapshot of the board, or on `undefined` where the file is missing or holds no board yet. */
  private read<T>(action: (db: DatabaseSync | undefined) => T): T {
    if (!existsSync(this.path)) return action(undefined);
    return this.guarded(() => {
      const db = new DatabaseSync(this.path, { timeout: LOCK_WAIT_MS });
      try {
        if (this.inspect(db) === "new") return action(undefined);
        db.exec("BEGIN");
        try {
          return action(db);
        } finally {
          db.exec("COMMIT");
        }
      } finally {
        db.close();
      }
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
        throw new Refusal(`The task board ${this.path} was locked by another writer for ${LOCK_WAIT_MS / 1000} seconds. Nothing was changed.`);
      }
      throw this.unusable(`it cannot be read (${message ?? String(error)})`);
    }
  }

  /** `new` for a database with nothing in it, which the next change makes a board; refuses what is not a board this server reads. */
  private inspect(db: DatabaseSync): "new" | "board" {
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    const objects = Number(db.prepare("SELECT count(*) AS n FROM sqlite_master").get()!.n);
    if (version === 0 && objects === 0) return "new";
    if (version !== VERSION) throw this.unusable(`its user_version is ${version}, and this server reads version ${VERSION}`);
    const rows = db.prepare("SELECT directory, dispatcher FROM board").all();
    if (rows.length !== 1) throw this.unusable("it does not hold exactly one board row");
    const { directory, dispatcher } = rows[0]!;
    if (directory !== this.directory) throw this.unusable(`it belongs to the directory ${JSON.stringify(directory)}`);
    if ((dispatcher ?? undefined) !== this.dispatcher) throw this.unusable(`it belongs to the dispatcher session ${JSON.stringify(dispatcher)}`);
    // A row outside the forms of the file makes the whole file one that cannot be read.
    this.tasks(db);
    const strays = Number(db.prepare("SELECT count(*) AS n FROM dependencies WHERE task NOT IN (SELECT number FROM tasks) OR depends_on NOT IN (SELECT number FROM tasks)").get()!.n);
    if (strays > 0) throw this.unusable("a dependency in it names a task that is not on the board");
    return "board";
  }

  private initialize(db: DatabaseSync): void {
    db.exec(SCHEMA);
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
      typeof number === "number" &&
      typeof title === "string" &&
      (description === null || typeof description === "string") &&
      (tier === null || TIERS.includes(tier as Tier)) &&
      STATUSES.includes(status as Status);
    if (!valid) throw this.unusable("a task in it is not in the expected form");
    return { number, title, description, tier: tier as Tier | null, status: status as Status, dependsOn };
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

function checkTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed === "") throw new Refusal("The title is empty. Nothing was changed.");
  return trimmed;
}

function checkTier(tier: string): Tier {
  if (!TIERS.includes(tier as Tier)) throw new Refusal(`"${tier}" is not a risk tier: use light, standard or core. Nothing was changed.`);
  return tier as Tier;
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
