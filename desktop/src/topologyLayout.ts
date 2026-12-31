// Where the topology places the tasks of a board, and which lines join them (docs/specs/session-workspace-topology.md): the
// list 已完成 at the left, and beside it the columns of 未完成. What a place measures is known only once it is drawn;
// `route` then gives the path of a line through the boxes of its places.

import type { BoardTask } from "./backend.ts";

/** A place in a column: a task's node, or, with no task, the gap in which a line passes over the column. */
export interface Place {
  key: string;
  task: BoardTask | null;
}

/** A line from a task to one that depends on it. */
export interface Line {
  key: string;
  /** Whether the task it comes from is completed. */
  done: boolean;
  /** The keys of the places it joins: the two tasks' and, between them, those of the gaps it runs through. */
  stops: string[];
}

export interface Layout {
  /** The places of 已完成, from top to bottom. */
  settled: Place[];
  /** The columns of 未完成 from left to right, each from top to bottom. */
  columns: Place[][];
  lines: Line[];
}

/** A place while the columns are put in order. */
interface Spot extends Place {
  /** What its column starts in the order of: a task's number, or for a gap the numbers of the two tasks its line joins. */
  start: readonly [number, number];
  /** What it is joined to in the column before its own, and in the one after. */
  before: Spot[];
  after: Spot[];
  /** Its index in its column, and the greatest index there. */
  at: number;
  last: number;
}

/**
 * `compute`, which works a value of a task out from the same value of others, by way of the function returned. A board's
 * dependencies have no cycle (task-board::US-001/AC-03).
 */
function remembered<T>(compute: (task: BoardTask) => T): (task: BoardTask) => T {
  const known = new Map<number, T>();
  return (task) => {
    if (!known.has(task.number)) known.set(task.number, compute(task));
    return known.get(task.number)!;
  };
}

/** Where `tasks`, all the tasks of a board, stand. */
export function layoutOf(tasks: readonly BoardTask[]): Layout {
  const byNumber = new Map(tasks.map((task) => [task.number, task]));
  const dependencies = (task: BoardTask) => task.dependencies.map((number) => byNumber.get(number)!);
  // session-workspace-topology::US-001/AC-07
  const isSettled = remembered((task): boolean => task.status === "completed" && dependencies(task).every(isSettled));
  const open = tasks.filter((task) => !isSettled(task));
  const dependents = new Map<number, BoardTask[]>();
  for (const task of open) for (const number of task.dependencies) dependents.set(number, [...(dependents.get(number) ?? []), task]);

  // session-workspace-topology::US-001/AC-08, with the list 已完成 as column 0
  const depth = remembered((task): number => 1 + Math.max(0, ...dependencies(task).filter((each) => !isSettled(each)).map(depth)));
  const column = remembered((task): number => {
    if (isSettled(task)) return 0;
    const after = dependents.get(task.number);
    return after ? Math.min(...after.map(column)) - 1 : depth(task);
  });

  const columns: Spot[][] = Array.from({ length: 1 + Math.max(0, ...open.map(column)) }, () => []);
  const stand = (at: number, place: Place, start: Spot["start"]): Spot => {
    const spot = { ...place, start, before: [], after: [], at: 0, last: 0 };
    columns[at]!.push(spot);
    return spot;
  };
  const nodes = new Map(tasks.map((task) => [task.number, stand(column(task), { key: `#${task.number}`, task }, [task.number, 0])]));

  // session-workspace-topology::US-001/AC-09
  const lines: Line[] = [];
  for (const task of open) {
    for (const from of dependencies(task)) {
      const key = `${from.number}>${task.number}`;
      const stops = [nodes.get(from.number)!];
      for (let at = column(from) + 1; at < column(task); at += 1) stops.push(stand(at, { key: `${key}@${at}`, task: null }, [from.number, task.number]));
      stops.push(nodes.get(task.number)!);
      stops.reduce((one, next) => {
        one.after.push(next);
        next.before.push(one);
        return next;
      });
      lines.push({ key, done: from.status === "completed", stops: stops.map((stop) => stop.key) });
    }
  }

  order(columns);
  const [settled, ...rest] = columns.map((spots) => spots.map((spot): Place => ({ key: spot.key, task: spot.task }))) as [Place[], ...Place[][]];
  return { settled, columns: rest, lines };
}

/**
 * Orders the places of each column (docs/specs/session-workspace-topology.md, "Order within a column"). The first of `columns`
 * is the list 已完成, which has no places where no task is settled.
 */
function order(columns: Spot[][]): void {
  const count = (column: Spot[]) => column.forEach((spot, at) => Object.assign(spot, { at, last: column.length - 1 }));
  for (const column of columns) {
    column.sort((one, other) => one.start[0] - other.start[0] || one.start[1] - other.start[1]);
    count(column);
  }
  const sortBy = (side: "before" | "after", column: Spot[]) => {
    const position = new Map(column.map((spot) => [spot, meanPosition(spot[side].length > 0 ? spot[side] : [spot])]));
    column.sort((one, other) => position.get(one)! - position.get(other)!);
    count(column);
  };
  const [, ...open] = columns;
  for (let turn = 0; turn < 2; turn += 1) {
    for (const column of open) sortBy("before", column);
    for (const column of open.slice(0, -1).reverse()) sortBy("after", column);
  }
}

/** The mean position of `spots`, which stand in one column. It is one quotient of whole numbers, so that equal means are equal numbers. */
function meanPosition(spots: readonly Spot[]): number {
  const { last } = spots[0]!;
  return last === 0 ? 0.5 : spots.reduce((sum, { at }) => sum + at, 0) / (spots.length * last);
}

/** What a line goes by of a place: its left and its right edge, and the middle of its height. */
export interface Stop {
  left: number;
  right: number;
  middle: number;
}

/** The path of a line: from the right edge of `first` to the left edge of the last of `rest`, straight across those between. */
export function route(first: Stop, ...rest: Stop[]): string {
  let { right: x, middle: y } = first;
  let path = `M${x} ${y}`;
  rest.forEach(({ left, right, middle }, at) => {
    const bend = Math.max(18, (left - x) / 2);
    path += `C${x + bend} ${y},${left - bend} ${middle},${left} ${middle}`;
    if (at < rest.length - 1) path += `L${right} ${middle}`;
    [x, y] = [right, middle];
  });
  return path;
}
