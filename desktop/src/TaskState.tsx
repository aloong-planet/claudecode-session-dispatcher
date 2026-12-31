// What the window says of a board's tasks alike on the task board and in the topology.

import { Alert } from "@aloong-planet/ui";
import type { BoardTask } from "./backend.ts";
import { oneLine } from "./sidebar.ts";

export const statusLabels = {
  ready: "可开工", pending: "等待依赖", dispatched: "进行中", awaiting_acceptance: "待验收",
  gated: "闸门", failed: "失败", completed: "已完成",
} satisfies Record<BoardTask["status"], string>;

/**
 * The dependencies that `task` waits for, those not yet completed, each naming its task and that one's status on hover
 * (session-workspace-task-board::US-005/AC-04). `byNumber` has the tasks of its board.
 */
export function WaitsFor({ task, byNumber }: { task: BoardTask; byNumber: ReadonlyMap<number, BoardTask> }) {
  return task.dependencies.map((number) => {
    const dependency = byNumber.get(number);
    if (dependency?.status === "completed") return null;
    return (
      <span key={number} className="swboard-dep" title={dependency && oneLine(`#${number} ${dependency.title} · ${statusLabels[dependency.status]}`)}>
        #{number}
      </span>
    );
  });
}

/** What stands in place of a board that cannot be read, for the reason `error` (session-workspace-task-board::US-005/AC-05). */
export function BoardError({ error }: { error: string }) {
  return <Alert aria-label="无法读取任务板" messages={[{ id: "read-error", text: `无法读取任务板（${error}）。` }]} />;
}
