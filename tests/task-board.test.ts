/**
 * The task board's rules (docs/specs/task-board.md) on a real SQLite file in a temporary directory: the board's own
 * Tests exercise its operations, the file and the lock. That the tools reach them is covered in `mcp.test.ts`.
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCK_WAIT_MS, TaskBoard, boardPath } from "../src/board.ts";
import { EARLIER_HOLDS, writeEarlierBoard } from "./support/earlier-board.ts";
import { HELD_TASKS, type Holds, type Step, takeSteps } from "./support/held-tasks.ts";
import { OTHER_SESSION, SESSION, THIRD_SESSION } from "./support/sessions.ts";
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

/** The start of a statement that adds a dispatch, and a report, with the columns every version of the plugin's boards has. */
const DISPATCH = "INSERT INTO dispatches (id, task, slot, dispatched_at, ended_at, ended_by) VALUES";
const REPORT = "INSERT INTO reports (dispatch, outcome, summary, reported_at) VALUES";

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

describe("the task a slot holds", () => {
  // task-board::REQ-007, task-board::REQ-002/AC-01; docs/specs/task-board.md, "Task status and records"
  it.each(HELD_TASKS)("$name", async ({ steps, holds, status }) => {
    const { board, rows } = setUp();

    await takeSteps(board, [["create", "One"], ["dispatch", 1, "a"], ...steps]);

    expect(heldBy(board)).toEqual(holding(holds));
    expect(rows("SELECT status FROM tasks WHERE number = 1")).toEqual([{ status }]);
  });

  // task-board::US-001/AC-04
  it("is what the board lists as the task's slot, with whether the slot is on the task or has reported it", async () => {
    const { board } = setUp();
    await takeSteps(board, [
      ...["On it", "Reported", "Accepted", "Cleared since"].map((title): Step => ["create", title]),
      ["dispatch", 1, "a"], ["dispatch", 2, "b"], ["report", "b", "succeeded"],
      ["dispatch", 3, "c"], ["report", "c", "succeeded"], ["status", 3, "completed"],
      ["dispatch", 4, "d"], ["report", "d", "succeeded"], ["clear", "d"],
    ]);

    expect(board.list().replace(/ at \S+Z:/g, " at <time>:")).toBe(
      [
        "#1 On it\n  status: dispatched\n  slot: a (on it)",
        "#2 Reported\n  status: awaiting_acceptance\n  slot: b (has reported it)\n  latest report: succeeded from b at <time>: done",
        "#3 Accepted\n  status: completed\n  latest report: succeeded from c at <time>: done",
        "#4 Cleared since\n  status: awaiting_acceptance\n  latest report: succeeded from d at <time>: done",
      ].join("\n\n"),
    );
  });
});

// docs/specs/task-board.md, "Failure modes and boundaries": what the tool did stands, and its error says why the board was not changed
it("a slot keeps its task when a tool has taken its step and the change to the board cannot be committed", async ({ onTestFinished }) => {
  const { board } = setUp();
  await takeSteps(board, [["create", "On it"], ["dispatch", 1, "a"], ["create", "Reported"], ["dispatch", 2, "b"], ["report", "b", "succeeded"]]);
  const listed = board.list();
  const failing = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
    if (sql === "COMMIT") throw new Error("database or disk is full");
    this.prepare(sql).run();
  });
  onTestFinished(() => { failing.mockRestore(); });
  const failures: string[] = [];

  for (const slot of ["a", "b"]) {
    expect(await board.changeSlot(slot, "close", () => "closed", (error) => failures.push((error as Error).message))).toBe("closed");
  }

  expect(failures).toEqual(["database or disk is full", "database or disk is full"]);
  expect(board.list()).toBe(listed);
});

/** What `board` says each slot holds, in the form of `Holds` and without the slots that hold none. */
function heldBy(board: TaskBoard): Holds {
  return Object.fromEntries([...board.held()].map(([slot, { task, reported }]) => [slot, [task, reported]]));
}

function holding(holds: Holds): Holds {
  return Object.fromEntries(Object.entries(holds).filter(([, held]) => held !== null));
}

