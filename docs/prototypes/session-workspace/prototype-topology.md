## Question

Which layout should a project's topology take: A, the project's sessions as a tree; B, each dispatcher's tasks as a dependency graph, or one of its two rearrangements B1 and B2; C, sessions and tasks side by side? The topology is to show, for one project, who is doing what (its dispatchers, their workers and its standalone sessions, each with its state and the task it holds) and how far the work has come (each dispatcher's tasks with their statuses and dependencies), from the data the app already has. Does a button on the project's band read as the way to it?

## Structure basis

The window is drawn as the app's session workspace window shows it, with the navigation rail, the sidebar and the area beside them drawn by the shared app shell: a project's band with its create button, a dispatcher's row with its task-board button, workers' rows and standalone sessions' rows.

The entry and the drawer follow the direction the owner chose. A project's band has a topology button, with the Lucide `waypoints` icon, before its create button. It opens a drawer that covers the area beside the sidebar, as the task board's drawer does; the sidebar and the rail stay. The button of the topology shown is pressed and closes the drawer, another project's button changes the drawer to that project, and the close button and Escape close it, the focus going back to the button. A session's node in the topology closes the drawer and shows that session; a task's node cannot be chosen.

The layout of the drawer's content is not settled: the page draws the variants the owner asked to see side by side.

- A draws one box per dispatcher: its node, its board's completion and a count per status; under it, hanging on a trunk, each worker with its state and the task it holds, then every task no worker holds, completed ones included, each with its status or the tasks it waits on. Dependencies are named, not drawn. A standalone session is a box of its own.
- B draws one lane per dispatcher: its node, the completion and the workers that hold no task in the lane's header; under it the tasks as nodes in columns, each task in the column before the earliest task that depends on it, joined by lines from a task to those that depend on it. Within a column the tasks are ordered so that fewer lines cross; a line that passes over a column runs through a gap of its own between that column's nodes. A line from a completed task is green, and one from a task not yet completed is dashed and amber. A worker stands on the node of the task it holds. A completed task is one line. The graph scrolls sideways when it does not fit. Standalone sessions share one lane at the end.
- B1 and B2 are B with the board split in two parts, under the names 已完成 and 未完成 with a dashed line between them. The left part holds the settled tasks: a task is settled when it is completed and every task it depends on is settled. The right part holds the rest, a completed task whose dependency was opened again included, in columns by depth of dependency among themselves; its first column holds the tasks that can be worked on or are being worked on. Every line runs from left to right.
  - B1 draws the settled tasks as one list in the order of their numbers, one line each, and no line between two of them; only the lines into the right part are drawn. Its columns are narrower than B's, so that atlas's board of 21 tasks fits the drawer of a window 1200 px wide.
  - B2 draws the settled tasks in columns of their own, as B does, with every line. The graph opens scrolled to the dashed line, so the right part is in view and most of the left part is scrolled out of it.
- C draws a table of two columns, a row per dispatcher: at the left its node and its workers, at the right all its tasks, each listed under the deepest task it depends on and indented one step further. A worker and the task it holds light up together under the pointer or the focus. Where the drawer is 560 px wide or less the two columns stack.

Every variant draws every task of a board, completed ones included, and a board's completion counts them all. A completed task has a green check in a circle where another task has its status's dot.

## Demo scaffolding

Not part of the design; do not implement:

- The group 结构方向 with A, B, B1, B2 and C, the ← and → keys that change it, and the variant kept in the page's address.
- The group 任务板 with 已读出, 都还没有任务 and 一个读取失败.

## Uncovered dimensions

The page does not cover a project with more than three dispatchers, or a board of more than 21 tasks.
