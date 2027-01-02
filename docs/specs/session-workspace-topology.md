# The topology of a project in the session workspace

> Related: [session-workspace](session-workspace.md), the window the topology is part of; [session-workspace-task-board](session-workspace-task-board.md), whose drawer it shares; [task-board](task-board.md), whose tasks it draws.

## Problem Statement

The owner needs to know who in a project is working on what, how far the work has come and what the rest of it waits for. A project can have several dispatchers, each with a board and workers of its own, and the owner has to put that together from the list of sessions and from one board after another.

## Solution

A drawer over the terminal area shows one project as a picture: each of its dispatchers with its tasks, joined by lines from a task to those that depend on it, and with its workers standing on the tasks they hold; and after them the project's standalone sessions. The picture follows the boards and the sessions, and a worker that is given a task is seen to fly onto it.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## User Stories

### session-workspace-topology::US-001 See who does what in a project and how far its work has come

As the owner, I see a project's sessions, the tasks its workers hold and how its tasks depend on each other in one picture, so that I know who is doing what and what comes next without going through the boards of its dispatchers.

- session-workspace-topology::US-001/AC-01: A project's strip in the sidebar has a topology button between its restore button and its create button, at every window width and whether the project is open or collapsed. It has the icon Lucide `waypoints` and the tooltip 拓扑, and opens the drawer of [session-workspace-task-board::US-005/AC-01](session-workspace-task-board.md) with that project's topology. What that criterion states of the area the drawer covers, of what lies under it, of the sidebar's selection, of the close button, of Escape, of a project's create menu, of choosing a row and of the sidebar's 设置 and new-dispatcher buttons holds for a topology too. While the drawer shows a topology, that project's button is marked as pressed and closes the drawer; after it, the close button or Escape has closed the drawer, the keyboard focus goes to that button.
- session-workspace-topology::US-001/AC-02: The drawer shows one thing at a time: another project's topology button changes it to that project's topology, a topology button changes it from a task board to the topology, and a dispatcher's task-board button changes it from a topology to that dispatcher's board.
- session-workspace-topology::US-001/AC-03: The topology shows what the last read of each of its dispatchers' boards and the last refresh of the sidebar found. Each time the drawer starts to show a project's topology, the app reads the boards of that project's dispatchers, besides the reads of [session-workspace-task-board::US-005/AC-07](session-workspace-task-board.md).
- session-workspace-topology::US-001/AC-04: The drawer's header shows the project's name above the title 拓扑 and, at the right end of the title's row or, where they do not fit there, under it: 「n 在线」, n being the project's online sessions; 「n 等你处理」, n being its items in 等你处理 ([session-workspace-waiting::US-007/AC-01](session-workspace-waiting.md)), unless n is 0 in amber or, when all of them are 做完了, in purple; and 「a/b 任务已完成」, a being the completed tasks and b all the tasks of those of its dispatchers' boards that can be read, not shown while b is 0.
- session-workspace-topology::US-001/AC-05: Under the header each dispatcher of the project has a lane, in the sidebar's order. At the lane's top stand the dispatcher's node and, for a board with tasks, a bar filled by the completed share and 「a/b 已完成」; under them its tasks (session-workspace-topology::US-001/AC-07); and last, headed 工位, the nodes of its workers, in the order in which [session-workspace](session-workspace.md), "A worker's tmux session", lists them, going on in further lines when they do not fit in one. A dispatcher without workers has no 工位. The project's standalone sessions share one lane after these, headed 普通会话, in the sidebar's order; a project without them has no such lane.
- session-workspace-topology::US-001/AC-06: A session's node shows its icon or, for a worker, its dot, then its name and its label, as a row of its own in the sidebar shows them ([session-workspace::US-002](session-workspace.md)), without the words that session-workspace::US-002/AC-12 puts before the names. A name that does not fit is cut with …. The node has the tooltip of the session's row. The nodes of the session whose row shows as selected have that row's ground and edge ([session-workspace::US-002/AC-15](session-workspace.md)), also under the pointer; any other node that can be chosen has a lighter ground under the pointer and no edge.
- session-workspace-topology::US-001/AC-07: Each task of a board stands in the dispatcher's lane once, in one of two parts. A task stands in the left part, headed 已完成, when it is `completed` and every task it depends on stands there as well; the left part is one list, in the order of the tasks' numbers. Every other task stands in the right part, headed 未完成, and a dashed line separates the parts. A board with nothing for the left part has the right part alone, without its heading, and one with nothing for the right part has the left part alone.
- session-workspace-topology::US-001/AC-08: The right part has columns. A task's depth is 1 when it depends on no task of the right part, and otherwise one more than the greatest depth of those it depends on there. A task that no task depends on stands in the column of its depth, any other in the column before the leftmost of the tasks that depend on it. Its place in the column is stated under "Order within a column".
- session-workspace-topology::US-001/AC-09: A line runs from the right edge of a task's node to the left edge of the node of each task of the right part that depends on it: green when the task it comes from is `completed`, dashed and amber otherwise. Where the line passes over a column it runs through a gap between that column's nodes. Two tasks of the left part are not joined.
- session-workspace-topology::US-001/AC-10: A task's node shows the mark of its status, whose tooltip is the status's name, then `#<number>` and the title, which is cut with … after two lines, or after one for a `completed` task, and which its tooltip gives in full. What stands under the title is stated under "A task's node".
- session-workspace-topology::US-001/AC-11: While a worker holds a task ([task-board::REQ-007](task-board.md)), on it or having reported it, it has a second node, on the node of that task. Its node in 工位 then has `#<number>` after the label, and in that node's tooltip 定位到 stands before the task.
- session-workspace-topology::US-001/AC-12: Under the title of a `completed` task stands 会话 with the first eight characters of the ID of the conversation that gave the task's latest task report, whatever its outcome ([task-board](task-board.md), "Board file"). The line's tooltip is 「会话 <ID> · 点击复制」 with the whole ID. The task has no such line when it has no task report or its latest one has no ID recorded.
- session-workspace-topology::US-001/AC-13: The lane of a dispatcher whose board has no task has 还没有任务 in place of the tasks. That of one whose board cannot be read has there what the task board's drawer shows then ([session-workspace-task-board::US-005/AC-05](session-workspace-task-board.md)), and its workers show as [session-workspace::US-002/AC-14](session-workspace.md) states.
- session-workspace-topology::US-001/AC-14: The drawer scrolls down with all its lanes. A lane is as tall as its tasks need, however many there are. Where they are wider than the lane, they scroll sideways on their own, the lane's top and 工位 staying.

