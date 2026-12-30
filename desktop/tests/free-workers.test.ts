// Which workers of a pool share the line of the free ones, and what that line says of them (session-workspace::US-002/AC-12).

import { describe, expect, test } from "vitest";
import type { BoardRead } from "../src/boards.ts";
import { byWord, dotOf, freeWord, isFree } from "../src/freeWorkers.ts";
import type { Shown } from "../src/shown.ts";

const shown = (state: Shown["state"], label: string | null = null): Shown => ({ state, work: null, label, hint: null });
const readable: BoardRead = { board: { tasks: [], slots: [] } };
const unreadable: BoardRead = { error: "invalid task board records" };

describe("a free worker", () => {
  // session-workspace::US-002/AC-11
  test.each<[string, Shown["state"], number | null, boolean]>([
    ["idle without a task", "idle", null, true],
    ["starting without a task", "starting", null, true],
    ["offline without a task", "offline", null, true],
    ["running without a known state", null, null, true],
    ["busy without a task", "busy", null, false],
    ["waiting without a task", "waiting", null, false],
    ["stopped on its task", "idle", 4, false],
    ["just dispatched", "starting", 4, false],
    ["offline with its task", "offline", 4, false],
  ])("is one that has nothing to do: %s", (_, state, holds, free) => {
    expect(isFree({ shown: shown(state), holds })).toBe(free);
  });

  // session-workspace::US-002/AC-12, session-workspace::US-002/AC-14, session-workspace-creation::US-001/AC-08
  test("stands after its label, or after what is said of one that has none", () => {
    expect(freeWord(shown("idle", "空闲"), readable)).toBe("空闲");
    expect(freeWord(shown("offline", "已休眠"), unreadable)).toBe("已休眠");
    expect(freeWord(shown("starting"), unreadable)).toBe("启动中");
    expect(freeWord(shown("idle"), unreadable)).toBe("任务板读不出来");
    // Before the board's first read, and without Claude Code.
    expect(freeWord(shown("idle"), undefined)).toBeNull();
    expect(freeWord(shown(null), unreadable)).toBeNull();
  });
});

describe("the line of the free workers", () => {
  const worker = (name: string, word: string | null) => ({ name, word });

  // session-workspace::US-002/AC-12
  test("has each word once, 空闲 first and the others in the order of their first worker", () => {
    const line = byWord([worker("w1", "已休眠"), worker("w2", "启动中"), worker("w3", "空闲"), worker("w4", "已离线"), worker("w5", "已休眠"), worker("w6", "空闲")]);

    expect(line.map(([word, workers]) => [word, ...workers.map(({ name }) => name)])).toEqual([
      ["空闲", "w3", "w6"],
      ["已休眠", "w1", "w5"],
      ["启动中", "w2"],
      ["已离线", "w4"],
    ]);
    // Of a board that cannot be read, no worker is 空闲.
    expect(byWord([worker("w1", "已离线"), worker("w2", "任务板读不出来")]).map(([word]) => word)).toEqual(["已离线", "任务板读不出来"]);
  });

  // session-workspace::US-002/AC-12
  test("has the dot of an idle worker, else of a starting one, else of the first", () => {
    const [offline, starting, idle] = [shown("offline", "已离线"), shown("starting"), shown("idle", "空闲")].map((each) => ({ shown: each, holds: null })) as [
      { shown: Shown; holds: null },
      { shown: Shown; holds: null },
      { shown: Shown; holds: null },
    ];

    expect(dotOf([offline, starting, idle])).toBe(idle);
    expect(dotOf([offline, starting])).toBe(starting);
    expect(dotOf([offline, { ...offline }])).toBe(offline);
    expect(dotOf([])).toBeUndefined();
  });
});
