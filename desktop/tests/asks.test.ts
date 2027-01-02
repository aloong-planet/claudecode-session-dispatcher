// What waits for the owner: which items 等你处理 has, in which order, what each says, and which one comes next.

import { describe, expect, test } from "vitest";
import { asksOf, inOrder, nextAsk, placeIn, type Ask, type Place } from "../src/asks.ts";
import type { BoardTask, Session } from "../src/backend.ts";
import type { BoardRead } from "../src/boards.ts";
import { shownOf } from "../src/shown.ts";
import type { SidebarProject } from "../src/sidebar.ts";

const NOW = 1_800_000_000;

/** A session of atlas that waits, unless `fields` says otherwise. */
function session(kind: Session["kind"], name: string, fields: Partial<Session> = {}): Session {
  return {
    id: name,
    kind,
    dispatcherId: null,
    project: "atlas",
    projectKey: "/work/atlas",
    name,
    folder: "/work/atlas",
    created: 100,
    state: "waiting",
    waitingFor: null,
    board: null,
    task: null,
    title: null,
    turnEndedAt: null,
    unseen: null,
    offline: null,
    hibernated: null,
    ...fields,
  };
}

const task = (number: number, title: string, fields: Partial<BoardTask> = {}): BoardTask => ({ number, title, tier: null, status: "ready", dependencies: [], slot: null, report: null, gate: null, ...fields });
const gated = (number: number, title: string, question: string): BoardTask => task(number, title, { status: "gated", gate: { question, options: [] } });

/** The items of `project`, whose dispatchers' boards were last read as `reads` has them by the dispatcher's name. */
function asksIn(project: SidebarProject, reads: Record<string, BoardRead>) {
  const readOf = ({ board }: Session) => (board === null ? undefined : reads[board]);
  return asksOf(project, (each) => shownOf(each, { ended: each.offline ? "已离线" : null, read: readOf(each), now: NOW, statesKnown: true }), readOf);
}

describe("the items of a project", () => {
  // session-workspace-waiting::US-007/AC-01, session-workspace-waiting::US-007/AC-02
  test("are, pool by pool, the dispatcher's prompt, its gates by number and its workers' prompts, then the standalone sessions' prompts", () => {
    const lead = { dispatcherId: "lead", board: "lead" };
    const project: SidebarProject = {
      key: "/work/atlas",
      name: "atlas",
      dispatchers: [
        {
          session: session("dispatcher", "lead", { board: "lead", waitingFor: "permission prompt", title: "调度与派工" }),
          workers: [
            session("worker", "w1", { ...lead, waitingFor: "input needed", task: "#3 旧的任务名", title: "继续" }),
            session("worker", "w2", { ...lead, state: "busy", task: "整理发布说明" }),
            session("worker", "w3", { ...lead, waitingFor: "dialog open", task: "查日志" }),
            // Claude Code does not list it, long after its start, and nothing says what it is for.
            session("worker", "w4", { ...lead, state: null }),
          ],
        },
        // Offline, it does not run: its board's gate is no item.
        { session: session("dispatcher", "rest", { board: "rest", state: null, offline: { code: "restorable" } }), workers: [] },
        { session: session("dispatcher", "qa", { board: "qa", state: "busy" }), workers: [] },
      ],
      sessions: [session("standalone", "chat", { waitingFor: "sandbox request", title: "记要点" })],
    };
    const reads: Record<string, BoardRead> = {
      lead: {
        board: {
          tasks: [gated(2, "选数据库", "用哪个数据库？"), task(3, "修复登录", { status: "dispatched", slot: "w1" }), gated(12, "发布", "现在发布吗？")],
          slots: [{ slot: "w1", dispatched: [3], holds: { task: 3, reported: false, dispatchedAt: "2026-12-30T09:00:00.000Z" } }],
        },
      },
      rest: { board: { tasks: [gated(1, "旧任务", "还做吗？")], slots: [] } },
      qa: { board: { tasks: [gated(4, "验收", "谁来验收？")], slots: [] } },
    };

    expect(asksIn(project, reads).map((ask) => [ask.session.id, ask.question, ask.where, ask.kind, ask.hint])).toEqual([
      ["lead", "要你批准一个操作", "atlas · lead", "终端", "要你批准一个操作 · atlas / lead · 调度与派工"],
      ["lead", "用哪个数据库？", "atlas · lead", "闸门 #2", "用哪个数据库？ · atlas / lead · #2 选数据库"],
      ["lead", "现在发布吗？", "atlas · lead", "闸门 #12", "现在发布吗？ · atlas / lead · #12 发布"],
      ["w1", "有一个问题要你回答", "atlas · w1 · 修复登录", "终端", "有一个问题要你回答 · atlas / lead / w1 · #3 修复登录"],
      ["w3", "终端里有提示等你", "atlas · w3 · 查日志", "终端", "终端里有提示等你 · atlas / lead / w3 · 查日志"],
      ["w4", "终端里有提示等你", "atlas · w4", "终端", "终端里有提示等你 · atlas / lead / w4"],
      ["qa", "谁来验收？", "atlas · qa", "闸门 #4", "谁来验收？ · atlas / qa · #4 验收"],
      ["chat", "要你批准一个操作", "atlas · chat", "终端", "要你批准一个操作 · atlas / chat · 记要点"],
    ]);
  });

  // session-workspace::US-002/AC-14, session-workspace-waiting::US-007/AC-02
  test("have no gate of a board that cannot be read or was not read yet, and a worker's task name where its title was", () => {
    const worker = session("worker", "w1", { dispatcherId: "lead", board: "lead", task: "#3 修复登录" });
    const project: SidebarProject = { key: "/work/atlas", name: "atlas", dispatchers: [{ session: session("dispatcher", "lead", { board: "lead", state: "idle" }), workers: [worker] }], sessions: [] };

    for (const reads of [{ lead: { error: "invalid task board records" } }, {}]) {
      expect(asksIn(project, reads as Record<string, BoardRead>).map((ask) => [ask.session.id, ask.where])).toEqual([["w1", "atlas · w1 · #3 修复登录"]]);
    }
  });
});

