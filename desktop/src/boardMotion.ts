// How the task board shows a read that found tasks in other statuses (session-workspace-task-board::US-005/AC-07 to AC-09): which
// cards move, what the counts show until they land, and the paths and timing of the moves. The board drives these
// with animation frames, which the test build gives a hidden window from a timer (desktop/e2e/README.md).
import type { BoardTask } from "./backend.ts";

export type Status = BoardTask["status"];
export type Counts = Record<Status, number>;

/** A card whose task a read found in another status. */
export type Move = { number: number; from: Status; to: Status; old: BoardTask };

const STATUSES: Status[] = ["ready", "pending", "dispatched", "awaiting_acceptance", "gated", "failed", "completed"];

/** The tasks of each status. */
export function countsOf(tasks: BoardTask[]): Counts {
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Counts;
  for (const task of tasks) counts[task.status] += 1;
  return counts;
}

/** The cards that move between `before` and `after`, two reads of one board: the tasks both have, in another status. */
export function movesBetween(before: BoardTask[], after: BoardTask[]): Move[] {
  const old = new Map(before.map((task) => [task.number, task]));
  return after.flatMap((task) => {
    const was = old.get(task.number);
    return was && was.status !== task.status ? [{ number: task.number, from: was.status, to: task.status, old: was }] : [];
  });
}

/** What the counts show while `moves` are in flight: each status counts what it held without the moving cards. */
export function heldCounts(after: Counts, moves: Move[]): Counts {
  const held = { ...after };
  for (const move of moves) {
    held[move.from] += 1;
    held[move.to] -= 1;
  }
  return held;
}

/** The CSS timing function `cubic-bezier(x1, y1, x2, y2)`: the eased progress at progress `t`. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  const slope = (a: number, b: number, s: number) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i += 1) {
      const error = at(x1, x2, s) - t;
      const d = slope(x1, x2, s);
      if (Math.abs(error) < 1e-7 || d === 0) break;
      s -= error / d;
    }
    // Bisection where Newton's steps left the curve's range.
    if (!(s >= 0 && s <= 1) || Math.abs(at(x1, x2, s) - t) > 1e-5) {
      let low = 0;
      let high = 1;
      s = t;
      for (let i = 0; i < 40; i += 1) {
        if (at(x1, x2, s) < t) low = s; else high = s;
        s = (low + high) / 2;
      }
    }
    return at(y1, y2, s);
  };
}

/** The timing of a card's flight and of the completion bar's growth. */
export const FLIGHT = { ms: 400, ease: cubicBezier(0.2, 0.7, 0.3, 1) };
export const BAR = { growMs: 450, ease: cubicBezier(0.2, 0.7, 0.3, 1), flashMs: 300, growsAfterMs: 160 };
export const DOT = { ms: 500 };

/** An ease in and out for the dot's flight. */
export function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export type Point = { x: number; y: number };
export type Box = { left: number; top: number; right: number; bottom: number };

/**
 * Where the dot leaves: the centre of the card's box `card`, or, when that lies outside the visible part of the list
 * `list` within the board `board`, the nearest point of it (session-workspace-task-board::US-005/AC-08).
 */
export function dotStart(board: Box, list: Box, card: Box): Point {
  const seen = { left: Math.max(board.left, list.left), top: Math.max(board.top, list.top), right: Math.min(board.right, list.right), bottom: Math.min(board.bottom, list.bottom) };
  const area = seen.left < seen.right && seen.top < seen.bottom ? seen : board;
  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
  return { x: clamp((card.left + card.right) / 2, area.left, area.right), y: clamp((card.top + card.bottom) / 2, area.top, area.bottom) };
}

/** The point at `t` of the curve from `a` to `z`, which bows upward, or leftward for a vertical flight. */
export function along(a: Point, z: Point, t: number): Point {
  const dx = z.x - a.x;
  const dy = z.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  let nx = dy / length;
  let ny = -dx / length;
  if (Math.abs(ny) < 0.2 ? nx > 0 : ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const bow = Math.min(Math.max(length * 0.22, 24), 110);
  const cx = (a.x + z.x) / 2 + nx * bow;
  const cy = (a.y + z.y) / 2 + ny * bow;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * z.x, y: u * u * a.y + 2 * u * t * cy + t * t * z.y };
}

/** A run of animation frames for `ms`, handing `frame` the eased progress; `done` settles when it ends or is cancelled. */
export function tween(ms: number, ease: (t: number) => number, frame: (progress: number) => void): { done: Promise<boolean>; cancel: () => void } {
  let id = 0;
  let finish: (ended: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => { finish = resolve; });
  let start: number | undefined;
  const step = (now: number) => {
    start ??= now;
    const t = Math.min(1, (now - start) / ms);
    frame(ease(t));
    if (t < 1) id = requestAnimationFrame(step);
    else finish(true);
  };
  frame(0);
  id = requestAnimationFrame(step);
  return { done, cancel: () => { cancelAnimationFrame(id); finish(false); } };
}

/** Whether the system asks for reduced motion (session-workspace-task-board::US-005/AC-09); asked at each read. */
export function motionReduced(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
