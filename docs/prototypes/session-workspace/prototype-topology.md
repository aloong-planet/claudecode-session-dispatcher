## Question

What does a project's topology look like? It shows, for one project, who is doing what (its dispatchers, their workers and its standalone sessions, each with its state and the task it holds) and how far the work has come (each dispatcher's tasks with their statuses and dependencies), and how the workers change during a run. Does a button on the project's strip read as the way to it? Do the workers in the row under a dispatcher's tasks, and on the tasks they hold, say which of them works, has stopped, waits for its report to be accepted or is free?

## Structure basis

The window is the app's session workspace window, its sidebar and the area beside it drawn by the shared app shell; the session workspace prototype's notes describe the sidebar.

The entry and the drawer follow the direction the owner chose. A project's strip in the sidebar has a topology button, with the Lucide `waypoints` icon, after its restore button and before its create button. It opens a drawer that covers the area beside the sidebar, as the task board's drawer does; the sidebar stays. The button of the topology shown is pressed and closes the drawer, another project's button changes the drawer to that project, and the close button and Escape close it, the focus going back to the button. A session's node in the topology closes the drawer and shows that session, as choosing a row or an item of 等你处理 in the sidebar does; a task's node cannot be chosen, only what stands on it.

The drawer's header counts the project's online sessions, what waits for the owner in it (等你处理, as the sidebar's block counts it) and its completed tasks. The drawer draws one lane per dispatcher: in its header the dispatcher's node and its board's completion; under the graph, in a row of its own under 工位, every worker of the dispatcher with its dot and its label, as the sidebar shows them (the task board prototype's notes list them), wrapping when they are many. A worker holds the task dispatched to it, and goes on holding it after its report until the task is accepted, settled by hand or given to another worker, or until the worker is given another task. A worker that holds a task names the task's number there; choosing it brings that task's node into view (only as far as needed) and rings it in the selection colour for a moment, and the drawer stays open. A worker that holds no task cannot be chosen there. Choosing a worker on a task's node shows its session, as choosing a session's node does elsewhere in the topology. The board's tasks are split in two parts, under the names 已完成 and 未完成 with a dashed line between them; a board without settled tasks has only the second part, without its name.

- A task is settled when it is completed and every task it depends on is settled. The left part lists the settled tasks in the order of their numbers, with no lines between them: each its title on one line and under it 会话 and the first eight characters of the ID of the session that gave its last report, the whole ID on hover. Choosing that line copies the whole ID; the line says 已复制 for 1.5 s, or 复制失败 when the clipboard refuses it, as the copy buttons of the creation card do, and the drawer stays open. A completed task for which no session is recorded has no such line.
- The right part holds the rest, a completed task whose dependency was opened again included, in columns: each task in the column before the earliest task that depends on it, one nothing depends on at its depth of dependency among the rest. Its first column holds the tasks that can be worked on or are being worked on.
- Lines join a task to the tasks that depend on it, from left to right, so only the lines into the right part and within it are drawn. Within a column the tasks are ordered so that fewer lines cross; a line that passes over a column runs through a gap of its own between that column's nodes. A line from a completed task is green, and one from a task not yet completed is dashed and amber.
- A worker stands on the node of the task it holds, also while the task it reported is 待验收, 失败 or 闸门. Its label names that status; while it shows something else, as when a turn runs in it, the status stands beside it. A reported task that waits on no worker any more, as when its worker was given another task, started again or closed, shows its status and 报告来自 with the slot. The columns are narrow enough that atlas's board of 21 tasks fits the drawer of a window 1200 px wide; the graph scrolls sideways when it does not fit.
- Standalone sessions share one lane at the end.

Every task of a board is drawn, completed ones included, and a board's completion counts them all. A completed task has a green check in a circle where another task has its status's dot.

How a change of the workers shows. The new state is laid out once and its lines drawn once; then each worker's node moves from where it stood to where it stands, by transform and opacity alone, so nothing is laid out while it moves. With reduced motion the new state shows at once.

- A dispatch gives the worker a new session before the task is dispatched to it, unless its conversation is empty or the task comes back to it. Meanwhile the worker shows as starting where it stands, and it goes on so, also as it flies, until its first turn starts.
- A worker given a task flies onto that task's node in 400 ms, along a curve that bows as the task board's card flights do, and the node it lands on lifts with a green glow; in the row it stays, now with the task's number. It flies from its place in the row or, when it stood on the node of a task it had reported, straight from that node, also when that task was accepted at the same moment. A worker that reports its task stays on the node, with its new label. Once the task has left it, accepted or given to another worker, it flies from the task's node back into its place in the row the same way, which swells for a moment.
- A worker's node that stands elsewhere now slides there in 220 ms, so the row closes the gap a closed worker leaves.
- A worker whose session ends fades out where it stood, in the row and on a task's node. A worker whose session is started again fades out where it stood, and its new session pops up in its place in the row; a dispatch the old session held ends, and its task can start again.

## Demo scaffolding

Not part of the design; do not implement:

- The group 任务板 with 已读出, 都还没有任务 and 一个读取失败.
- The group worker-01 的会话, which puts that session of atlas's dispatcher in each of its states while it holds #13.
- The actions 派工、报告与验收 (#13 reported done; #15 accepted; #18, which worker-03 could not finish, given to worker-05, which is free, or to worker-02, whose #15 awaits its acceptance) and worker 的进出 (worker-06 closed, worker-01 started again, 复原), on atlas's dispatcher. In the app these changes are found by reads of the board and of the sessions. The steps of a dispatch follow each other after 1.2 s.
- atlas's dispatcher has seven workers, two without a task, to show a row that wraps.
- Choosing a completed task's 会话 line shows 已复制 and writes nothing to the clipboard.

## Uncovered dimensions

The page does not cover a project with more than three dispatchers, or a board of more than 21 tasks.
