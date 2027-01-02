# What waits for the owner in the session workspace

> Related: [session-workspace](session-workspace.md), the window whose sidebar shows it.

## Problem Statement

Sessions of several projects stop for an answer of the owner's while the owner looks at another one. Going through the list of sessions to find them takes time, and until they are found their work stands still.

## Solution

What waits for the owner's answer stands in one block above the sidebar's projects, whichever project it is in, and one step leads to the session in which to answer it.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## User Stories

### session-workspace-waiting::US-007 See what waits for me

As the owner, I see everything that waits for my answer in one place, with what it asks, and get to it in one step, whichever project it is in.

- session-workspace-waiting::US-007/AC-01: While something waits for the owner, the block 等你处理 stands above the projects, on an amber ground; while nothing does, there is none. It has an item for each waiting session ([session-workspace::US-002/AC-02](session-workspace.md)) and one for each unanswered gate on the board of a dispatcher that runs, in the order of the projects below, those of collapsed projects included. In a pool the dispatcher's prompt comes first, then its gates by their tasks' numbers, then its workers' prompts. The block's heading gives the number of items.
- session-workspace-waiting::US-007/AC-02: An item has its question on one line and, under it, where it waits and at the line's end what it is. A gate's question is its own, and it is 闸门 #<number>, the number of its task. A session is 终端, and its question is 要你批准一个操作 when it waits for a `permission prompt` or a `sandbox request` ([session-workspace](session-workspace.md), "Session state"), 有一个问题要你回答 when it waits for `input needed`, and 终端里有提示等你 otherwise. Where it waits is the project, the session's name and, for a worker that has one, the title of [session-workspace::US-002/AC-11](session-workspace.md), joined by ` · `. What does not fit on its line is cut with …. The item's tooltip gives in full the question, the project, dispatcher and worker, and the task or subtitle; for a gate, the gate's task.
- session-workspace-waiting::US-007/AC-03: Of more than three items the first three are shown, and under them 还有 n 件, n being the number of the others. Choosing that shows all of them, in at most two fifths of the window's height and scrolling beyond it, with 收起 in its place, which shows the first three again. Once there are three or fewer, the first three alone are shown the next time there are more.
- session-workspace-waiting::US-007/AC-04: Choosing an item does what choosing its session's row does and brings that row into view as [session-workspace::US-002/AC-16](session-workspace.md) states, also when the session was selected already; a gate's session is its dispatcher, in whose terminal the owner answers it. The keyboard focus stays on the item.
- session-workspace-waiting::US-007/AC-05: Choosing the block's heading, whose tooltip is 跳到下一件, does the same for the next item: the one after the last item of the session the terminal area shows, or the block's first when the terminal area shows no session that has an item or that item is the block's last. The keyboard focus stays on the heading.
- session-workspace-waiting::US-007/AC-06: When the block comes, goes or changes its height, the rows of a list of projects that is scrolled stay where they are in the window, as far as the list can scroll; a list at its top stays at its top.
- session-workspace-waiting::US-007/AC-07: The strip of a collapsed project gives, before its buttons, the number of the project's items in 等你处理 after an amber dot and the number of its busy sessions after a green one, each only when it is not 0, with the tooltip 「n 件等你处理，m 个工作中」.

## Out of Scope

- Answering a prompt or a gate in 等你处理 itself: the session's terminal takes every answer, and the app changes no task ([session-workspace-task-board::US-005/AC-06](session-workspace-task-board.md)).