// docs/specs/task-board.md, "Board file"
describe("the records of a dispatch and its report", () => {
  it("name the conversation the listing gave for each, and none where it gave no session ID in its form", () => {
    const { board, rows } = setUp();
    board.create({ title: "Ship" });
    const report = (dispatch: string, listed: string | undefined) => board.report({ dispatch, outcome: "failed", summary: "not yet" }, "a", listed);

    report(board.dispatch(1, "a", SESSION).id, OTHER_SESSION);
    report(board.dispatch(1, "a", "s-1").id, "s-1");
    report(board.dispatch(1, "a", undefined).id, undefined);

    expect(rows("SELECT dispatches.session_id AS dispatched, reports.session_id AS reported FROM dispatches JOIN reports ON dispatch = id ORDER BY dispatches.rowid")).toEqual([
      { dispatched: SESSION, reported: OTHER_SESSION },
      { dispatched: null, reported: null },
      { dispatched: null, reported: null },
    ]);
    expect(board.list()).toContain("status: failed");
  });

  // task-conversation::US-003/AC-01, task-conversation::US-003/AC-04
  it("give the task a slot holds the conversation of its dispatch or, once it is reported, of its report, and none where that one is not recorded", () => {
    const { board } = setUp();
    board.create({ title: "Ship" });
    const report = (dispatch: string, listed: string | undefined) => board.report({ dispatch, outcome: "failed", summary: "not yet" }, "a", listed);
    const conversation = () => board.held().get("a")!.conversation;

    const first = board.dispatch(1, "a", SESSION);
    expect(conversation()).toBe(SESSION);
    report(first.id, OTHER_SESSION);
    expect(conversation()).toBe(OTHER_SESSION);

    const second = board.dispatch(1, "a", undefined);
    expect(conversation()).toBeNull();
    report(second.id, OTHER_SESSION);
    expect(conversation()).toBe(OTHER_SESSION);

    report(board.dispatch(1, "a", SESSION).id, undefined);
    expect(conversation()).toBeNull();
  });

  // task-board::REQ-007/AC-02, task-board::US-004/AC-04, task-conversation::US-002/AC-01
  it("say when a reported task left its slot, and when task_status first set it after its latest report", async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { board, rows } = setUp();
    let hour = 0;
    const time = (of: number) => `2026-12-08T${String(of).padStart(2, "0")}:00:00.000Z`;
    /** Takes one step an hour after the last one. */
    const next = <T>(step: () => T): T => {
      vi.setSystemTime(new Date(time(++hour)));
      return step();
    };
    const dispatches = () => rows("SELECT slot, ended_at, ended_by, left_at FROM dispatches ORDER BY rowid").map((row) => Object.values(row));
    const settled = () => rows("SELECT status_set_at FROM reports ORDER BY rowid").map((row) => row.status_set_at);
    const report = (dispatch: string, slot: string, outcome: string) => board.report({ dispatch, outcome, summary: "done" }, slot, THIRD_SESSION);
    board.create({ title: "Ship" });
    board.create({ title: "Another" });

    const first = next(() => board.dispatch(1, "a")); // 01:00
    next(() => report(first.id, "a", "succeeded")); // 02:00
    next(() => board.putGate({ task: 1, question: "Now?" })); // 03:00
    next(() => board.answerGate({ task: 1, answer: "Yes" })); // 04:00
    expect(dispatches()).toEqual([["a", time(2), "report", null]]);
    expect(settled()).toEqual([null]);

    const again = next(() => board.dispatch(1, "b")); // 05:00
    expect(dispatches()).toEqual([["a", time(2), "report", time(5)], ["b", null, null, null]]);
    expect(settled()).toEqual([null]);

    next(() => board.setStatus({ task: 1, status: "ready" })); // 06:00
    next(() => board.setStatus({ task: 1, status: "failed" })); // 07:00
    expect(dispatches()).toEqual([["a", time(2), "report", time(5)], ["b", time(6), "status", null]]);
    expect(settled()).toEqual([time(6)]);
    expect(() => report(again.id, "b", "succeeded")).toThrow(/has ended/);

    const third = next(() => board.dispatch(1, "a")); // 08:00
    next(() => report(third.id, "a", "failed")); // 09:00
    next(() => board.setStatus({ task: 1, status: "failed" })); // 10:00, the status it had
    next(() => board.setStatus({ task: 1, status: "ready" })); // 11:00
    expect(dispatches().at(-1)).toEqual(["a", time(9), "report", time(10)]);
    expect(settled()).toEqual([time(6), time(10)]);

    // Another task for the slot, a pool tool's step on it, and one that fails.
    const fourth = next(() => board.dispatch(1, "a")); // 12:00
    next(() => report(fourth.id, "a", "succeeded")); // 13:00
    const other = next(() => board.dispatch(2, "a")); // 14:00
    expect(dispatches().slice(-2)).toEqual([["a", time(13), "report", time(14)], ["a", null, null, null]]);
    next(() => report(other.id, "a", "succeeded")); // 15:00
    const boardFailed = (error: unknown) => { throw error; };
    await expect(next(() => board.changeSlot("a", "close", () => { throw new Error("not closed"); }, boardFailed))).rejects.toThrow("not closed"); // 16:00
    expect(dispatches().at(-1)).toEqual(["a", time(15), "report", null]);
    await next(() => board.changeSlot("a", "clear", () => undefined, boardFailed)); // 17:00
    await next(() => board.changeSlot("a", "clear", () => undefined, boardFailed)); // 18:00, on a slot that holds none
    expect(dispatches().at(-1)).toEqual(["a", time(15), "report", time(17)]);
    expect(settled()).toEqual([time(6), time(10), null, null]);
  });
});

