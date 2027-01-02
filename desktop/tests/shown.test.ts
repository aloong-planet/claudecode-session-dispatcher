// What the window shows of a session: its dot or icon, its label and its subtitle, from the state of its session and the
// last read of its dispatcher's board.

import { describe, expect, test } from "vitest";
import type { Board, BoardSlot, BoardTask, Session } from "../src/backend.ts";
import type { BoardRead } from "../src/boards.ts";
import { shownOf, subtitleOf, type Known } from "../src/shown.ts";

const DISPATCHED = "2026-12-30T09:00:00.000Z";
/** An hour after the dispatches of these boards, in seconds. */
const LATER = Date.parse(DISPATCHED) / 1000 + 3600;

function session(fields: Partial<Session>): Session {
  return {
    id: "$1",
    kind: "worker",
    dispatcherId: "$0",
    project: "atlas",
    projectKey: "/work/atlas",
    name: "worker-01",
    folder: "/work/atlas",
    created: 100,
    state: "idle",
    waitingFor: null,
    board: "atlas.dispatcher",
    task: null,
    title: null,
    turnEndedAt: null,
    unseen: null,
    offline: null,
    hibernated: null,
    ...fields,
  };
}

const task = (number: number, status: BoardTask["status"], title = "修复登录"): BoardTask => ({ number, title, status, tier: null, dependencies: [], slot: null, report: null, gate: null });
/** A read of a board on which worker-01 holds task 7, whose status is `status`, reported unless it is `dispatched`. */
function holds(status: BoardTask["status"], dispatchedAt = DISPATCHED): BoardRead {
  const slot: BoardSlot = { slot: "worker-01", dispatched: [3, 7], holds: { task: 7, reported: status !== "dispatched", dispatchedAt } };
  return { board: { tasks: [task(3, "completed", "旧任务"), task(7, status)], slots: [slot] } };
}
/** A read of a board that has dispatched tasks 3 and 7 to worker-01, which holds none now. */
const free: BoardRead = { board: { tasks: [task(3, "completed", "旧任务"), task(7, "completed")], slots: [{ slot: "worker-01", dispatched: [3, 7], holds: null }] } };
const unreadable: BoardRead = { error: "invalid task board records" };

const known = (fields: Partial<Known> = {}): Known => ({ ended: null, read: free, now: LATER, statesKnown: true, ...fields });

describe("a worker that holds a task", () => {
  // session-workspace::US-002/AC-09 and docs/specs/session-workspace.md, "A worker that holds a task": the session idle, then
  // offline and hibernated.
  test.each([
    ["dispatched", "stopped", "已停下", "没有在运行，任务还没有交报告", "已休眠", "已休眠，任务还没有交报告"],
    ["awaiting_acceptance", "review", "待验收", "已交报告，等验收", "待验收", "已交报告，等验收，会话已休眠"],
    ["failed", "failed", "失败", "报告没能做完，等处理", "失败", "报告没能做完，等处理，会话已休眠"],
    ["gated", "gate", "闸门", "任务有一个闸门没有答复", "闸门", "任务有一个闸门没有答复，会话已休眠"],
    ["ready", "back", "待派工", "闸门已答复，等任务派回来", "待派工", "闸门已答复，等任务派回来，会话已休眠"],
    ["pending", "back", "待派工", "闸门已答复，等任务派回来", "待派工", "闸门已答复，等任务派回来，会话已休眠"],
  ] as const)("whose status is %s is marked %s, labelled %s", (status, work, label, hint, endedLabel, endedHint) => {
    const read = holds(status);

    expect(shownOf(session({}), known({ read }))).toEqual({ state: "idle", work, label, hint });
    expect(shownOf(session({ state: null, offline: { code: "restorable" } }), known({ read, ended: "已休眠" }))).toEqual({ state: "offline", work, label: endedLabel, hint: endedHint });
  });

  // session-workspace::US-003/AC-07: the labels of a restore stand where 已离线 does.
  test("shows how a restore of it goes while it is on its task, and in its tooltip once it has reported it", () => {
    const offline = session({ state: null, offline: { code: "restorable" } });

    expect(shownOf(offline, known({ read: holds("dispatched"), ended: "恢复中" }))).toMatchObject({ label: "恢复中", hint: "恢复中，任务还没有交报告" });
    expect(shownOf(offline, known({ read: holds("awaiting_acceptance"), ended: "恢复失败" }))).toMatchObject({ label: "待验收", hint: "已交报告，等验收，会话恢复失败" });
  });

  // session-workspace::US-002/AC-02: its session's own state comes first while it works, waits or starts.
  test("shows its session's state while it is busy, waiting or starting", () => {
    const read = holds("awaiting_acceptance");

    expect(shownOf(session({ state: "busy" }), known({ read }))).toEqual({ state: "busy", work: null, label: "工作中", hint: null });
    expect(shownOf(session({ state: "waiting" }), known({ read }))).toEqual({ state: "waiting", work: null, label: "等你处理", hint: null });
    expect(shownOf(session({ state: null, created: LATER - 5 }), known({ read }))).toEqual({ state: "starting", work: null, label: null, hint: null });
  });

  // session-workspace::US-002/AC-10
  test.each([
    { case: "14 s after the dispatch", after: 14, turnEndedAt: null, state: "starting", label: null },
    { case: "14 s after it, with a turn that ended before it", after: 14, turnEndedAt: "2026-12-30T08:59:59.000Z", state: "starting", label: null },
    { case: "14 s after it, with a turn that has ended since", after: 14, turnEndedAt: "2026-12-30T09:00:06.000Z", state: "idle", label: "已停下" },
    { case: "15 s after the dispatch", after: 15, turnEndedAt: null, state: "idle", label: "已停下" },
  ])("is shown as $state $case, its session idle", ({ after, turnEndedAt, state, label }) => {
    const now = Date.parse(DISPATCHED) / 1000 + after;

    expect(shownOf(session({ turnEndedAt }), known({ read: holds("dispatched"), now }))).toMatchObject({ state, label });
  });

  // session-workspace::US-002/AC-10: it has the task no more, or has reported it.
  test("is not shown as starting once the dispatch has ended", () => {
    const now = Date.parse(DISPATCHED) / 1000 + 5;

    expect(shownOf(session({}), known({ read: holds("awaiting_acceptance"), now }))).toMatchObject({ label: "待验收" });
    expect(shownOf(session({}), known({ now }))).toMatchObject({ label: "空闲" });
  });
});

