/**
 * The task board's rules (docs/specs/task-board.md) on a real SQLite file in a temporary directory: the board's own
 * Tests exercise its operations, the file and the lock. That the tools reach them is covered in `mcp.test.ts`.
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCK_WAIT_MS, TaskBoard, boardPath } from "../src/board.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

afterEach(cleanUpTemporaryDirectories);

function setUp(dispatcher?: string) {
  const root = temporaryDirectory();
  const directory = join(root, "project");
  const path = boardPath(join(root, "state"), directory, dispatcher);
  const board = new TaskBoard(path, directory, dispatcher);
  const refusal = (action: () => unknown): string => {
    try {
      action();
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("the operation was not refused");
  };
  /** The tasks as the file holds them, read by another connection. */
  const rows = (sql = "SELECT number, status FROM tasks ORDER BY number") => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare(sql).all().map((row) => ({ ...row }));
    } finally {
      db.close();
    }
  };
  const statuses = () => rows().map((row) => `${String(row.number)}:${String(row.status)}`);
  return { board, path, directory, refusal, rows, statuses, root };
}

describe("task title and description text", () => {
  it.each(["title", "description"])("refuses a malformed %s without changing or creating a board", field => {
    const { board, path, refusal } = setUp();
    const invalid = { title: "Changed", description: "Changed description", [field]: "a\ud800b" };
    const reason = `The ${field} is not well-formed Unicode`;
    const empty = board.list();
    expect(refusal(() => board.create(invalid))).toContain(reason);
    expect(board.list()).toBe(empty);
    expect(existsSync(path)).toBe(false);
    board.create({ title: "Original", description: "Original description" });
    const before = board.list();
    expect(refusal(() => board.create(invalid))).toContain(reason);
    expect(board.list()).toBe(before);
    expect(refusal(() => board.update({ task: 1, ...invalid }))).toContain(reason);
    expect(board.list()).toBe(before);
  });

  it("lists supplementary characters in both fields after creation and update", () => {
    const { board } = setUp();
    board.create({ title: "A🌱", description: "B𐐀" });
    expect(board.list()).toBe("#1 A🌱\n  status: ready\n  description: B𐐀");
    board.update({ task: 1, title: "C𐐀", description: "D🌱" });
    expect(board.list()).toBe("#1 C𐐀\n  status: ready\n  description: D🌱");
  });
});

describe("task_create", () => {
  // task-board::US-001/AC-01
  it("numbers tasks from 1 and makes a task ready unless one of its dependencies is not completed", () => {
    const { board, statuses } = setUp();

    expect(board.create({ title: "No dependency" })).toBe("Task #1 was added, ready.");
    expect(board.create({ title: "On an uncompleted one", dependsOn: [1] })).toBe("Task #2 was added, pending.");
    board.setStatus({ task: 1, status: "completed" });
    expect(board.create({ title: "On a completed one", dependsOn: [1] })).toBe("Task #3 was added, ready.");
    expect(board.create({ title: "On both", dependsOn: [1, 2, 1] })).toBe("Task #4 was added, pending.");

    expect(statuses()).toEqual(["1:completed", "2:ready", "3:ready", "4:pending"]);
  });

  // task-board::US-001/AC-01: one more than the highest number the board has ever given
  it("never gives a number twice, also after refused creates", () => {
    const { board, refusal } = setUp();
    board.create({ title: "one" });
    refusal(() => board.create({ title: "", dependsOn: [] }));
    refusal(() => board.create({ title: "bad", dependsOn: [7] }));

    expect(board.create({ title: "two" })).toBe("Task #2 was added, ready.");
  });

  // task-board::US-001/AC-02
  it.each([
    { what: "an empty title", args: { title: "" }, reason: "The title is empty" },
    { what: "a title of white space", args: { title: "  \n" }, reason: "The title is empty" },
    { what: "a dependency that names no task", args: { title: "x", dependsOn: [1, 5] }, reason: "#5 is not on the board" },
    { what: "a tier outside the three", args: { title: "x", tier: "heavy" }, reason: '"heavy" is not a risk tier' },
  ])("refuses $what and adds nothing", ({ args, reason }) => {
    const { board, refusal, statuses } = setUp();
    board.create({ title: "existing" });
    const before = board.list();

    expect(refusal(() => board.create(args))).toContain(reason);

    expect(board.list()).toBe(before);
    expect(statuses()).toEqual(["1:ready"]);
  });

  // task-board::REQ-001
  it("creates the board file at the pool's path with the first create, not with a listing", () => {
    const { board, path, rows, root } = setUp();

    expect(board.list()).toBe("The board has no tasks.");
    expect(() => readFileSync(path)).toThrow(/ENOENT/);
    board.create({ title: "first" });

    expect(rows("SELECT directory, dispatcher, next_number FROM board")).toEqual([{ directory: join(root, "project"), dispatcher: null, next_number: 2 }]);
    expect(rows("PRAGMA user_version")).toEqual([{ user_version: 1 }]);
    expect(rows("PRAGMA journal_mode")).toEqual([{ journal_mode: "wal" }]);
  });

  // task-board, "Board file"
  it("keeps the board of a dispatcher the desktop app started under group-boards, and the start-up command's under pool-boards", () => {
    const { path: app } = setUp("atlas.d1");
    const { path: startUp } = setUp();

    expect(app).toMatch(/\/group-boards\/[0-9a-f]{16}\.sqlite$/);
    expect(startUp).toMatch(/\/pool-boards\/[0-9a-f]{16}\.sqlite$/);
  });
});