describe("the conversation that a dispatch gives its task", () => {
  const boardFailed = (error: unknown) => { throw error; };
  /** Dispatches `task` to `slot` in the conversation `gave` and has the slot report it from `reported`. */
  const done = (board: TaskBoard, { task = 1, slot = "a", gave = SESSION, reported = SESSION, outcome = "succeeded" }: { task?: number; slot?: string; gave?: string | null; reported?: string | null; outcome?: string } = {}) =>
    board.report({ dispatch: board.dispatch(task, slot, gave).id, outcome, summary: "done" }, slot, reported);
  const both = () => {
    const made = setUp();
    made.board.create({ title: "Ship" });
    made.board.create({ title: "Another" });
    return made;
  };

  // task-conversation::US-001/AC-01, task-conversation::US-002/AC-01: `back` is the conversation the task #1 goes back to in the slot a, and undefined where it gets a new one.
  it.each<{ after: string; steps: (board: TaskBoard) => unknown; back: string | undefined }>([
    { after: "nothing", steps: () => undefined, back: undefined },
    { after: "the slot reported it done", steps: (board) => done(board, { reported: OTHER_SESSION }), back: OTHER_SESSION },
    { after: "the slot reported it failed", steps: (board) => done(board, { outcome: "failed" }), back: SESSION },
    { after: "the slot reported it twice", steps: (board) => { done(board); done(board, { reported: OTHER_SESSION }); }, back: OTHER_SESSION },
    { after: "a gate put on the reported task was answered", steps: (board) => { done(board); board.putGate({ task: 1, question: "Now?" }); board.answerGate({ task: 1, answer: "Yes" }); }, back: SESSION },
    { after: "the slot has taken and reported another task since", steps: (board) => { done(board); done(board, { task: 2, gave: OTHER_SESSION, reported: OTHER_SESSION }); }, back: SESSION },
    { after: "the slot was cleared since", steps: async (board) => { done(board); await board.changeSlot("a", "clear", () => undefined, boardFailed); }, back: SESSION },
    { after: "the slot was closed since", steps: async (board) => { done(board); await board.changeSlot("a", "close", () => undefined, boardFailed); }, back: SESSION },
    { after: "a later dispatch of it to the slot that a pool tool ended", steps: async (board) => { done(board); board.dispatch(1, "a", SESSION); await board.changeSlot("a", "clear", () => undefined, boardFailed); }, back: SESSION },
    { after: "a later dispatch of it to another slot that a pool tool ended", steps: async (board) => { done(board); board.dispatch(1, "b", OTHER_SESSION); await board.changeSlot("b", "close", () => undefined, boardFailed); }, back: SESSION },
    { after: "a dispatch that a pool tool ended before any report", steps: async (board) => { board.dispatch(1, "a", SESSION); await board.changeSlot("a", "clear", () => undefined, boardFailed); }, back: undefined },
    { after: "task_status set the reported task to ready", steps: (board) => { done(board); board.setStatus({ task: 1, status: "ready" }); }, back: undefined },
    { after: "task_status set the reported task to the status it had", steps: (board) => { done(board, { outcome: "failed" }); board.setStatus({ task: 1, status: "failed" }); }, back: undefined },
    { after: "task_status ended a later dispatch of the reported task", steps: (board) => { done(board); board.dispatch(1, "a", SESSION); board.setStatus({ task: 1, status: "ready" }); }, back: undefined },
    { after: "another slot reported it", steps: (board) => done(board, { slot: "b" }), back: undefined },
    { after: "another slot reported it after this one", steps: (board) => { done(board); done(board, { slot: "b", reported: OTHER_SESSION }); }, back: undefined },
    { after: "this slot reported it after another one", steps: (board) => { done(board, { slot: "b" }); done(board, { reported: OTHER_SESSION }); }, back: OTHER_SESSION },
  ])("is, after $after, $back", async ({ steps, back }) => {
    const { board, rows } = both();
    await steps(board);
    const before = [rows("SELECT * FROM dispatches"), rows("SELECT * FROM reports"), rows()];

    expect(board.planDispatch(1, "a").back).toEqual(back === undefined ? undefined : { conversation: back });

    expect([rows("SELECT * FROM dispatches"), rows("SELECT * FROM reports"), rows()]).toEqual(before);
  });

  // task-conversation::US-002/AC-03
  it("is not known where the report's is not recorded, which sends the task back only while the slot holds it", async () => {
    const plan = async (since: (board: TaskBoard) => unknown = () => undefined, slot = "a") => {
      const { board } = both();
      done(board, { reported: null });
      await since(board);
      return board.planDispatch(1, slot).back;
    };

    expect(await plan()).toEqual({ conversation: null });
    expect(await plan((board) => { board.putGate({ task: 1, question: "Now?" }); board.answerGate({ task: 1, answer: "Yes" }); })).toEqual({ conversation: null });
    expect(await plan((board) => done(board, { task: 2 }))).toBeUndefined();
    expect(await plan((board) => board.changeSlot("a", "clear", () => undefined, boardFailed))).toBeUndefined();
    expect(await plan((board) => board.setStatus({ task: 1, status: "ready" }))).toBeUndefined();
    expect(await plan(undefined, "b")).toBeUndefined();
  });

  // task-conversation::REQ-001/AC-02
  it("is none that a dispatch on the board names, whatever became of that dispatch", async () => {
    const { board } = both();
    expect(board.planDispatch(1, "a").given).toEqual(new Set());

    done(board, { gave: SESSION, reported: OTHER_SESSION });
    board.dispatch(2, "a", THIRD_SESSION);
    await board.changeSlot("a", "clear", () => undefined, boardFailed);
    board.dispatch(2, "b", null);
    board.setStatus({ task: 2, status: "ready" });

    expect(board.planDispatch(2, "c").given).toEqual(new Set([SESSION, THIRD_SESSION]));
  });

  // task-board::US-002/AC-02
  it("is not said of a dispatch that would be refused", () => {
    const { board, refusal } = both();
    const refusals = (plan: () => unknown, dispatch: () => unknown) => {
      expect(refusal(plan)).toBe(refusal(dispatch));
    };

    refusals(() => board.planDispatch(9, "a"), () => board.dispatch(9, "a"));
    board.dispatch(1, "a", SESSION);
    refusals(() => board.planDispatch(1, "b"), () => board.dispatch(1, "b"));
    refusals(() => board.planDispatch(2, "a"), () => board.dispatch(2, "a"));
    expect(refusal(() => setUp().board.planDispatch(1, "a"))).toBe("#1 is not on the board. Nothing was changed.");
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
      ["has a report on a still-active dispatch", `${DISPATCH} ('012345abcdef',1,'w1','2026-12-07T01:02:03Z',NULL,NULL); ${REPORT} ('012345abcdef','failed','summary','2026-12-07T02:00:00Z')`],
      ["has a dispatched task without an active dispatch", "UPDATE tasks SET status='dispatched'"],
      ["has an active dispatch on a ready task", `${DISPATCH} ('012345abcdef',1,'w1','2026-12-07T01:02:03Z',NULL,NULL)`],
      ["awaits acceptance without a report", "UPDATE tasks SET status='awaiting_acceptance'"],
      ["has a gated task without an unanswered gate", "UPDATE tasks SET status='gated'"],
      ["has an unanswered gate on a ready task", "INSERT INTO gates VALUES (1,1,'Choose',NULL,'2026-12-07T01:02:03Z',NULL,NULL)"],
      ["has a repeated dependency row", "INSERT INTO tasks VALUES (2,'dependent',NULL,NULL,'pending','2026-12-07T01:02:03Z'); UPDATE board SET next_number=3; DROP TABLE dependencies; CREATE TABLE dependencies (task INTEGER, depends_on INTEGER); INSERT INTO dependencies VALUES (2,1),(2,1)"],
      ["has a skipped next number", "UPDATE board SET next_number=8"],
      ["has an invalid creation timestamp", "UPDATE tasks SET created_at='yesterday'"],
      ["has a nonexistent calendar date", "UPDATE tasks SET created_at='2026-02-30T00:00:00Z'"],
      ["has an invalid dispatch identifier", `${DISPATCH} ('wrong',1,'w1','2026-12-07T01:02:03Z',NULL,NULL)`],
      ["has a dispatch whose conversation is not a session ID", "INSERT INTO dispatches VALUES ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','clear','s-1',NULL)"],
      ["has a time at which a task left its slot on a dispatch no report ended", "INSERT INTO dispatches VALUES ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','clear',NULL,'2026-12-07T01:03:04Z')"],
      ["has a malformed time at which a task left its slot", `INSERT INTO dispatches VALUES ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','report',NULL,'then'); ${REPORT} ('012345abcdef','failed','summary','2026-12-07T01:03:04Z')`],
      ["has a report whose conversation is not a session ID", `${DISPATCH} ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','report'); INSERT INTO reports VALUES ('012345abcdef','failed','summary','2026-12-07T01:03:04Z','s-1',NULL)`],
      ["has a malformed time at which task_status set a reported task", `${DISPATCH} ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','report'); INSERT INTO reports VALUES ('012345abcdef','failed','summary','2026-12-07T01:03:04Z',NULL,'then')`],
      ["has a gate with a non-list option", "INSERT INTO gates VALUES (1,1,'Which?', '{}','2026-12-07T01:02:03Z',NULL,NULL)"],
      ["has a malformed report", `${DISPATCH} ('012345abcdef',1,'w1','2026-12-07T01:02:03Z','2026-12-07T01:03:04Z','report'); ${REPORT} ('012345abcdef','other','summary','2026-12-07T01:03:04Z')`],
      ["has a report without a dispatch", `PRAGMA foreign_keys=OFF; ${REPORT} ('abcdabcdabcd','failed','summary','2026-12-07T00:00:00.000Z')`],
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

/** The columns, each with its type, of the two tables that have gained some since an earlier version of the plugin. */
function columnsOf(rows: ReturnType<typeof setUp>["rows"]): string[] {
  return ["dispatches", "reports"].flatMap((table) => rows(`PRAGMA table_info(${table})`).map(({ name, type }) => `${table}.${String(name)} ${String(type)}`));
}

/** Those of a board created now. */
function columnsNow(): string[] {
  const { board, rows } = setUp();
  board.create({ title: "first" });
  return columnsOf(rows);
}

/** A pool with a board file that an earlier version of the plugin created, and what that file has. */
function setUpEarlier() {
  const made = setUp();
  writeEarlierBoard(made.path, made.directory);
  const columns = () => columnsOf(made.rows);
  /** Every row, with the columns that every version's file has. */
  const kept = (): Record<string, Record<string, unknown>[]> => ({
    tasks: made.rows("SELECT * FROM tasks ORDER BY rowid"),
    dependencies: made.rows("SELECT * FROM dependencies ORDER BY rowid"),
    dispatches: made.rows("SELECT id, task, slot, dispatched_at, ended_at, ended_by FROM dispatches ORDER BY rowid"),
    reports: made.rows("SELECT dispatch, outcome, summary, reported_at FROM reports ORDER BY rowid"),
    gates: made.rows("SELECT * FROM gates ORDER BY rowid"),
  });
  /** The rows of `before` that the file no longer has as they were, each by its table and key. */
  const changedSince = (before: ReturnType<typeof kept>) => {
    const now = kept();
    return Object.entries(before).flatMap(([table, rows]) =>
      rows.filter((row) => !now[table]!.some((other) => isDeepStrictEqual(other, row))).map((row) => `${table} ${String(row.id ?? row.dispatch ?? row.number)}`),
    );
  };
  return { ...made, columns, kept, changedSince };
}

// docs/specs/task-board.md, "Board file" and "A reported task left its slot under an earlier version of the plugin"
describe("a board file that an earlier version of the plugin created", () => {
  const boardFailed = (error: unknown) => { throw error; };

  it("is read with null for what it lacks, and left as it is", () => {
    const { board, path, columns } = setUpEarlier();
    const bytes = readFileSync(path);
    const lacking = columnsNow().filter((column) => !columns().includes(column));

    expect(heldBy(board)).toEqual(holding(EARLIER_HOLDS));
    expect(new Set([...board.held().values()].map(({ conversation }) => conversation))).toEqual(new Set([null]));
    expect(board.list().split("\n\n").map((entry) => [/^#\d+/.exec(entry)?.[0], /^ {2}slot: (.*)$/m.exec(entry)?.[1]])).toEqual([
      ["#1", undefined],
      ["#2", "w2 (has reported it)"],
      ["#3", "w3 (on it)"],
      ["#4", "w4 (has reported it)"],
      ["#5", "w5 (has reported it)"],
      ["#6", undefined],
      ["#7", undefined],
      ["#8", "w6 (has reported it)"],
      ["#9", "w7 (has reported it)"],
      ["#10", undefined],
      ["#11", "w15 (has reported it)"],
      ["#12", undefined],
      ["#13", undefined],
      ["#14", undefined],
      ["#15", "w19 (has reported it)"],
    ]);

    // task-conversation::US-002/AC-03: a task goes back to the slot that holds it, in a conversation that is not known.
    const back = (task: number, slot: string) => board.planDispatch(task, slot).back;
    expect([back(2, "w2"), back(5, "w5"), back(8, "w6"), back(11, "w15")]).toEqual(Array(4).fill({ conversation: null }));
    expect([back(2, "w1"), back(11, "w14"), back(12, "w16"), back(13, "w17"), back(10, "w8")]).toEqual(Array(5).fill(undefined));
    expect(board.planDispatch(6, "w1")).toEqual({ given: new Set() });

    expect(lacking).toEqual(["dispatches.session_id TEXT", "dispatches.left_at TEXT", "reports.session_id TEXT", "reports.status_set_at TEXT"]);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });

  // `changed`: the rows that are no longer as they were, by table and key; `recorded`: what the new columns then hold.
  it.each<{ what: string; change: (board: TaskBoard) => unknown; changed: string[]; recorded: string[] }>([
    { what: "a new task", change: (board) => board.create({ title: "New" }), changed: [], recorded: [] },
    { what: "a changed task", change: (board) => board.update({ task: 6, title: "Renamed" }), changed: ["tasks 6"], recorded: [] },
    {
      what: "a task report",
      change: (board) => board.report({ dispatch: "000000000003", outcome: "succeeded", summary: "Done" }, "w3", SESSION),
      changed: ["tasks 3", "dispatches 000000000003"],
      recorded: ["reports.session_id 000000000003"],
    },
    { what: "a dispatch", change: (board) => board.dispatch(6, "w1", SESSION), changed: ["tasks 6"], recorded: ["dispatches.session_id <new>"] },
    { what: "a dispatch to a slot that has reported a task", change: (board) => board.dispatch(6, "w2", null), changed: ["tasks 6"], recorded: ["dispatches.left_at 000000000002"] },
    {
      what: "a task accepted",
      change: (board) => board.setStatus({ task: 2, status: "completed" }),
      changed: ["tasks 2"],
      recorded: ["dispatches.left_at 000000000002", "reports.status_set_at 000000000002"],
    },
    // Each slot has a report of it. The last one's is the task's latest, and that slot holds it.
    {
      what: "a task accepted that two slots reported",
      change: (board) => board.setStatus({ task: 11, status: "completed" }),
      changed: ["tasks 11"],
      recorded: ["dispatches.left_at 0000000000b2", "reports.status_set_at 0000000000b2"],
    },
    { what: "a gate", change: (board) => board.putGate({ task: 6, question: "Now?" }), changed: ["tasks 6"], recorded: [] },
    { what: "the answer to a gate", change: (board) => board.answerGate({ task: 4, answer: "left" }), changed: ["tasks 4", "gates 1"], recorded: [] },
    { what: "a step on a slot at work", change: (board) => board.changeSlot("w3", "clear", () => undefined, boardFailed), changed: ["tasks 3", "dispatches 000000000003"], recorded: [] },
    { what: "a step on a slot that has reported a task", change: (board) => board.changeSlot("w5", "close", () => undefined, boardFailed), changed: [], recorded: ["dispatches.left_at 000000000005"] },
  ])("gains what it lacks with its first change and keeps its rows: $what", async ({ change, changed, recorded }) => {
    const { board, rows, columns, kept, changedSince } = setUpEarlier();
    const before = kept();
    const known = new Set(before.dispatches!.map(({ id }) => id));

    await change(board);

    expect(columns()).toEqual(columnsNow());
    expect(changedSince(before)).toEqual(changed);
    expect(
      [["dispatches", "session_id", "id"], ["dispatches", "left_at", "id"], ["reports", "session_id", "dispatch"], ["reports", "status_set_at", "dispatch"]].flatMap(([table, column, key]) =>
        rows(`SELECT ${key} AS id FROM ${table} WHERE ${column} IS NOT NULL ORDER BY rowid`).map(({ id }) => `${table}.${column} ${known.has(id) ? String(id) : "<new>"}`),
      ),
    ).toEqual(recorded);
    expect(board.list()).toContain("#1 Accepted");
  });

  // task-board::REQ-007/AC-02. That version did not record that the task had left its slot.
  it.each<{ task: number; status: "failed" | "ready"; why: string }>([
    { task: 13, status: "failed", why: "its report's outcome was failed" },
    { task: 1, status: "ready", why: "its gate was answered after its report" },
  ])("does not give a task back to the slot it had left when task_status sets it to $status and $why", ({ task, status }) => {
    const { board } = setUpEarlier();

    board.setStatus({ task, status });

    expect(heldBy(board)).toEqual(holding(EARLIER_HOLDS));
  });

  // task-board::REQ-007/AC-02
  it.each([12, 13, 14])("does not give the task %i back to the slot it had left when a gate is put on it, nor when that is answered", (task) => {
    const { board } = setUpEarlier();

    board.putGate({ task, question: "Now?" });
    expect(heldBy(board)).toEqual(holding(EARLIER_HOLDS));
    board.answerGate({ task, answer: "Yes" });

    expect(heldBy(board)).toEqual(holding(EARLIER_HOLDS));
  });

  it("keeps every byte when the first change is refused or its step fails", async () => {
    const { board, path, refusal } = setUpEarlier();
    const bytes = readFileSync(path);

    expect(refusal(() => board.create({ title: "x", dependsOn: [99] }))).toContain("#99 is not on the board");
    expect(refusal(() => board.setStatus({ task: 4, status: "completed" }))).toContain("is gated");
    for (const slot of ["w2", "w3"]) await expect(board.changeSlot(slot, "close", () => { throw new Error("not closed"); }, boardFailed)).rejects.toThrow("not closed");

    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(heldBy(board)).toEqual(holding(EARLIER_HOLDS));
  });

  // A server of that version can still run when another has changed the file. These are its statements.
  it("is written on by that version's server after it gained the columns, and what that one does not record is null", () => {
    const { board, path, rows } = setUpEarlier();
    board.create({ title: "New" });
    const earlier = new DatabaseSync(path);
    try {
      earlier.exec("BEGIN IMMEDIATE");
      earlier.prepare("INSERT INTO dispatches (id, task, slot, dispatched_at) VALUES (?, ?, ?, ?)").run("0000000000c1", 6, "w1", "2026-12-30T10:00:00.000Z");
      earlier.exec("UPDATE tasks SET status = 'dispatched' WHERE number = 6; COMMIT");
      expect(heldBy(board)).toEqual({ ...holding(EARLIER_HOLDS), w1: [6, false] });

      earlier.exec("BEGIN IMMEDIATE");
      earlier.prepare("UPDATE dispatches SET ended_at = ?, ended_by = 'report' WHERE id = ?").run("2026-12-30T11:00:00.000Z", "0000000000c1");
      earlier.prepare("INSERT INTO reports (dispatch, outcome, summary, reported_at) VALUES (?, ?, ?, ?)").run("0000000000c1", "succeeded", "Done", "2026-12-30T11:00:00.000Z");
      earlier.exec("UPDATE tasks SET status = 'awaiting_acceptance' WHERE number = 6; COMMIT");
    } finally {
      earlier.close();
    }

    expect(heldBy(board)).toEqual({ ...holding(EARLIER_HOLDS), w1: [6, true] });
    expect(rows("SELECT dispatches.session_id AS dispatched, left_at, reports.session_id AS reported, status_set_at FROM dispatches JOIN reports ON dispatch = id WHERE id = '0000000000c1'")).toEqual([
      { dispatched: null, left_at: null, reported: null, status_set_at: null },
    ]);
    board.setStatus({ task: 6, status: "completed" });
    expect(heldBy(board)).toEqual(holding(EARLIER_HOLDS));
  });
});

/** What four server processes got that each create 15 tasks on the board at the same moment: the tasks' numbers, and the reasons of what was refused. */
async function fourWriters(path: string, directory: string): Promise<{ given: number[]; refused: string[] }> {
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
  return { given: results.flatMap(({ numbers }) => numbers), refused: results.flatMap((result) => result.refused) };
}

describe("writers at the same moment", { timeout: 60_000 }, () => {
  /** Every create either got a number or an error that says why; none that got a number is lost, and no number was given twice. */
  const expectEachKept = ({ given, refused }: Awaited<ReturnType<typeof fourWriters>>, stored: Record<string, unknown>[]) => {
    expect(new Set(given).size).toBe(given.length);
    expect(given.length).toBeGreaterThan(0);
    expect(stored.map((row) => Number(row.number))).toEqual([...given].sort((a, b) => a - b));
    expect(stored.length + refused.length).toBe(60);
    for (const reason of refused) expect(reason).toContain("locked by another writer");
  };

  // task-board::CON-001, task-board::REQ-005
  it("keeps every task that several server processes create at the same moment, each with a number of its own", async () => {
    const { path, directory, rows } = setUp();

    const results = await fourWriters(path, directory);

    expectEachKept(results, rows("SELECT number FROM tasks ORDER BY number"));
  });

  // docs/specs/task-board.md, "Board file"
  it("adds once what a file of an earlier version lacks when several server processes make its first change at the same moment", async () => {
    const { path, directory, rows, columns, kept, changedSince } = setUpEarlier();
    const before = kept();
    // Each process waits with its first change until this lock is let go.
    const holder = new DatabaseSync(path);
    holder.exec("BEGIN IMMEDIATE");
    setTimeout(() => holder.close(), 1000);

    const results = await fourWriters(path, directory);

    expectEachKept(results, rows(`SELECT number FROM tasks WHERE number > ${before.tasks!.length} ORDER BY number`));
    expect(columns()).toEqual(columnsNow());
    expect(changedSince(before)).toEqual([]);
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