// session-workspace-waiting::US-007/AC-01, session-workspace-waiting::US-007/AC-08
test("unseen sessions follow what waits for an answer in every project, those an error stopped first, each named with what else is known of it", () => {
  const lead = { dispatcherId: "lead", board: "lead" };
  const busy = (name: string) => session("worker", name, { ...lead, state: "busy" });
  const idle = { state: "idle" } as const;
  const atlas: SidebarProject = {
    key: "/work/atlas",
    name: "atlas",
    dispatchers: [
      // It has put a gate and has stopped again since: an item for each.
      { session: session("dispatcher", "lead", { ...idle, board: "lead", unseen: "done", title: "发布 2.0" }), workers: [busy("w1"), busy("w2"), session("worker", "w3", { ...lead, ...idle })] },
      { session: session("dispatcher", "qa", { ...idle, unseen: "cutOff" }), workers: [] },
    ],
    sessions: [session("standalone", "chat", { ...idle, unseen: "error", title: "记要点" }), session("standalone", "draft", idle)],
  };
  const notes: SidebarProject = { key: "/work/notes", name: "notes", dispatchers: [], sessions: [session("standalone", "ask"), session("standalone", "log", { ...idle, unseen: "error" })] };
  const reads: Record<string, BoardRead> = { lead: { board: { tasks: [gated(2, "选数据库", "用哪个数据库？")], slots: [] } } };

  const asks = inOrder([atlas, notes].flatMap((project) => asksIn(project, reads)));

  expect(asks.map((ask) => [ask.question, ask.where, ask.kind, ask.hint])).toEqual([
    ["用哪个数据库？", "atlas · lead", "闸门 #2", "用哪个数据库？ · atlas / lead · #2 选数据库"],
    ["终端里有提示等你", "notes · ask", "终端", "终端里有提示等你 · notes / ask"],
    ["qa", "atlas", "出错停下", "atlas / qa · 做到一半被切断了，你还没看过"],
    ["chat", "atlas · 记要点", "出错停下", "atlas / chat · 因为出错停下了，你还没看过 · 记要点"],
    ["log", "notes", "出错停下", "notes / log · 因为出错停下了，你还没看过"],
    ["lead", "atlas · 2 个 worker 还在跑 · 发布 2.0", "做完了", "atlas / lead · 做完了，你还没看过 · 2 个 worker 还在跑 · 发布 2.0"],
  ]);
});

// session-workspace-waiting::US-007/AC-05
test("the next item is the one after the last of the session shown, also once that session's have gone, and else the first", () => {
  const named = (name: string, unseen: Session["unseen"] = "done") => session("standalone", name, { state: unseen ? "idle" : "busy", unseen });
  const asksOfAll = (...sessions: Session[]) => asksIn({ key: "/work/atlas", name: "atlas", dispatchers: [], sessions }, {});
  /** Where the heading goes from each of `steps`: the block's items, and the session the terminal area shows, if any. */
  const walk = (...steps: [asks: Ask[], shown: string | undefined][]) => {
    let place: Place | null = null;
    return steps.map(([asks, shown]) => {
      place = placeIn(asks, shown === undefined ? undefined : { id: shown, key: shown }, place);
      return nextAsk(asks, shown === undefined ? null : place)?.session.name;
    });
  };
  const [a, b, c, d] = [named("a"), named("b"), named("c"), named("d")];

  // While its item is there: the one after it, and the first after the last. Without one, or while no session is shown: the first.
  expect(walk([asksOfAll(a, b, c), "a"], [asksOfAll(a, b, c), "c"], [asksOfAll(a, b, c), "other"], [asksOfAll(a, b, c), undefined])).toEqual(["b", "a", "a", "a"]);
  // b is seen; then a new item comes before the next one, which goes in turn.
  expect(walk([asksOfAll(a, b, c, d), "b"], [asksOfAll(a, c, d), "b"], [asksOfAll(a, named("new"), c, d), "b"], [asksOfAll(a, d), "b"], [asksOfAll(a), "b"])).toEqual(["c", "c", "c", "d", "a"]);
  // The settings stand in its place for a while, and another session is selected after that.
  expect(walk([asksOfAll(a, b, c), "b"], [asksOfAll(a, c), "b"], [asksOfAll(a, c), undefined], [asksOfAll(a, c), "b"], [asksOfAll(a, c), "other"], [asksOfAll(a, c), "b"])).toEqual(["c", "c", "a", "c", "a", "a"]);

  // A dispatcher's prompt and its gates: the one after the last of them.
  const lead = session("dispatcher", "lead", { board: "lead" });
  const asks = asksIn({ key: "/work/atlas", name: "atlas", dispatchers: [{ session: lead, workers: [] }], sessions: [session("standalone", "chat")] }, { lead: { board: { tasks: [gated(1, "选数据库", "用哪个数据库？"), gated(2, "发布", "现在发布吗？")], slots: [] } } });
  expect(asks.map((ask) => ask.session.name)).toEqual(["lead", "lead", "lead", "chat"]);
  expect(walk([asks, "lead"])).toEqual(["chat"]);
  expect(nextAsk([], null)).toBeUndefined();
});
