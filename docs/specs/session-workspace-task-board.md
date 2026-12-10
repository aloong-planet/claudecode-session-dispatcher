# The task board in the session workspace

> Related: [session-workspace](session-workspace.md), the window the drawer is part of; [ADR-0014 — The desktop app learns of task board changes through a queue of its own, fed over a local socket by the plugin's servers](../adr/0014-the-app-learns-of-board-changes-through-a-queue-of-its-own.md).

## Problem Statement

The owner needs to know how far a dispatcher's run has come without reading its conversation.

## Solution

A drawer over the terminal area shows the task board of a dispatcher the app started and follows it as its tasks change status.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## User Stories

### session-workspace-task-board::US-005 See a dispatcher's task board

As the owner, I see the task board of a dispatcher the app started ([task-board](task-board.md)) beside the sidebar, so that I know how far its run has come without reading its conversation.

- session-workspace-task-board::US-005/AC-01: A dispatcher's row in the sidebar has a task-board button, with the icon Lucide `square-kanban`, before the state's label, at every window width and also while the dispatcher is offline; a worker's row has none, and the rail has no task-board entry. The button opens a drawer that covers the terminal area with that dispatcher's task board, without a transition; the rail and the sidebar stay. What the terminal area showed (the selected session, the creation card or settings) keeps its state under the drawer, takes no input while the drawer is open, and is shown again when the drawer closes. While the drawer is open, the button of the dispatcher whose board it shows is marked as pressed, and the sidebar's selection does not change. Another dispatcher's button changes the drawer to that dispatcher's board. The pressed button, the drawer's close button (Lucide `x`, at the top right of the board's header) and Escape close the drawer. The keyboard focus then goes to the task-board button of the dispatcher whose board it showed. While a project's create menu ([session-workspace-creation::US-006/AC-02](session-workspace-creation.md)) is open over the drawer, Escape closes the menu alone, and choosing one of its items closes the drawer and opens the creation card. Choosing a row closes the drawer and shows that row's session; the rail's workspace and settings buttons and the sidebar header's new-dispatcher button close the drawer and then act as without it.
- session-workspace-task-board::US-005/AC-02: The board's header shows `<project> / <dispatcher>` above the title 任务板, and on the title's row, at the right, the completion and then the dispatcher's state. The completion is a bar followed by 「a/b 已完成，当前进度 x%」, a being the board's completed tasks, b all its tasks and x the completed share as a whole percentage rounded down; the bar's green fill is as long as that share. It is not shown for an empty board or one that cannot be read. When the bar, shortened to 60 px, and its text do not fit on the title's row, the completion takes its own line under the title, and the title and the state keep their places.
- session-workspace-task-board::US-005/AC-03: The board has six columns, in this order, each titled with its count and a mark: 待开工 (a hollow grey ring), 进行中 (green), 待验收 (purple), 闸门 (amber), 失败 (red) and 已完成 (grey), holding the tasks that are `ready` or `pending`, `dispatched`, `awaiting_acceptance`, `gated`, `failed` and `completed` ([task-board](task-board.md), "Status changes"). 待开工 holds first the `ready` tasks under 「可开工 n」, then the `pending` ones under 「等待依赖 n」, n being the group's count; a group without tasks shows its heading with 0, and a 待开工 column without tasks shows 无 alone, as every other empty column does. Cards in a column or a group are in number order. Columns are at least 216 px wide and, when they do not fit, the row scrolls sideways; each column scrolls down on its own.
- session-workspace-task-board::US-005/AC-04: A card shows `#<number>`, the task's risk tier when it has one (核心档 in coral, 标准档 in sky blue, 轻档 in sage), and its whole title, as one run of text whose later lines start under the number. Then: for a `pending` task, 等待 and the numbers of its dependencies not yet `completed`, each naming that task and its status on hover; for a `dispatched` task, 工位, the slot and the state of the slot's session; for an `awaiting_acceptance` or `failed` task with a task report, 报告来自 and the slot of its latest task report ([task-board::US-001/AC-04](task-board.md)), and that report's summary, cut at four lines with 展开全文 to read it in place and 收起 to cut it again; for a `failed` task without a task report, only its number, optional tier and title, with no source or summary of a task report and no placeholder; for a `gated` task, the gate's question and its options numbered, as plain text.
- session-workspace-task-board::US-005/AC-05: A board without tasks shows 还没有任务 and 主会话建立的任务会按状态列在这里。 in place of the columns. A board that cannot be read (see [Board file](task-board.md#board-file) and [Task status and records](task-board.md#task-status-and-records)) shows 无法读取任务板（<text>）。, <text> being the error's own text, in place of the columns, with no control.
- session-workspace-task-board::US-005/AC-06: No control of the board changes a task.
- session-workspace-task-board::US-005/AC-07: The app reads a dispatcher’s board when it starts to show it. While showing it, the app reads it once for all messages queued for that board ("The board socket"). When a read finds a task in another status, the task's card travels above the others from its old place to its new one in 400 ms, while its old place closes and its new one opens; the counts change when it lands. Completion follows session-workspace-task-board::US-005/AC-08. Nothing scrolls: a card bound for a place out of view flies towards it and leaves the view at the board's edge.
- session-workspace-task-board::US-005/AC-08: When a card lands in 已完成, a small glowing green dot leaves the place where it landed, or the nearest point of the board's visible part when that place is out of view, and flies on a curve to the end of the bar's fill in 500 ms; the fill's end flashes, and the fill then grows to its new length in 450 ms with a light sweeping along it, the text changing as it starts to grow. Each such card sends its own dot. A card that leaves 已完成 shrinks the fill as it lands, with no dot. A read while a dot is on its way drops the dot and shows what that read found.
- session-workspace-task-board::US-005/AC-09: Under the system's reduced-motion setting, a read puts every card in its new place at once, with the counts and the completion, and shows no dot, flash or light.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| The app cannot listen on the board socket: another app answers there, or the socket cannot be created | The app runs without board messages and says nothing of it in the window; it reads a board when it starts to show it (session-workspace-task-board::US-005/AC-07) |

## Implementation Decisions

- **The task board's colours.** Tier labels: 核心档 text `#a2361a` on `#ffe5dc`, 标准档 text `#0f5a8a` on `#dcefff`, 轻档 text `#2f6a3d` on `#e2f0e4`. The completion bar's fill runs from `#4fb07c` at its start to the app's green at its end.
- **The board socket.** The app listens for board messages ([task-board](task-board.md), "Board messages") on the Unix domain socket `claude-session-pool-board.sock` in the user's own temporary folder (`$TMPDIR`), and gives its path to the dispatchers it starts. At start it first connects to a socket file it finds at that path: one that answers is another app's and stays as it is; one that does not is removed and replaced. Messages are queued by board as [ADR-0014](../adr/0014-the-app-learns-of-board-changes-through-a-queue-of-its-own.md) specifies.