describe("dispatches", () => {
  it("refuses stale IDs after manual settlement and redispatch to the same slot, and lists the last report written even if the clock moves backwards", ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { board } = setUp();
    board.create({ title: "Review" });
    const first = board.dispatch(1, "worker");
    board.setStatus({ task: 1, status: "failed" });
    const second = board.dispatch(1, "worker");
    const report = (dispatch: string, summary: string) => board.report({ dispatch, outcome: "succeeded", summary }, "worker", "01234567-0123-4123-8123-0123456789ab");
    expect(() => report(first.id, "stale")).toThrow(/has ended/);
    vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
    report(second.id, "first result");
    const third = board.dispatch(1, "worker");
    const before = board.list();
    expect(before).toContain("slot: worker");
    expect(before).toContain("2026-12-08T10:00:00.000Z: first result");
    expect(() => report(second.id, "duplicate")).toThrow(/has ended/);
    expect(board.list()).toBe(before);
    vi.setSystemTime(new Date("2026-12-08T09:00:00Z"));
    report(third.id, "second result");
    expect(board.list()).toContain("2026-12-08T09:00:00.000Z: second result");
    expect(board.list()).not.toContain("first result");
    board.setStatus({ task: 1, status: "completed" });
    expect(() => board.dispatch(1, "worker")).toThrow(/is completed/);
  });

  it("keeps the dependent's slot when a prerequisite reopens, until the dispatcher settles the task", () => {
    const { board } = setUp();
    board.create({ title: "base" });
    board.create({ title: "follow-up", dependsOn: [1] });
    board.setStatus({ task: 1, status: "completed" });
    const dispatch = board.dispatch(2, "worker");
    expect(dispatch.id).toMatch(/^[0-9a-f]{12}$/);
    expect(dispatch.text).toContain(`#2 follow-up`);
    expect(dispatch.text).toContain(`task_report naming dispatch ${dispatch.id}`);
    board.setStatus({ task: 1, status: "ready" });
    expect(board.list()).toMatch(/#2 follow-up\n {2}status: dispatched[\s\S]*slot: worker/);
    expect(() => board.dispatch(1, "worker")).toThrow(/already holds task #2/);
    board.setStatus({ task: 2, status: "ready" });
    expect(board.list()).not.toContain("slot: worker");
    expect(() => board.dispatch(2, "worker")).toThrow(/uncompleted dependency/);
    expect(board.dispatch(1, "worker").taskName).toBe("#1 base");
  });
});

describe("task_update", () => {
  // task-board::US-001/AC-03
  it("changes the title, the description and the tier, and removes the description and the tier", () => {
    const { board } = setUp();
    board.create({ title: " Old ", description: "  ", tier: "core" });
    expect(board.list()).toBe("#1 Old\n  status: ready\n  tier: core");

    board.update({ task: 1, title: " New ", description: "different", tier: "light" });
    expect(board.list()).toBe("#1 New\n  status: ready\n  tier: light\n  description: different");
    board.update({ task: 1, description: "  ", tier: "none" });

    expect(board.list()).toBe("#1 New\n  status: ready");
  });

  // task-board::US-001/AC-03
  it("makes a pending or ready task pending or ready again after a change of dependencies, and leaves a task in another status", () => {
    const { board, statuses } = setUp();
    board.create({ title: "a" });
    board.create({ title: "b", dependsOn: [1] });
    board.create({ title: "c" });
    board.create({ title: "d" });
    board.setStatus({ task: 4, status: "failed" });

    board.update({ task: 2, dependsOn: [] });
    board.update({ task: 3, dependsOn: [1] });
    board.update({ task: 4, dependsOn: [1] });

    expect(statuses()).toEqual(["1:ready", "2:ready", "3:pending", "4:failed"]);
  });

  // task-board::US-001/AC-03
  it.each([
    { what: "a dependency on itself", task: 1, dependsOn: [1], reason: "#1 cannot depend on itself" },
    { what: "a direct cycle", task: 1, dependsOn: [2], reason: "#2 already depends on #1" },
    { what: "an indirect cycle", task: 1, dependsOn: [3], reason: "#3 already depends on #1" },
    { what: "a task that is not on the board", task: 1, dependsOn: [8], reason: "#8 is not on the board" },
    { what: "a task that is not on the board as the one to change", task: 9, dependsOn: [], reason: "#9 is not on the board" },
  ])("refuses $what and changes nothing", ({ task, dependsOn, reason }) => {
    const { board, refusal } = setUp();
    board.create({ title: "one" });
    board.create({ title: "two", dependsOn: [1] });
    board.create({ title: "three", dependsOn: [2] });
    const before = board.list();

    expect(refusal(() => board.update({ task, dependsOn }))).toContain(reason);

    expect(board.list()).toBe(before);
  });

  it("refuses an update that gives nothing to change, an empty title and a tier outside the three, and changes nothing", () => {
    const { board, refusal } = setUp();
    board.create({ title: "one" });
    const before = board.list();

    expect(refusal(() => board.update({ task: 1 }))).toContain("at least one");
    expect(refusal(() => board.update({ task: 1, title: " " }))).toContain("The title is empty");
    expect(refusal(() => board.update({ task: 1, title: "kept?", tier: "huge" }))).toContain("not a risk tier");

    expect(board.list()).toBe(before);
  });
});

describe("board", () => {
  // task-board::US-001/AC-04
  it("lists every task in number order with the fields this server writes", () => {
    const { board } = setUp();
    board.create({ title: "Alpha", description: "line one\nline two", tier: "standard" });
    board.create({ title: "Beta", dependsOn: [1] });
    board.create({ title: "Gamma", dependsOn: [2, 1], tier: "core" });
    board.update({ task: 2, title: "Beta!" });

    expect(board.list()).toBe(
      [
        "#1 Alpha\n  status: ready\n  tier: standard\n  description: line one\n    line two",
        "#2 Beta!\n  status: pending\n  depends on: #1",
        "#3 Gamma\n  status: pending\n  tier: core\n  depends on: #1, #2",
      ].join("\n\n"),
    );
  });
});

describe("decision gates", () => {
  describe.each([
    ["putGate", (board: TaskBoard) => board.putGate({ task: 9, question: "Proceed?" })],
    ["answerGate", (board: TaskBoard) => board.answerGate({ task: 9, answer: "Yes" })],
  ] as const)("%s on an unknown task", (_name, call) => {
    it("refuses without creating a missing board file", () => {
      const { board, path } = setUp();
      expect(() => call(board)).toThrow("#9 is not on the board");
      expect(existsSync(path)).toBe(false);
    });

    it("refuses without changing an existing board", () => {
      const { board } = setUp();
      board.create({ title: "Other task" });
      const before = board.list();
      expect(() => call(board)).toThrow("#9 is not on the board");
      expect(board.list()).toBe(before);
    });
  });

  it.each(["ready", "failed", "pending"])("holds a %s task until its decision", (initial) => {
    const { board } = setUp();
    board.create({ title: "Base" });
    board.create({ title: "Target", dependsOn: initial === "pending" ? [1] : [] });
    if (initial === "failed") board.setStatus({ task: 2, status: "failed" });
    board.putGate({ task: 2, question: "Which version?" });
    expect(board.list()).toContain("#2 Target\n  status: gated");
    if (initial === "ready") board.update({ task: 2, dependsOn: [1] });
    if (initial === "pending") board.setStatus({ task: 1, status: "completed" });
    board.answerGate({ task: 2, answer: "The next version" });
    const listed = board.list();
    expect(listed).toContain(`#2 Target\n  status: ${initial === "ready" ? "pending" : "ready"}`);
    expect(listed).toContain('answer: "The next version"');
  });

  it.each([
    ["completed", "Next?", undefined, /completed/],
    ["gated", "Again?", undefined, /gated/],
    ["ready", "  ", undefined, /question.*empty/],
    ["ready", "Next?", ["only"], /at least two/],
    ["ready", "Next?", ["valid", "  "], /option.*empty/],
    ["ready", "Next?", ["valid", "\ud800"], /Unicode/],
    ["ready", "\udc00", undefined, /Unicode/],
  ] as const)("refuses an invalid gate (%s, %j, %j) without changing the board", (initial, question, choices, reason) => {
    const { board } = setUp();
    board.create({ title: "Target" });
    if (initial === "completed") board.setStatus({ task: 1, status: "completed" });
    if (initial === "gated") board.putGate({ task: 1, question: "Original?" });
    const before = board.list();
    expect(() => board.putGate({ task: 1, question, ...(choices && { options: [...choices] }) })).toThrow(reason);
    expect(board.list()).toBe(before);
  });

  it("refuses a manual status while a gate is open", () => {
    const { board } = setUp();
    board.create({ title: "Target" });
    board.putGate({ task: 1, question: "Proceed?" });
    const before = board.list();
    expect(() => board.setStatus({ task: 1, status: "completed" })).toThrow(/gated/);
    expect(board.list()).toBe(before);
  });

  it.each([
    ["absent", "yes", /no unanswered gate/], ["open", " ", /answer.*empty/],
    ["open", "\ud800", /Unicode/], ["open", "YES", /not one of/], ["answered", "no", /no unanswered gate/],
  ] as const)("refuses answer %j / %j without changing the board", (gate, answer, reason) => {
    const { board } = setUp();
    board.create({ title: "Target" });
    if (gate !== "absent") board.putGate({ task: 1, question: "Proceed?", options: ["yes", "no"] });
    if (gate === "answered") board.answerGate({ task: 1, answer: "yes" });
    const before = board.list();
    expect(() => board.answerGate({ task: 1, answer })).toThrow(reason);
    expect(board.list()).toBe(before);
  });
});

describe("task_status", () => {
  // task-board::US-004/AC-01
  it("sets completed and failed, and sets ready only where every dependency is completed", () => {
    const { board, statuses } = setUp();
    board.create({ title: "a" });
    board.create({ title: "b", dependsOn: [1] });

    expect(board.setStatus({ task: 2, status: "ready" })).toBe("Task #2 is now pending.");
    expect(board.setStatus({ task: 1, status: "failed" })).toBe("Task #1 is now failed.");
    expect(board.setStatus({ task: 1, status: "completed" })).toBe("Task #1 is now completed. #2 is ready.");

    expect(statuses()).toEqual(["1:completed", "2:ready"]);
  });

  it("refuses a status it does not set and a task that is not on the board, and changes nothing", () => {
    const { board, refusal, statuses } = setUp();
    expect(refusal(() => board.setStatus({ task: 1, status: "completed" }))).toContain("#1 is not on the board");
    board.create({ title: "a" });

    expect(refusal(() => board.setStatus({ task: 1, status: "gated" }))).toContain("use completed, failed or ready");
    expect(refusal(() => board.setStatus({ task: 2, status: "completed" }))).toContain("#2 is not on the board");

    expect(statuses()).toEqual(["1:ready"]);
  });

  // task-board::US-004/AC-02
  it("makes the pending dependents of a completed task ready only when all their dependencies are completed", () => {
    const { board, statuses } = setUp();
    board.create({ title: "a" });
    board.create({ title: "b" });
    board.create({ title: "needs a" , dependsOn: [1] });
    board.create({ title: "needs a and b", dependsOn: [1, 2] });
    board.create({ title: "unrelated", dependsOn: [2] });

    board.setStatus({ task: 1, status: "completed" });

    expect(statuses()).toEqual(["1:completed", "2:ready", "3:ready", "4:pending", "5:pending"]);
    board.setStatus({ task: 2, status: "completed" });
    expect(statuses()).toEqual(["1:completed", "2:completed", "3:ready", "4:ready", "5:ready"]);
  });

  // task-board::US-004/AC-03
  it.each(["ready", "failed"])("sends the ready dependents of a completed task back to pending when it is set %s, and leaves the others", (status) => {
    const { board, statuses } = setUp();
    board.create({ title: "base" });
    board.setStatus({ task: 1, status: "completed" });
    for (const title of ["ready", "completed", "failed"]) board.create({ title, dependsOn: [1] });
    board.setStatus({ task: 3, status: "completed" });
    board.setStatus({ task: 4, status: "failed" });
    board.create({ title: "pending on the failed one", dependsOn: [1, 4] });

    board.setStatus({ task: 1, status });

    expect(statuses()).toEqual(["1:" + (status === "ready" ? "ready" : "failed"), "2:pending", "3:completed", "4:failed", "5:pending"]);
  });
});

describe("task_status on a completed task that gains an uncompleted dependency", () => {
  // task-board::US-004/AC-03: ready gives pending here, and the ready dependents still go back to pending
  it("sends the ready dependents back to pending when setting it ready gives pending", () => {
    const { board, statuses } = setUp();
    board.create({ title: "base" });
    board.create({ title: "other" });
    board.create({ title: "middle", dependsOn: [1] });
    board.create({ title: "top", dependsOn: [3] });
    board.setStatus({ task: 1, status: "completed" });
    board.setStatus({ task: 3, status: "completed" });
    expect(statuses()).toEqual(["1:completed", "2:ready", "3:completed", "4:ready"]);
    board.update({ task: 3, dependsOn: [1, 2] });

    expect(board.setStatus({ task: 3, status: "ready" })).toBe("Task #3 is now pending. #4 is pending again.");

    expect(statuses()).toEqual(["1:completed", "2:ready", "3:pending", "4:pending"]);
  });
});

describe("the board file", () => {
  // task-board, "Failure modes and boundaries": a file that cannot be used is refused, named and left as it was
  it.skipIf(process.getuid?.() === 0)("refuses an inaccessible existing board without losing its first task", () => {
    const { board, path, refusal } = setUp();
    board.create({ title: "kept" });
    const bytes = readFileSync(path);
    chmodSync(dirname(path), 0);
    try {
      for (const operation of [() => board.list(), () => board.create({ title: "x" }), () => board.update({ task: 1, title: "x" }), () => board.setStatus({ task: 1, status: "failed" })]) {
        expect(refusal(operation)).toContain(path);
      }
    } finally {
      chmodSync(dirname(path), 0o700);
    }
    expect(readFileSync(path)).toEqual(bytes);
    expect(board.list()).toContain("#1 kept");
  });

  it("does not publish a database after a refused first create", () => {
    const { board, path, refusal } = setUp();
    expect(refusal(() => board.create({ title: "blocked", dependsOn: [42] }))).toContain("#42");
    expect(existsSync(path)).toBe(false);
    expect(board.create({ title: "first" })).toContain("#1");
  });

  it.each([
    { what: "is an existing empty version-zero database", prepare: (path: string) => { const db = new DatabaseSync(path); db.exec("VACUUM"); db.close(); }, reason: "user_version is 0" },
    ...[
      ["uses DELETE journal mode", "PRAGMA journal_mode=DELETE"],
      ["has a gate referencing an absent task without a declared foreign key", "CREATE TABLE saved AS SELECT * FROM gates; DROP TABLE gates; ALTER TABLE saved RENAME TO gates; INSERT INTO gates VALUES (1,99,'Choose',NULL,'2026-12-07T01:02:03Z',NULL,NULL)"],
      ["lacks the gate’s task column", "ALTER TABLE gates DROP COLUMN task"],
      ["stores JSON null instead of an absent option list", "INSERT INTO gates VALUES (1,1,'Choose','null','2026-12-07T01:02:03Z',NULL,NULL)"],
      ["has a report on a still-active dispatch", "INSERT INTO dispatches VALUES ('012345abcdef',1,'w1','2026-12-07T01:02:03Z',NULL,NULL); INSERT INTO reports VALUES ('012345abcdef','failed','summary','2026-12-07T02:00:00Z')"],
      ["has a dispatched task without an active dispatch", "UPDATE tasks SET status='dispatched'"],
      ["has an active dispatch on a ready task", "INSERT INTO dispatches VALUES ('012345abcdef',1,'w1','2026-12-07T01:02:03Z',NULL,NULL)"],
      ["awaits acceptance without a report", "UPDATE tasks SET status='awaiting_acceptance'"],
      ["has a gated task without an unanswered gate", "UPDATE tasks SET status='gated'"],
      ["has an unanswered gate on a ready task", "INSERT INTO gates VALUES (1,1,'Choose',NULL,'2026-12-07T01:02:03Z',NULL,NULL)"],
      ["has a repeated dependency row", "INSERT INTO tasks VALUES (2,'dependent',NULL,NULL,'pending','2026-12-07T01:02:03Z'); UPDATE board SET next_number=3; DROP TABLE dependencies; CREATE TABLE dependencies (task INTEGER, depends_on INTEGER); INSERT INTO dependencies VALUES (2,1),(2,1)"],
      ["has a skipped next number", "UPDATE board SET next_number=8"],
      ["has an invalid creation timestamp", "UPDATE tasks SET created_at='yesterday'"],
      ["has a nonexistent calendar date", "UPDATE tasks SET created_at='2026-02-30T00:00:00Z'"],
      ["has an invalid dispatch identifier", "INSERT INTO dispatches VALUES ('wrong',1,'w1','2026-12-07T01:02:03Z',NULL,NULL)"],
      ["has a gate with a non-list option", "INSERT INTO gates VALUES (1,1,'Which?', '{}','2026-12-07T01:02:03Z',NULL,NULL)"],
      ["has a malformed report", "INSERT INTO dispatches VALUES ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','report'); INSERT INTO reports VALUES ('012345abcdef','other','summary','2026-12-07T01:03:04Z')"],
      ["has a report without a dispatch", "PRAGMA foreign_keys=OFF; INSERT INTO reports VALUES ('abcdabcdabcd','failed','summary','2026-12-07T00:00:00.000Z')"],
    ].map(([what, sql]) => ({ what, prepare: (path: string, board: TaskBoard) => {
      board.create({ title: "original" });
      const db = new DatabaseSync(path); try { db.exec(sql!); } finally { db.close(); }
    }, reason: "cannot be used" })),
    { what: "is not a SQLite database", prepare: (path: string) => writeFileSync(path, "this is not a database, but it is more than a header ".repeat(40)), reason: "cannot be used" },
    {
      what: "carries another user_version",
      prepare: (path: string, board: TaskBoard) => {
        board.create({ title: "x" });
        const db = new DatabaseSync(path);
        db.exec("PRAGMA user_version = 2");
        db.close();
      },
      reason: "its user_version is 2",
    },
    {
      what: "belongs to another directory",
      prepare: (path: string, board: TaskBoard) => {
        board.create({ title: "x" });
        const db = new DatabaseSync(path);
        db.exec("UPDATE board SET directory = '/elsewhere'");
        db.close();
      },
      reason: 'belongs to the directory "/elsewhere"',
    },
    {
      what: "holds a task with a status outside the seven",
      prepare: (path: string, board: TaskBoard) => {
        board.create({ title: "x" });
        const db = new DatabaseSync(path);
        db.exec("PRAGMA ignore_check_constraints = ON; UPDATE tasks SET status = 'done'");
        db.close();
      },
      reason: "a task in it is not in the expected form",
    },
  ])("refuses every tool, names the file and leaves it unchanged when it $what", ({ prepare, reason }) => {
    const { board, path, refusal } = setUp();
    mkdirSync(dirname(path), { recursive: true });
    prepare(path, board);
    const bytes = readFileSync(path);

    const messages = [
      refusal(() => board.create({ title: "y" })),
      refusal(() => board.update({ task: 1, title: "y" })),
      refusal(() => board.setStatus({ task: 1, status: "completed" })),
      refusal(() => board.putGate({ task: 1, question: "Choose?" })),
      refusal(() => board.answerGate({ task: 1, answer: "Yes" })),
      refusal(() => board.dispatch(1, "worker")),
      refusal(() => board.report({ dispatch: "012345abcdef", outcome: "failed", summary: "unfinished" }, "worker", null)),
      refusal(() => board.list()),
    ];

    for (const message of messages) {
      expect(message).toContain(path);
      expect(message).toContain(reason);
      expect(message).toContain("left unchanged");
    }
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });
});

describe("writers at the same moment", { timeout: 60_000 }, () => {
  // task-board::CON-001, task-board::REQ-005
  it("keeps every task that several server processes create at the same moment, each with a number of its own", async () => {
    const { path, directory, rows } = setUp();
    const writer = join(import.meta.dirname, "support", "board-writer.ts");
    const results = await Promise.all(
      [0, 1, 2, 3].map(
        () =>
          new Promise<{ numbers: number[]; refused: string[] }>((resolve, reject) => {
            const child = spawn(process.execPath, [writer, path, directory, "15"], { stdio: ["ignore", "pipe", "inherit"] });
            let out = "";
            child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
            child.on("error", reject);
            child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out) as { numbers: number[]; refused: string[] }) : reject(new Error(`writer exited ${code}`))));
          }),
      ),
    );

    const given = results.flatMap(({ numbers }) => numbers);
    const refused = results.flatMap(({ refused: reasons }) => reasons);
    const stored = rows("SELECT number FROM tasks ORDER BY number").map((row) => Number(row.number));
    // Every create either got a number or an error that says why; none that got a number is lost, and no number was given twice.
    expect(new Set(given).size).toBe(given.length);
    expect(given.length).toBeGreaterThan(0);
    expect(stored).toEqual([...given].sort((a, b) => a - b));
    expect(stored.length + refused.length).toBe(60);
    for (const reason of refused) expect(reason).toContain("locked by another writer");
  });

  // task-board::REQ-005
  it("refuses a change that waits 5 seconds for another writer's lock, with that reason, and changes nothing", () => {
    const { board, path, refusal, statuses } = setUp();
    board.create({ title: "held" });
    const holder = new DatabaseSync(path);
    holder.exec("BEGIN IMMEDIATE");
    const start = Date.now();

    const message = refusal(() => board.create({ title: "waits" }));
    const waited = Date.now() - start;
    holder.exec("ROLLBACK");
    holder.close();

    expect(message).toBe(`The task board ${path} was locked by another writer for 5 seconds. Nothing was changed. You can retry this call.`);
    expect(waited).toBeGreaterThanOrEqual(LOCK_WAIT_MS - 200);
    expect(waited).toBeLessThan(LOCK_WAIT_MS + 3000);
    expect(statuses()).toEqual(["1:ready"]);
    expect(board.create({ title: "after" })).toBe("Task #2 was added, ready.");
  });
});
