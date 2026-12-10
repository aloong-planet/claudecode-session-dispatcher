## Question

Which of three layouts should a project's topology take: A, the project's sessions as a tree; B, each dispatcher's tasks as a dependency graph; C, sessions and tasks side by side? The topology is to show, for one project, who is doing what (its dispatchers, their workers and its standalone sessions, each with its state and the task it holds) and how far the work has come (each dispatcher's tasks with their statuses and dependencies), from the data the app already has. Does a button on the project's band read as the way to it?

## Structure basis

The window is drawn as the app's session workspace window shows it, with the navigation rail, the sidebar and the area beside them drawn by the shared app shell: a project's band with its create button, a dispatcher's row with its task-board button, workers' rows and standalone sessions' rows.

The entry and the drawer follow the direction the owner chose. A project's band has a topology button before its create button. It opens a drawer that covers the area beside the sidebar, as the task board's drawer does; the sidebar and the rail stay. The button of the topology shown is pressed and closes the drawer, another project's button changes the drawer to that project, and the close button and Escape close it, the focus going back to the button. A session's node in the topology closes the drawer and shows that session; a task's node cannot be chosen.

The layout of the drawer's content is not settled: the page draws the three variants the owner asked to see side by side.

- A draws one box per dispatcher: its node, its board's completion and a count per status; under it, hanging on a trunk, each worker with its state and the task it holds, then the tasks no worker holds, each with its status or the tasks it waits on. Dependencies are named, not drawn. A standalone session is a box of its own.
- B draws one lane per dispatcher: its node, the completion and the workers that hold no task in the lane's header; under it the tasks as nodes in columns, each task in the column before the earliest task that depends on it, joined by lines from a task to those that depend on it. A line from a completed task is green, and one from a task not yet completed is dashed and amber. A worker stands on the node of the task it holds. A completed task is one line. The graph scrolls sideways when it does not fit. Standalone sessions share one lane at the end.
- C draws a table of two columns, a row per dispatcher: at the left its node and its workers, at the right its tasks, each listed under the deepest task it depends on and indented one step further. A worker and the task it holds light up together under the pointer or the focus. Where the drawer is 560 px wide or less the two columns stack.

A board's completion counts every task of the board; completed tasks that no open task depends on are counted and not drawn.

## Demo scaffolding

Not part of the design; do not implement:

- The group 结构方向 with A, B and C, the ← and → keys that change it, and the variant kept in the page's address.
- The group 任务板 with 已读出, 都还没有任务 and 一个读取失败.

## Pending candidates

- The topology button's icon: the page shows Lucide `waypoints` (recommended); the candidates are on `candidates-topology.html`.
- A completed task in the dependency graph: the page shows a green check in a circle and a green line from it (recommended); the candidates are on `candidates-topology.html`.

## Uncovered dimensions

The page does not cover a project with more than three dispatchers, a board whose tasks depend on one another across more than four columns, or a task that depends on tasks in columns that are not neighbours.
