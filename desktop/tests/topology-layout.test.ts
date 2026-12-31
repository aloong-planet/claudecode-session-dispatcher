// Where the topology places the tasks of a board, and which lines join them (docs/specs/session-workspace-topology.md).

import { describe, expect, test } from "vitest";
import type { BoardTask } from "../src/backend.ts";
import { layoutOf, route } from "../src/topologyLayout.ts";

type Row = [number: number, status: BoardTask["status"], ...dependencies: number[]];

/** The layout of a board, each place by its key: `#<number>` for a task, `<from>><to>@<column>` for the gap of a line. */
function laidOut(rows: Row[]) {
  const { settled, columns, lines } = layoutOf(
    rows.map(([number, status, ...dependencies]) => ({ number, title: `task ${number}`, tier: null, status, dependencies, slot: null, report: null, gate: null })),
  );
  return { settled: settled.map((place) => place.key).join(" "), columns: columns.map((places) => places.map((place) => place.key).join(" ")), lines };
}

describe("the two parts", () => {
  // session-workspace-topology::US-001/AC-07
  test("a completed task is settled once all it depends on are, and one that depends on a task opened again is not", () => {
    const { settled, columns } = laidOut([
      [1, "completed", 6],
      [2, "completed", 1],
      [3, "ready"],
      [4, "completed", 3],
      [5, "completed", 1, 4],
      [6, "completed"],
    ]);

    expect(settled).toBe("#1 #2 #6");
    expect(columns).toEqual(["1>5@1 #3", "1>5@2 #4", "#5"]);
  });

  // session-workspace-topology::US-001/AC-07
  test("a board can have one part alone", () => {
    expect(laidOut([[1, "completed"], [2, "completed", 1]])).toEqual({ settled: "#1 #2", columns: [], lines: [] });
    expect(laidOut([[1, "ready"], [2, "pending", 1]])).toMatchObject({ settled: "", columns: ["#1", "#2"] });
  });
});

describe("the columns", () => {
  // session-workspace-topology::US-001/AC-08, on numbers that do not follow the dependencies
  test("a task stands before the leftmost that depends on it, and one nothing depends on at its depth", () => {
    // 9 → 1 → 4 → 6, which 2 joins at its end and 8 from the start, as 3 depends on 8, too; 7 ends after 9, and 5 is alone.
    const { columns } = laidOut([
      [1, "pending", 9],
      [2, "ready"],
      [3, "pending", 8],
      [4, "pending", 1],
      [5, "ready"],
      [6, "pending", 2, 4, 8],
      [7, "pending", 9],
      [8, "ready"],
      [9, "dispatched"],
    ]);

    expect(columns).toEqual(["#5 #8 #9", "#3 8>6@2 #1 #7", "#2 8>6@3 #4", "#6"]);
  });
});

// docs/specs/session-workspace-topology.md, "Order within a column". What is expected of the larger boards was worked out from the
// spec's words by another program.
describe("the order within a column", () => {
  test("follows the numbers of the settled tasks, whose list keeps its order", () => {
    expect(laidOut([[1, "completed"], [2, "completed"], [3, "pending", 2], [4, "pending", 1], [5, "pending", 3], [6, "pending", 4]])).toMatchObject({
      settled: "#1 #2",
      columns: ["#4 #3", "#6 #5"],
    });
  });

  test("goes by both neighbouring columns, twice over", () => {
    const { settled, columns } = laidOut([
      [1, "completed"],
      [2, "completed", 1],
      [3, "completed", 1],
      [4, "completed", 3],
      [5, "completed", 1],
      [6, "completed", 3],
      [7, "completed", 2],
      [8, "completed", 1],
      [9, "completed", 8],
      [10, "completed"],
      [11, "completed", 4],
      [12, "completed", 2, 3, 4, 5, 7],
      [13, "dispatched", 8, 10],
      [14, "dispatched"],
      [15, "awaiting_acceptance", 12],
      [16, "awaiting_acceptance", 5],
      [17, "gated", 6],
      [18, "failed"],
      [19, "pending", 13, 15, 17],
      [20, "pending", 19],
      [21, "pending", 16],
    ]);

    expect(settled).toBe("#1 #2 #3 #4 #5 #6 #7 #8 #9 #10 #11 #12");
    expect(columns).toEqual(["#14 #16 #17 #13 #15 #18", "#21 #19", "#20"]);
  });

  test("keeps places with equal means as they were", () => {
    // In the first column two means are equal whose sums, rounded, are not.
    const { columns } = laidOut([
      [1, "completed", 9],
      [2, "failed", 4, 5, 7],
      [3, "completed", 7, 8],
      [4, "completed", 8, 9],
      [5, "gated", 1, 3, 9],
      [6, "gated"],
      [7, "awaiting_acceptance", 1],
      [8, "gated", 1],
      [9, "completed"],
    ]);

    expect(columns).toEqual(["1>5@1 #7 #8 #6 9>5@1 9>4@1", "7>2@2 1>5@2 #3 9>5@2 8>4@2 9>4@2", "7>2@3 #5 #4", "#2"]);
  });
});

describe("the lines", () => {
  // session-workspace-topology::US-001/AC-09
  test("run from each task to those of 未完成 that depend on it, through a gap in each column between", () => {
    const { lines } = laidOut([
      [1, "completed"],
      [2, "completed", 1],
      [3, "ready", 1],
      [4, "completed", 3],
      [5, "pending", 1, 3, 4],
    ]);

    expect(lines).toEqual([
      { key: "1>3", done: true, stops: ["#1", "#3"] },
      { key: "3>4", done: false, stops: ["#3", "#4"] },
      { key: "1>5", done: true, stops: ["#1", "1>5@1", "1>5@2", "#5"] },
      { key: "3>5", done: false, stops: ["#3", "3>5@2", "#5"] },
      { key: "4>5", done: true, stops: ["#4", "#5"] },
    ]);
  });

  // session-workspace-topology::US-001/AC-09
  test("start at the right edge of the first place, end at the left edge of the last, and cross those between", () => {
    const from = { left: 0, right: 160, middle: 40 };
    const gap = { left: 200, right: 370, middle: 11 };
    const to = { left: 406, right: 576, middle: 90 };

    expect(route(from, to)).toBe("M160 40C283 40,283 90,406 90");
    expect(route(from, gap, to)).toBe("M160 40C180 40,180 11,200 11L370 11C388 11,388 90,406 90");
  });
});