### session-workspace-topology::US-002 Get from the topology to a session, a task or a conversation

As the owner, I get from the picture to a session's terminal, to the task a worker holds and to the conversation in which a task was done.

- session-workspace-topology::US-002/AC-01: Choosing the node of a dispatcher, of a standalone session or, on a task's node, of a worker does what choosing the session's row does, which closes the drawer and shows the session, and brings that row into view as [session-workspace::US-002/AC-16](session-workspace.md) states. The keyboard focus goes to the row.
- session-workspace-topology::US-002/AC-02: Choosing a worker in 工位 that holds a task leaves the drawer open, brings the task's node into view, scrolling the drawer and the lane's tasks no further than that takes, and puts a purple ring round the node, which has faded after 1.6 s. Under the system's reduced-motion setting the scrolling is not animated.
- session-workspace-topology::US-002/AC-03: A worker in 工位 that holds no task cannot be chosen, whatever its state, and neither can a task's node itself.
- session-workspace-topology::US-002/AC-04: Choosing the 会话 line of a `completed` task (session-workspace-topology::US-001/AC-12) copies the whole ID and leaves the drawer open. The line answers as a copy button of the creation card does ([session-workspace-creation::US-001/AC-02](session-workspace-creation.md)): 已复制 or 复制失败 stands in place of its text for as long as there.

### session-workspace-topology::US-003 See what changes among the workers

As the owner, I see a worker go to the task it is given and come back from it, so that I notice that something changed and what it was.

