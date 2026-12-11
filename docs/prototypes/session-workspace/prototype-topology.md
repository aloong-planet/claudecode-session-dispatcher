## Question

What does a project's topology look like? It shows, for one project, who is doing what (its dispatchers, their workers and its standalone sessions, each with its state and the task it holds) and how far the work has come (each dispatcher's tasks with their statuses and dependencies), from the data the app already has. Does a button on the project's band read as the way to it? Open: whether and how the topology shows that a dispatcher's workers change during a run, as when a worker is closed after its task and a new one is opened.

## Structure basis

The window is drawn as the app's session workspace window shows it, with the navigation rail, the sidebar and the area beside them drawn by the shared app shell: a project's band with its create button, a dispatcher's row with its task-board button, workers' rows and standalone sessions' rows.

The entry and the drawer follow the direction the owner chose. A project's band has a topology button, with the Lucide `waypoints` icon, before its create button. It opens a drawer that covers the area beside the sidebar, as the task board's drawer does; the sidebar and the rail stay. The button of the topology shown is pressed and closes the drawer, another project's button changes the drawer to that project, and the close button and Escape close it, the focus going back to the button. A session's node in the topology closes the drawer and shows that session; a task's node cannot be chosen.

The drawer draws one lane per dispatcher: its node, its board's completion and the workers that hold no task in the lane's header. Under it the board's tasks are split in two parts, under the names 已完成 and 未完成 with a dashed line between them; a board without settled tasks has only the second part, without its name.

- A task is settled when it is completed and every task it depends on is settled. The left part lists the settled tasks in the order of their numbers, one line each, with no lines between them.
- The right part holds the rest, a completed task whose dependency was opened again included, in columns: each task in the column before the earliest task that depends on it, one nothing depends on at its depth of dependency among the rest. Its first column holds the tasks that can be worked on or are being worked on.
- Lines join a task to the tasks that depend on it, from left to right, so only the lines into the right part and within it are drawn. Within a column the tasks are ordered so that fewer lines cross; a line that passes over a column runs through a gap of its own between that column's nodes. A line from a completed task is green, and one from a task not yet completed is dashed and amber.
- A worker stands on the node of the task it holds. The columns are narrow enough that atlas's board of 21 tasks fits the drawer of a window 1200 px wide; the graph scrolls sideways when it does not fit.
- Standalone sessions share one lane at the end.

Every task of a board is drawn, completed ones included, and a board's completion counts them all. A completed task has a green check in a circle where another task has its status's dot.

## Demo scaffolding

Not part of the design; do not implement:

- The group 任务板 with 已读出, 都还没有任务 and 一个读取失败.

## Uncovered dimensions

The page does not cover a project with more than three dispatchers, or a board of more than 21 tasks.
