// The task boards of the dispatchers the sidebar lists, each as its last read found it
// (session-workspace-task-board::US-005/AC-07; ADR-0014). Every read holds for the sidebar and the drawer alike.

import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { onBoardMessage, readTaskBoard, type Board, type Session } from "./backend.ts";
import { BoardReads } from "./boardReads.ts";

/** What a read of a board found: the board or, where it cannot be read, the error's own text. */
export type BoardRead = { board: Board } | { error: string };

/** How many of a board's tasks are completed, and how many it has. */
export interface Completion {
  done: number;
  total: number;
}

/** The completion of the board that `read` found; null while there is none, as it has no tasks, cannot be read or was not yet. */
export function completionOf(read: BoardRead | undefined): Completion | null {
  const tasks = read && "board" in read ? read.board.tasks : [];
  return tasks.length > 0 ? { done: tasks.filter((task) => task.status === "completed").length, total: tasks.length } : null;
}

/** What the drawer can do with the board it shows. */
export interface Watch {
  /** Cards are in flight: the board is not read again until `release`. */
  hold(): void;
  release(): void;
  /** The drawer shows the board no more. */
  close(): void;
}

type Followed = { reads: BoardReads; watchers: Set<(read: BoardRead) => void> };

export class Boards {
  private readonly followed = new Map<string, Followed>();
  private found: ReadonlyMap<string, BoardRead> = new Map();
  private readonly listeners = new Set<() => void>();

  /** The last read of each board, by the board's key; a board that has not been read yet has none. */
  readonly lastReads = (): ReadonlyMap<string, BoardRead> => this.found;

  /** Calls `listener` after each read, until the returned function is called. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Follows the boards of the dispatchers among `sessions` and no others: a new one is read at once. */
  follow(sessions: readonly Session[]): void {
    const dispatchers = new Map(sessions.flatMap((each) => (each.kind === "dispatcher" && each.board !== null ? [[each.board, each] as const] : [])));
    for (const [key, { reads }] of this.followed) {
      if (dispatchers.has(key)) continue;
      reads.stop();
      this.followed.delete(key);
      this.found = new Map([...this.found].filter(([each]) => each !== key));
    }
    for (const [key, dispatcher] of dispatchers) if (!this.followed.has(key)) this.start(key, dispatcher);
  }

  /** Reads the board `key` once more: for a board message, and as the drawer starts to show it in a topology. */
  readonly ask = (key: string): void => this.followed.get(key)?.reads.ask();

  /** The drawer starts to show the board `key`, which is followed: `show` is given what each read from now on finds. */
  watch(key: string, show: (read: BoardRead) => void): Watch {
    const followed = this.followed.get(key);
    if (!followed) throw new Error("The board shown is of no listed dispatcher.");
    const { reads, watchers } = followed;
    watchers.add(show);
    reads.ask();
    return {
      hold: () => reads.hold(),
      release: () => reads.release(),
      close: () => {
        watchers.delete(show);
        reads.release();
      },
    };
  }

  private start(key: string, { folder, project, name }: Session): void {
    const watchers: Followed["watchers"] = new Set();
    const reads = new BoardReads(async () => {
      const read = await readTaskBoard(folder, `${project}.${name}`).then(
        (board): BoardRead => ({ board }),
        (error: unknown): BoardRead => ({ error: error instanceof Error ? error.message : String(error) }),
      );
      // Its dispatcher may have left the list while it was read.
      if (this.followed.get(key)?.reads !== reads) return;
      this.found = new Map(this.found).set(key, read);
      for (const show of watchers) show(read);
      for (const listener of this.listeners) listener();
    });
    this.followed.set(key, { reads, watchers });
    reads.start();
  }
}

/** The boards of the dispatchers among `sessions`, which the sidebar lists, and their last reads. */
export function useBoards(sessions: readonly Session[]): { boards: Boards; lastReads: ReadonlyMap<string, BoardRead> } {
  const [boards] = useState(() => new Boards());
  // The window listens before it first reads, so that no change between the two goes unread.
  useLayoutEffect(() => {
    const listening = onBoardMessage(boards.ask).catch(() => undefined);
    return () => {
      void listening.then((unlisten) => unlisten?.());
      boards.follow([]);
    };
  }, [boards]);
  // A layout effect, as a drawer drawn together with the list watches its board in an effect, which comes after.
  useLayoutEffect(() => boards.follow(sessions), [boards, sessions]);
  return { boards, lastReads: useSyncExternalStore(boards.subscribe, boards.lastReads) };
}