describe("a worker without a task", () => {
  // session-workspace::US-002/AC-02
  test("is 空闲 while its session is idle, and shows how its session ended once it has", () => {
    expect(shownOf(session({}), known())).toEqual({ state: "idle", work: null, label: "空闲", hint: null });
    expect(shownOf(session({ state: null, offline: { code: "emptySlot" } }), known({ ended: "已离线" }))).toEqual({ state: "offline", work: null, label: "已离线", hint: null });
  });

  // session-workspace::US-002/AC-14
  test("whose board cannot be read has no label while it is idle, and its session's otherwise", () => {
    const read = unreadable;

    expect(shownOf(session({}), known({ read }))).toEqual({ state: "idle", work: null, label: null, hint: "任务板读不出来，不知道它手上有没有任务" });
    expect(shownOf(session({ state: "busy" }), known({ read }))).toMatchObject({ label: "工作中", hint: null });
    expect(shownOf(session({ state: null, offline: { code: "restorable" } }), known({ read, ended: "已离线" }))).toMatchObject({ label: "已离线", hint: null });
    // Not read yet: nothing says whether it is free, and nothing went wrong.
    expect(shownOf(session({}), known({ read: undefined }))).toMatchObject({ state: "idle", label: null, hint: null });
  });
});

describe("a dispatcher and a standalone session", () => {
  const dispatcher = (fields: Partial<Session> = {}) => session({ kind: "dispatcher", dispatcherId: null, name: "dispatcher", title: "调度与派工", ...fields });
  const twoGates: BoardRead = { board: { tasks: [task(1, "gated"), task(2, "ready"), task(3, "gated")], slots: [] } };

  // session-workspace::US-002/AC-13
  test("a dispatcher shows its board's unanswered gates in place of 空闲 and 工作中 alone", () => {
    const gates = { work: "gates", label: "闸门 2", hint: "任务板上有 2 个闸门等你决定" };
    const read = twoGates;

    expect(shownOf(dispatcher(), known({ read }))).toEqual({ state: "idle", ...gates });
    expect(shownOf(dispatcher({ state: "busy" }), known({ read }))).toEqual({ state: "busy", ...gates });
    expect(shownOf(dispatcher({ state: "waiting" }), known({ read }))).toEqual({ state: "waiting", work: null, label: "等你处理", hint: null });
    expect(shownOf(dispatcher({ state: null, created: LATER - 5 }), known({ read }))).toEqual({ state: "starting", work: null, label: null, hint: null });
    expect(shownOf(dispatcher({ state: null, offline: { code: "restorable" } }), known({ read, ended: "已离线" }))).toEqual({ state: "offline", work: null, label: "已离线", hint: null });
    // session-workspace::US-002/AC-14
    expect(shownOf(dispatcher(), known({ read: unreadable }))).toEqual({ state: "idle", work: null, label: "空闲", hint: null });
  });

  // session-workspace::US-002/AC-02
  // session-workspace-waiting::US-008/AC-02, session-workspace-waiting::US-008/AC-06, session-workspace::US-002/AC-13
  test.each([
    ["done", "done", "做完了", "做完了，你还没看过"],
    ["error", "broke", "出错停下", "因为出错停下了，你还没看过"],
    ["cutOff", "broke", "出错停下", "做到一半被切断了，你还没看过"],
  ] as const)("that is unseen, its turn's end being %s, is marked %s, labelled %s, unless its board has gates", (unseen, work, label, hint) => {
    const read: BoardRead = { board: { tasks: [task(1, "gated")], slots: [] } };

    expect(shownOf(session({ kind: "standalone", board: null, unseen }), known({ read: undefined }))).toEqual({ state: "idle", work, label, hint });
    expect(shownOf(session({ kind: "dispatcher", unseen }), known())).toEqual({ state: "idle", work, label, hint });
    expect(shownOf(session({ kind: "dispatcher", unseen }), known({ read }))).toMatchObject({ work: "gates", label: "闸门 1", hint: "任务板上有 1 个闸门等你决定" });
  });

  test("a standalone session shows its own state", () => {
    expect(shownOf(session({ kind: "standalone", board: null }), known({ read: undefined }))).toEqual({ state: "idle", work: null, label: "空闲", hint: null });
  });
});

