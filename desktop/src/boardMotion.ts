// How the task board shows a read that found tasks in other statuses (session-workspace-task-board::US-005/AC-07 to AC-09): which
// cards move, what the counts show until they land, and what of the paths and timing of the moves is the board's own.
import type { BoardTask } from "./backend.ts";
import { cubicBezier, type Point } from "./motion.ts";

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

/** The timing of the completion bar's growth. */
export const BAR = { growMs: 450, ease: cubicBezier(0.2, 0.7, 0.3, 1), flashMs: 300, growsAfterMs: 160 };
export const DOT = { ms: 500 };

/** An ease in and out for the dot's flight. */
export function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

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