- session-workspace-topology::US-003/AC-01: A change that a read or a refresh finds (session-workspace-topology::US-001/AC-03) is drawn at once, with the tasks' nodes and the lines in their new places, and the workers' nodes move as the criteria below state. Nothing moves when the drawer opens or changes to another project's topology, nor for a change found before each of that project's boards has been read. No worker flies for a read of its board that fails, nor for the first one after that. A change scrolls nothing.
- session-workspace-topology::US-003/AC-02: A worker that holds a task it did not hold before flies onto that task's node in 400 ms, above everything else and on a curve that bows upwards; its node there appears as it lands, and the task's node then lifts with a green glow for a moment. It comes from its place in 工位, where its node stays, or, when it stood on the node of another task, from that node, which it leaves.
- session-workspace-topology::US-003/AC-03: A worker that no longer holds its task and holds no other flies in the same way from that task's node to its place in 工位, where its node swells for a moment as it lands.
- session-workspace-topology::US-003/AC-04: The nodes of a worker that the sidebar no longer lists fade out where they stood. A worker that the sidebar lists anew pops up in 工位.
- session-workspace-topology::US-003/AC-05: The nodes of a worker that was started again fade out where they stood, and pop up where they stand then. A worker was started again when it runs in another tmux session than at the refresh before, at which it ran too. A worker whose session was replaced within its tmux session ([session-workspace](session-workspace.md), "A worker's tmux session"), as at a dispatch, and one that goes offline or runs again after it was offline, do not move for that: their dot and label change where they stand.
- session-workspace-topology::US-003/AC-06: A worker's node that stands elsewhere for any other reason, as when 工位 closes the gap that another worker left, slides to its new place in 220 ms.
- session-workspace-topology::US-003/AC-07: A worker that moves to a place out of view leaves the view at the edge of what the drawer shows, and one that comes from such a place enters there.
- session-workspace-topology::US-003/AC-08: A worker that moves while a change is found moves on when the place it moves to stays the same. Otherwise it goes from where it is at that moment to its new place, as a move that starts there.
- session-workspace-topology::US-003/AC-09: Under the system's reduced-motion setting a change shows at once: no node flies, slides, lifts, swells, fades out or pops up.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| A task's title, or a session's or a project's name, holds line breaks, markup or a link | It is shown as plain text, a line break as a space; nothing in it can be opened or run |
| A board cannot be read | session-workspace-topology::US-001/AC-13 |
| A board's records and the sessions tell of the same change one after the other, as when a worker that holds a task is closed | Each is drawn as it is found (session-workspace-topology::US-003/AC-01): the worker flies back into 工位 and fades out there, or fades out in both places before the task's node shows that no worker holds the task |
| A `dispatched` task is in a slot that the sidebar does not list, as while the dispatcher's roster cannot be read | "A task's node" |
| The app cannot listen on the board socket | [session-workspace-task-board](session-workspace-task-board.md), "Failure modes and boundaries", for the drawer whatever it shows; session-workspace-topology::US-001/AC-03 reads the boards when the topology is opened |
| The topology throws an error | [session-workspace-part-failures::REQ-005](session-workspace-part-failures.md) |

## Implementation Decisions

- **A task's node.** Its mark, the status's name in the mark's tooltip, and what stands under the title. The colours are those of [session-workspace](session-workspace.md), "The sidebar's look".

  | Status | Mark | Name | Under the title |
  |---|---|---|---|
  | `pending` | grey ring, dotted | 等待依赖 | 等待 and the numbers of its dependencies not yet `completed`, each naming that task and its status on hover |
  | `ready` | grey ring | 可开工 | 可开工 |
  | `dispatched` | green | 进行中 | Nothing beside its worker; 进行中 and the slot when the sidebar does not list the slot |
  | `awaiting_acceptance` | purple | 待验收 | 待验收 |
  | `gated` | amber, as the node's edge | 闸门 | 闸门 |
  | `failed` | red, as the node's edge | 失败 | 失败 |
  | `completed` | the icon Lucide `circle-check`, green | 已完成 | The line of session-workspace-topology::US-001/AC-12 |

  The node of the worker that holds the task (session-workspace-topology::US-001/AC-11) follows this, and the text is left out beside a worker whose label is the same. An `awaiting_acceptance`, `gated` or `failed` task that no worker holds and that has a task report has 报告来自 and the slot of its latest one after the text.
- **Order within a column.** A line has a place in each column that it passes over, beside those of the column's tasks. A column's places start in the order of the tasks' numbers, a line's place right after that of the number of the task it comes from, and those of several lines from one task in the order of the numbers of the tasks they go to. Then, twice over, each column from the second to the last is sorted by the mean position of what its places are joined to in the column before, and after that each column from the last but one to the first by the mean position of what they are joined to in the column after. A position is a place's index in its column, from 0, divided by the greatest index there, and 0.5 in a column of one place. A place joined to nothing on that side counts with its own position, and equal ones keep their order. The left part's list counts as the first column, before those of the right part, and is not sorted.
- **Sizes.** A column of the right part is 170 px wide and the left part's list 160 px; between two columns there are 36 px, in which the lines curve. A lane's bar is 72 px long.

## Out of Scope

- **Changing a task in the topology**: as in the task board's drawer ([session-workspace-task-board::US-005/AC-06](session-workspace-task-board.md)), the dispatcher session changes its tasks.
- **A task's risk tier, the summary of its task report and the question of its gate**: the task board's drawer shows them.
- **The slots a task was dispatched to before**: the topology shows the present, and of a completed task the conversation that did it.
- **Git data and grouping by working folder**: the topology is drawn from what the app knows of the sessions and the boards.