// session-workspace-creation::US-001/AC-08
test("without Claude Code no session that runs shows a state, and one that ended shows how", () => {
  const read = holds("awaiting_acceptance");
  const nothing = { state: null, work: null, label: null, hint: null };

  expect(shownOf(session({ state: null }), known({ read, statesKnown: false }))).toEqual(nothing);
  expect(shownOf(session({ kind: "dispatcher", state: null }), known({ read, statesKnown: false }))).toEqual(nothing);
  expect(shownOf(session({ state: null, offline: { code: "restorable" } }), known({ read, statesKnown: false, ended: "已离线" }))).toMatchObject({ state: "offline", label: "待验收" });
});

// session-workspace::US-002/AC-18
describe("a session's subtitle", () => {
  const of = (fields: Partial<Session>, read: BoardRead | undefined = free) => {
    const each = session(fields);
    return subtitleOf(each, shownOf(each, known({ read })).state, read);
  };

  test("of a worker is the task it holds, whatever its session does and its roster says", () => {
    const read = holds("awaiting_acceptance");

    for (const state of ["idle", "busy", "waiting"] as const) expect(of({ state, task: "#3 旧任务", title: "继续" }, read)).toBe("#7 修复登录");
    const offline = session({ state: null, offline: { code: "restorable" } });
    expect(subtitleOf(offline, "offline", read)).toBe("#7 修复登录");
  });

  test("of a worker that holds none is its task name while it works or waits, and nothing while it does neither", () => {
    expect(of({ state: "busy", task: "查日志", title: "继续" })).toBe("查日志");
    expect(of({ state: "waiting", task: "查日志" })).toBe("查日志");
    expect(of({ state: "idle", task: "查日志" })).toBeNull();
    expect(subtitleOf(session({ state: null, task: "查日志", offline: { code: "restorable" } }), "offline", free)).toBeNull();
    // Not listed by Claude Code for longer than it takes to start, it is shown as waiting.
    expect(of({ state: null, task: "查日志" })).toBe("查日志");
  });

  test("of a worker whose task name is that of a task the board dispatched to it before is its latest prompt instead", () => {
    expect(of({ state: "busy", task: "#7 修复登录", title: "再跑一遍" })).toBe("再跑一遍");
    expect(of({ state: "busy", task: "#7 修复登录" })).toBeNull();
    // A number no task dispatched to it has, and a board that cannot be read, say nothing against the name.
    expect(of({ state: "busy", task: "#70 修复登录", title: "再跑一遍" })).toBe("#70 修复登录");
    expect(of({ state: "busy", task: "#7 修复登录", title: "再跑一遍" }, unreadable)).toBe("#7 修复登录");
  });

  test("of a worker without a task name is its latest prompt while it works or waits", () => {
    expect(of({ state: "busy", title: "再跑一遍" })).toBe("再跑一遍");
    expect(of({ state: "idle", title: "再跑一遍" })).toBeNull();
  });

  test("of a dispatcher and a standalone session is the title the snapshot gives them, also while idle", () => {
    const board: Board = { tasks: [task(1, "gated")], slots: [] };
    expect(of({ kind: "dispatcher", name: "dispatcher", title: "调度与派工" }, { board })).toBe("调度与派工");
    expect(of({ kind: "standalone", board: null, title: "atlas" }, undefined)).toBe("atlas");
  });
});
