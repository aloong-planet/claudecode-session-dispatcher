// The workers of a pool that have nothing to do, which share one line of the sidebar (session-workspace::US-002/AC-12).

import type { BoardRead } from "./boards.ts";
import type { Shown } from "./shown.ts";
import { stateLabels } from "./sidebar.ts";

/** What the sidebar goes by to place a worker: what the window shows of it, and the number of the task it holds. */
export interface Placed {
  shown: Shown;
  holds: number | null;
}

/** Whether a worker shares that line: it holds no task, and its session is neither busy nor waiting (session-workspace::US-002/AC-11). */
export const isFree = ({ holds, shown }: Placed): boolean => holds === null && shown.state !== "busy" && shown.state !== "waiting";

/**
 * What stands before the name of a free worker that the window shows as `shown`: its label, or what is said of one that has
 * none, by the last read of its dispatcher's board (session-workspace::US-002/AC-14); null while nothing is known of it.
 */
export function freeWord({ state, label }: Shown, read: BoardRead | undefined): string | null {
  if (label !== null || state === null) return label;
  if (state === "starting") return "启动中";
  return read && "error" in read ? "任务板读不出来" : null;
}

/** `workers` by the word that stands before their names, 空闲 first and the others in the order of their first worker. */
export function byWord<W extends { word: string | null }>(workers: readonly W[]): [string | null, W[]][] {
  const { idle } = stateLabels;
  const words = [...new Set(workers.map(({ word }) => word))];
  return [...words.filter((word) => word === idle), ...words.filter((word) => word !== idle)].map((word) => [word, workers.filter((worker) => worker.word === word)]);
}

/** Which of the free `workers` gives the line its dot: an idle one, else a starting one, else the first. */
export function dotOf<W extends Placed>(workers: readonly W[]): W | undefined {
  return workers.find(({ shown }) => shown.state === "idle") ?? workers.find(({ shown }) => shown.state === "starting") ?? workers[0];
}
