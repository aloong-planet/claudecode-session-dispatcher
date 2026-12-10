## Question

Which icon should the topology button of a project's band carry, beside the create button on the band and above the dispatcher's row, whose icon is Lucide `network`? How should the dependency graph show a completed task, so that it reads as completed without a legend and apart from a task in progress, whose mark is a green dot?

## Structure basis

Each cell is the sidebar as the shared app shell draws it, at its width in a 1200 px window, with two projects: the first with the button at rest, the second with it pressed and a name long enough to be cut. The app has one light theme, so the cells are not drawn in a dark one.

Each cell of the second group is a piece of a lane of layout B as the topology page draws it: two completed tasks, the task in progress that depends on them, and a task that waits on that one in the same column, whose line is left out.

## Pending candidates

- The topology button's icon: Lucide `waypoints` (recommended), `workflow`, `git-fork`, `route`.
- A completed task in the dependency graph of layout B, in place of the grey dot and the grey line: a green check in a circle (recommended), a green wash over the whole node, a check with the title struck through, a check in a circle with the label 已完成.
