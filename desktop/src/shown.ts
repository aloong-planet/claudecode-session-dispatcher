// What the window shows of a session, in its row, its detail header, its board's header and on its task's card: its dot
// or icon and its label, and its subtitle. A worker's come from two things that are read apart, the state of its session
// and the task its dispatcher's board says it holds (docs/specs/session-workspace.md, "A worker that holds a task").

import type { BoardSlot, BoardTask, Session } from "./backend.ts";
import type { BoardRead } from "./boards.ts";
import { STARTING_SECONDS, shownState, stateLabels, type ShownState } from "./sidebar.ts";

/**
 * What is said in place of a session's state: what became of the task a worker holds, that a dispatcher's board has
 * unanswered gates, or that a dispatcher or standalone session is unseen, `broke` where its turn did not end with a
 * response. Its colours are in styles.css.
 */
export type Work = "stopped" | "review" | "failed" | "gate" | "back" | "gates" | "done" | "broke";

export interface Shown {
  /** The state of its session; null while nothing is known of it, and there is then neither dot nor label. */
  state: ShownState | "offline" | null;
  work: Work | null;
  /** None for a starting session, and for an idle worker of which nothing says whether it holds a task. */
  label: string | null;
  /** What its row's tooltip adds to its name and subtitle. */
  hint: string | null;
}

/** What `shownOf` and `subtitleOf` go by beside the session itself. */
export interface Known {
  /** For an offline session, the label that says how it ended (session-workspace::US-002/AC-02). */
  ended: string | null;
  /** The last read of the board of its dispatcher, or its own; undefined before the first, and for a standalone session. */
  read: BoardRead | undefined;
  /** The time, in seconds. */
  now: number;
  /** Whether Claude Code is found, without which no running session has a state (session-workspace-creation::US-001/AC-08). */
  statesKnown: boolean;
}

/** What a worker shows of the task it has reported, by the task's status now; no slot holds one that is `completed`. */
const reported: Partial<Record<BoardTask["status"], { work: Work; label: string; hint: string }>> = {
  awaiting_acceptance: { work: "review", label: "待验收", hint: "已交报告，等验收" },
  failed: { work: "failed", label: "失败", hint: "报告没能做完，等处理" },
  gated: { work: "gate", label: "闸门", hint: "任务有一个闸门没有答复" },
  ready: { work: "back", label: "待派工", hint: "闸门已答复，等任务派回来" },
  pending: { work: "back", label: "待派工", hint: "闸门已答复，等任务派回来" },
};

/** What an unseen session shows, by how its turn ended (session-workspace-waiting::US-008/AC-02, AC-06). */
export const unseen: Record<NonNullable<Session["unseen"]>, { work: "done" | "broke"; label: string; hint: string }> = {
  done: { work: "done", label: "做完了", hint: "做完了，你还没看过" },
  error: { work: "broke", label: "出错停下", hint: "因为出错停下了，你还没看过" },
  cutOff: { work: "broke", label: "出错停下", hint: "做到一半被切断了，你还没看过" },
};

const slotOf = (session: Session, read: BoardRead | undefined): BoardSlot | undefined =>
  read && "board" in read ? read.board.slots.find((each) => each.slot === session.name) : undefined;

/** The task the worker `session` holds, as the read of its dispatcher's board found it (task-board::REQ-007). */
export function heldTask(session: Session, read: BoardRead | undefined): (BoardTask & Omit<NonNullable<BoardSlot["holds"]>, "task">) | undefined {
  const holds = slotOf(session, read)?.holds;
  const task = holds && read && "board" in read ? read.board.tasks.find((each) => each.number === holds.task) : undefined;
  return holds && task ? { ...task, reported: holds.reported, dispatchedAt: holds.dispatchedAt } : undefined;
}

/**
 * Whether an idle worker still is to take up the task it was given at `dispatchedAt` (session-workspace::US-002/AC-10): for
 * 15 seconds, unless a turn of its conversation has ended since.
 */
function justDispatched(session: Session, dispatchedAt: string, now: number): boolean {
  const dispatched = Date.parse(dispatchedAt);
  if (now * 1000 - dispatched >= STARTING_SECONDS * 1000) return false;
  return session.turnEndedAt === null || Date.parse(session.turnEndedAt) <= dispatched;
}

function shownWorker(session: Session, { ended, read, now }: Known): Shown {
  const running = ended === null ? shownState(session, now) : null;
  if (running !== null && running !== "idle") return { state: running, work: null, label: stateLabels[running], hint: null };
  const held = heldTask(session, read);
  if (running && held && !held.reported && justDispatched(session, held.dispatchedAt, now)) return { state: "starting", work: null, label: null, hint: null };
  // session-workspace::US-002/AC-09
  const state = running ?? "offline";
  if (held && !held.reported) {
    const label = ended ?? "已停下";
    return { state, work: "stopped", label, hint: `${ended ?? "没有在运行"}，任务还没有交报告` };
  }
  const done = held && reported[held.status];
  if (done) return { state, ...done, hint: ended === null ? done.hint : `${done.hint}，会话${ended}` };
  if (ended !== null) return { state, work: null, label: ended, hint: null };
  // 空闲 says that the worker is free, which only its board can tell (session-workspace::US-002/AC-14).
  if (read && "board" in read) return { state, work: null, label: stateLabels.idle, hint: null };
  return { state, work: null, label: null, hint: read ? "任务板读不出来，不知道它手上有没有任务" : null };
}

/** What the window shows of `session`. */
export function shownOf(session: Session, known: Known): Shown {
  const { ended, read, now, statesKnown } = known;
  if (ended === null && !statesKnown) return { state: null, work: null, label: null, hint: null };
  if (session.kind === "worker") return shownWorker(session, known);
  if (ended !== null) return { state: "offline", work: null, label: ended, hint: null };
  const state = shownState(session, now);
  // session-workspace::US-002/AC-13
  const gates = session.kind === "dispatcher" && read && "board" in read ? read.board.tasks.filter((task) => task.status === "gated").length : 0;
  if (gates > 0 && (state === "idle" || state === "busy")) {
    return { state, work: "gates", label: `闸门 ${gates}`, hint: `任务板上有 ${gates} 个闸门等你决定` };
  }
  if (session.unseen) return { state, ...unseen[session.unseen] };
  return { state, work: null, label: stateLabels[state], hint: null };
}

/** The title of the worker `session`, which the window shows in `state`: its task's or else its subtitle (session-workspace::US-002/AC-11). */
export function titleOf(session: Session, state: Shown["state"], read: BoardRead | undefined): string | null {
  return heldTask(session, read)?.title ?? subtitleOf(session, state, read);
}

/** The subtitle of `session`, which the window shows in `state` (session-workspace::US-002/AC-18). */
export function subtitleOf(session: Session, state: Shown["state"], read: BoardRead | undefined): string | null {
  if (session.kind !== "worker") return session.title;
  const held = heldTask(session, read);
  if (held) return `#${held.number} ${held.title}`;
  if (state !== "busy" && state !== "waiting") return null;
  // A dispatch names the slot's work after its task, and the name stays when the task has left the slot.
  const { task } = session;
  const ofPastTask = task !== null && (slotOf(session, read)?.dispatched ?? []).some((number) => task.startsWith(`#${number} `));
  return task !== null && !ofPastTask ? task : session.title;
}
