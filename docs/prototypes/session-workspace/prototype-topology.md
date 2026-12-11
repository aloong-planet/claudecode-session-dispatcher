## Question

What does a project's topology look like? It shows, for one project, who is doing what (its dispatchers, their workers and its standalone sessions, each with its state and the task it holds) and how far the work has come (each dispatcher's tasks with their statuses and dependencies), and how the workers change during a run. Does a button on the project's band read as the way to it?

## Structure basis

The window is drawn as the app's session workspace window shows it, with the navigation rail, the sidebar and the area beside them drawn by the shared app shell: a project's band with its create button, a dispatcher's row with its task-board button, workers' rows and standalone sessions' rows.

The entry and the drawer follow the direction the owner chose. A project's band has a topology button, with the Lucide `waypoints` icon, before its create button. It opens a drawer that covers the area beside the sidebar, as the task board's drawer does; the sidebar and the rail stay. The button of the topology shown is pressed and closes the drawer, another project's button changes the drawer to that project, and the close button and Escape close it, the focus going back to the button. A session's node in the topology closes the drawer and shows that session; a task's node cannot be chosen.

The drawer draws one lane per dispatcher: in its header the dispatcher's node and its board's completion; under the graph, in a row of its own under 工位, every worker of the dispatcher with its state, wrapping when they are many. A worker that holds a task names the task's number there; choosing it brings that task's node into view (only as far as needed) and rings it in the selection colour for a moment, and the drawer stays open. A worker that holds no task cannot be chosen there. Choosing a worker on a task's node shows its session, as choosing a session's node does elsewhere in the topology. The board's tasks are split in two parts, under the names 已完成 and 未完成 with a dashed line between them; a board without settled tasks has only the second part, without its name.

- A task is settled when it is completed and every task it depends on is settled. The left part lists the settled tasks in the order of their numbers, with no lines between them: each its title on one line and under it 会话 and the first eight characters of the ID of the session that gave its accepted report, the whole ID on hover. A completed task for which no session is recorded has no such line.
- The right part holds the rest, a completed task whose dependency was opened again included, in columns: each task in the column before the earliest task that depends on it, one nothing depends on at its depth of dependency among the rest. Its first column holds the tasks that can be worked on or are being worked on.
- Lines join a task to the tasks that depend on it, from left to right, so only the lines into the right part and within it are drawn. Within a column the tasks are ordered so that fewer lines cross; a line that passes over a column runs through a gap of its own between that column's nodes. A line from a completed task is green, and one from a task not yet completed is dashed and amber.
- A worker stands on the node of the task it holds. The columns are narrow enough that atlas's board of 21 tasks fits the drawer of a window 1200 px wide; the graph scrolls sideways when it does not fit.
- Standalone sessions share one lane at the end.

Every task of a board is drawn, completed ones included, and a board's completion counts them all. A completed task has a green check in a circle where another task has its status's dot.

How a change of the workers shows. The new state is laid out once and its lines drawn once; then each worker's node moves from where it stood to where it stands, by transform and opacity alone, so nothing is laid out while it moves. With reduced motion the new state shows at once.

- A worker given a task flies from its place in the row onto that task's node in 400 ms, along a curve that bows as the task board's card flights do, and the node it lands on lifts with a green glow; in the row it stays, now with the task's number. A worker whose task ends flies from the task's node back into its place in the row the same way, which swells for a moment.
- A worker's node that stands elsewhere now slides there in 220 ms, so the row closes the gap a closed worker leaves.
- A worker whose session ends fades out where it stood, in the row and on a task's node. A worker whose session is started again fades out where it stood, and its new session pops up in its place in the row; a dispatch the old session held ends, and its task can start again.

## Demo scaffolding

Not part of the design; do not implement:

- The group 任务板 with 已读出, 都还没有任务 and 一个读取失败.
- The actions 派工与报告 (worker-02 to #18, worker-03 to #16, #13 reported done) and worker 的会话 (worker-04 closed, worker-01 started again, 复原), on atlas's dispatcher. In the app these changes are found by reads of the board and of the sessions.
- atlas's dispatcher has seven workers, five without a task, to show a row that wraps.

## Uncovered dimensions

The page does not cover a project with more than three dispatchers, or a board of more than 21 tasks.
