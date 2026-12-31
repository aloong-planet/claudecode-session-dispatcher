import { describe, expect, test } from "vitest";
import type { BoardTask } from "../src/backend.ts";
import { countsOf, dotStart, heldCounts, movesBetween } from "../src/boardMotion.ts";
import { BoardReads } from "../src/boardReads.ts";
import { along, cubicBezier } from "../src/motion.ts";

const task = (number: number, status: BoardTask["status"], title = `task ${number}`): BoardTask =>
  ({ number, title, tier: null, status, dependencies: [], slot: null, report: null, gate: null });

describe("which cards a read moves", () => {
  // session-workspace-task-board::US-005/AC-07
  test("moves the cards whose tasks both reads have in another status, and no new, gone or unchanged one", () => {
    const before = [task(1, "ready"), task(2, "pending"), task(3, "dispatched"), task(4, "awaiting_acceptance")];
    const after = [task(1, "ready", "renamed"), task(2, "ready"), task(4, "completed"), task(5, "pending")];

    expect(movesBetween(before, after).map(({ number, from, to }) => [number, from, to])).toEqual([[2, "pending", "ready"], [4, "awaiting_acceptance", "completed"]]);
  });

  // session-workspace-task-board::US-005/AC-07: the counts change when the cards land.
  test("counts each moving card where it was until it lands", () => {
    const after = [task(1, "completed"), task(2, "ready"), task(3, "completed"), task(4, "failed")];
    const moves = movesBetween([task(1, "completed"), task(2, "pending"), task(3, "awaiting_acceptance"), task(4, "completed")], after);

    expect(heldCounts(countsOf(after), moves)).toEqual({ ready: 0, pending: 1, dispatched: 0, awaiting_acceptance: 1, gated: 0, failed: 0, completed: 2 });
  });
});

describe("the paths and timing of a move", () => {
  test("eases as CSS's cubic-bezier does", () => {
    // CSS's `ease`, cubic-bezier(0.25, 0.1, 0.25, 1), is about 0.8024 half way.
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    expect([ease(0), ease(1)]).toEqual([0, 1]);
    expect(ease(0.5)).toBeCloseTo(0.8024, 3);
  });

  // session-workspace-task-board::US-005/AC-08
  test.each([
    ["in view", { left: 120, top: 200, right: 320, bottom: 260 }, { x: 220, y: 230 }],
    ["below the column's visible part", { left: 120, top: 700, right: 320, bottom: 760 }, { x: 220, y: 500 }],
    ["right of the board's visible part", { left: 900, top: 200, right: 1100, bottom: 260 }, { x: 800, y: 230 }],
  ])("starts the dot at the landed card's centre or the nearest visible point: card %s", (_, card, start) => {
    const board = { left: 0, top: 100, right: 800, bottom: 600 };
    const column = { left: 110, top: 150, right: 1200, bottom: 500 };

    expect(dotStart(board, column, card)).toEqual(start);
  });

  test("flies the dot on a curve from its start to the bar, bowing upward", () => {
    const start = { x: 100, y: 400 };
    const end = { x: 500, y: 400 };

    expect(along(start, end, 0)).toEqual(start);
    expect(along(start, end, 1)).toEqual(end);
    expect(along(start, end, 0.5).y).toBeLessThan(400);
  });
});

describe("when the window reads a board it follows", () => {
  function reads() {
    const pending: (() => void)[] = [];
    let count = 0;
    const queue = new BoardReads(() => {
      count += 1;
      return new Promise<void>((resolve) => pending.push(resolve));
    });
    const finish = async () => {
      pending.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { queue, finish, count: () => count };
  }

  // session-workspace-task-board::US-005/AC-07
  test("reads once as it begins to follow the board, and once more for all that asked for a read during one", async () => {
    const { queue, finish, count } = reads();
    queue.start();
    queue.ask();
    queue.ask();
    expect(count()).toBe(1);

    await finish();
    expect(count()).toBe(2);
    await finish();
    expect(count()).toBe(2);
  });

  // ADR-0014: the board plays its reads in the order it makes them.
  test("waits for the cards in flight to land before it reads again", async () => {
    const { queue, finish, count } = reads();
    queue.start();
    await finish();
    queue.hold();
    queue.ask();
    expect(count()).toBe(1);

    queue.release();
    expect(count()).toBe(2);
  });

  test("reads no more once the board is followed no more", async () => {
    const { queue, finish, count } = reads();
    queue.start();
    queue.ask();
    queue.stop();
    await finish();

    expect(count()).toBe(1);
  });
});
