/**
 * Which task a slot holds (task-board::REQ-007; docs/specs/task-board.md, "Task status and records"), case by case on
 * boards that the plugin's own code writes. The server's answer is checked in `task-board.test.ts` and the desktop app's,
 * for the same steps, in `desktop/src-tauri/tests/task_board.rs`, so that both read one board alike.
 */
import type { TaskBoard } from "../../src/board.ts";

/** One thing done on a board: what, and on which task or slot. */
export type Step =
  | ["create", title: string]
  | ["dispatch", task: number, slot: string]
  | ["report", slot: string, outcome: "succeeded" | "failed"]
  | ["status", task: number, status: "completed" | "failed" | "ready"]
  | ["gate" | "answer", task: number]
  | ["clear" | "recycle" | "close" | "release", slot: string];

/** Takes `steps` on `board` in turn; `report` ends the dispatch last given to the slot. */
export async function takeSteps(board: TaskBoard, steps: Step[]): Promise<void> {
  const dispatches: Record<string, string> = {};
  for (const step of steps) {
    // Two steps are never of one millisecond, the finest time the board records.
    await new Promise((resolve) => setTimeout(resolve, 2));
    switch (step[0]) {
      case "create": board.create({ title: step[1] }); break;
      case "dispatch": dispatches[step[2]] = board.dispatch(step[1], step[2]).id; break;
      case "report": board.report({ dispatch: dispatches[step[1]]!, outcome: step[2], summary: "done" }, step[1], null); break;
      case "status": board.setStatus({ task: step[1], status: step[2] }); break;
      case "gate": board.putGate({ task: step[1], question: "Which way?" }); break;
      case "answer": board.answerGate({ task: step[1], answer: "left" }); break;
      default: await board.changeSlot(step[1], step[0], () => undefined, (error) => { throw error; });
    }
  }
}

const done: Step = ["report", "a", "succeeded"];
const failed: Step = ["report", "a", "failed"];
const second: Step[] = [["create", "Two"], ["dispatch", 2, "a"]];

/** What each slot that was given a task holds: the task, and whether the slot has reported it; null for none. */
export type Holds = Record<string, [task: number, reported: boolean] | null>;

/** The steps after task 1 was created and dispatched to slot a, what each slot holds then, and the status of task 1. */
type HeldTaskCase = { name: string; steps: Step[]; holds: Holds; status: string };

export const HELD_TASKS: HeldTaskCase[] = [
  { name: "dispatched", steps: [], holds: { a: [1, false] }, status: "dispatched" },
  { name: "reported done", steps: [done], holds: { a: [1, true] }, status: "awaiting_acceptance" },
  { name: "reported failed", steps: [failed], holds: { a: [1, true] }, status: "failed" },
  { name: "accepted", steps: [done, ["status", 1, "completed"]], holds: { a: null }, status: "completed" },
  { name: "reported done, set to failed by hand", steps: [done, ["status", 1, "failed"]], holds: { a: null }, status: "failed" },
  { name: "reported failed, set to failed by hand", steps: [failed, ["status", 1, "failed"]], holds: { a: null }, status: "failed" },
  { name: "reported failed, set to ready by hand", steps: [failed, ["status", 1, "ready"]], holds: { a: null }, status: "ready" },
  { name: "settled by hand before a report", steps: [["status", 1, "ready"]], holds: { a: null }, status: "ready" },
  { name: "gated after its report", steps: [done, ["gate", 1]], holds: { a: [1, true] }, status: "gated" },
  { name: "its gate answered", steps: [failed, ["gate", 1], ["answer", 1]], holds: { a: [1, true] }, status: "ready" },
  { name: "set to ready by hand after its report, then gated", steps: [done, ["status", 1, "ready"], ["gate", 1]], holds: { a: null }, status: "gated" },
  { name: "set to ready by hand after its report, its later gate answered", steps: [done, ["status", 1, "ready"], ["gate", 1], ["answer", 1]], holds: { a: null }, status: "ready" },
  {
    name: "a gate answered before the report, set to ready by hand after it",
    steps: [["status", 1, "ready"], ["gate", 1], ["answer", 1], ["dispatch", 1, "a"], done, ["status", 1, "ready"]],
    holds: { a: null },
    status: "ready",
  },
  { name: "dispatched to another slot after its report", steps: [failed, ["dispatch", 1, "b"]], holds: { a: null, b: [1, false] }, status: "dispatched" },
  { name: "failed again in another slot", steps: [failed, ["dispatch", 1, "b"], ["report", "b", "failed"]], holds: { a: null, b: [1, true] }, status: "failed" },
  { name: "dispatched to the slot again after its report", steps: [failed, ["dispatch", 1, "a"]], holds: { a: [1, false] }, status: "dispatched" },
  { name: "the slot given another task after the report", steps: [done, ...second], holds: { a: [2, false] }, status: "awaiting_acceptance" },
  { name: "the slot given another task after the report, and that one accepted", steps: [done, ...second, done, ["status", 2, "completed"]], holds: { a: null }, status: "awaiting_acceptance" },
  ...(["clear", "recycle", "close", "release"] as const).flatMap((action): HeldTaskCase[] => [
    { name: `${action} on the slot during the work`, steps: [[action, "a"]], holds: { a: null }, status: "ready" },
    { name: `${action} on the slot after the report`, steps: [done, [action, "a"]], holds: { a: null }, status: "awaiting_acceptance" },
    { name: `${action} on the slot after the report and the answer to a gate`, steps: [done, ["gate", 1], ["answer", 1], [action, "a"]], holds: { a: null }, status: "ready" },
  ]),
];
