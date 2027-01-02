# Removing a session from the workspace

> Related: [session-workspace](session-workspace.md), whose sidebar the session leaves; [ADR-0009 — The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore](../adr/0009-the-app-saves-its-workspace-and-restores-groups-through-the-plugin.md).

## Problem Statement

The workspace keeps every dispatcher and standalone session it has listed once. Those the owner is done with stand in the sidebar among the ones they work with, and keep their names, and their project's, from new ones.

## Solution

The owner takes an offline dispatcher or standalone session out of the workspace from its offline view, in two steps. Its conversation stays. A dispatcher's workers go with it, and its roster and task board are put aside, so that a new dispatcher of the same name starts without them.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## User Stories

### session-workspace-removal::US-001 Take a session out of the workspace

As the owner, I take a dispatcher or standalone session I no longer need out of the sidebar, so that it lists what I work with.

- session-workspace-removal::US-001/AC-01: What stands in place of the terminal of an offline dispatcher or standalone session ([session-workspace::US-002/AC-04](session-workspace.md)), a hibernated one's too, has the button 移除 below the reason, to the right of the other button where there is one ([session-workspace::US-003/AC-10](session-workspace.md), [session-workspace-idle-stop::US-005/AC-01](session-workspace-idle-stop.md)). An offline worker has none: it goes with its dispatcher.
- session-workspace-removal::US-001/AC-02: Choosing 移除 removes nothing. The button then reads 确认移除, in the UI kit's colours of a dangerous action, and below it stands, for a standalone session, 从列表里移除，对话保留，用 /resume 可以找回。 and, for a dispatcher, 连同它的 worker 从列表里移除，对话都保留，用 /resume 可以找回；worker 名单和任务板另存，不删除。 Choosing 确认移除 removes the session. The buttons stay in their places when 移除 or what stands below it changes, and what stands there can be read to its end, by scrolling where the view is too small for it.
- session-workspace-removal::US-001/AC-03: 确认移除 reads 移除 again, and the text below it goes, on Escape, on Tab, on a press elsewhere in the window and once another session is shown. Of clicks in quick succession only the first counts, on 移除 and on 确认移除 and also when another session is shown between them, and a key held down counts as one press.
- session-workspace-removal::US-001/AC-04: While the session cannot be removed, 移除 is there but cannot be chosen, and the first of these reasons that applies stands below it: 还有 worker 在运行，都停了才能移除。 while a worker of the dispatcher runs; 正在恢复，结束后才能移除。 while a restore that covers the session runs ([session-workspace::US-003/AC-11](session-workspace.md)), 启动 included.
- session-workspace-removal::US-001/AC-05: A removed session, and with a dispatcher its workers, is listed no more, and neither is a project whose last session it was, unless it has an open command line ([session-workspace-command-line::US-002/AC-04](session-workspace-command-line.md)). The name of the session, and that of a project listed no more, is free for a new one ([session-workspace-creation::US-001/AC-03](session-workspace-creation.md), [session-workspace::REQ-001/AC-03](session-workspace.md)).
  > Pending: a project without a session is listed while one of its command lines is open.
- session-workspace-removal::US-001/AC-06: Removing a session ends no session and changes no conversation. A dispatcher started under the name of a removed one in the same folder has an empty roster and an empty task board ("A removed dispatcher's files").
- session-workspace-removal::US-001/AC-07: Once the session is removed, the window selects the next dispatcher or standalone session whose row the sidebar shows or, after the last one, the one before it, and the keyboard focus is on that row. Where the sidebar shows no other such row, the selection is the one **Cancel** gives where none was chosen ([session-workspace-creation::US-001/AC-05](session-workspace-creation.md)); without any other session the workspace is empty.
- session-workspace-removal::US-001/AC-08: A session that could not be removed is listed as before, a dispatcher with its roster and its task board, unless what was moved cannot be moved back ("Failure modes and boundaries"). The button reads 移除, and below it stands 移除失败：<text>, <text> saying why, until 移除 is chosen again, a reason of session-workspace-removal::US-001/AC-04 applies or another session is shown.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| The session or a worker of it runs again, or a restore that covers it starts, after the window last showed otherwise and before 确认移除 is chosen | Nothing is removed: session-workspace-removal::US-001/AC-08 |
| The workspace file cannot be written, or one of the dispatcher's files cannot be moved | session-workspace-removal::US-001/AC-08 |
| What was moved before such a failure cannot be moved back | The dispatcher is listed without those files, and <text> also names the folder they are in; removing the dispatcher again moves the rest |
| The app ends while it removes a dispatcher | The dispatcher is listed still, without those of its files that had been moved; removing it again moves the rest |
| A restore that covers the session waits | The session can be removed; the restore sets out from the sessions listed when it starts ([session-workspace::US-003/AC-11](session-workspace.md)) |
| The session's folder is gone | The session can be removed, and a dispatcher's files are put aside all the same, except as the next row states |
| The path of the dispatcher's folder leads elsewhere than when the dispatcher was started, as after a symbolic link on it was changed or went with the folder, or once a part of it that was given in other letter case than on disk is gone | Except as the next row states, its files are put aside all the same when its roster or its look record can be read ("A removed dispatcher's files"), and while a worker of it runs it is not removed (session-workspace-removal::US-001/AC-08), also when the sidebar does not list that worker. When neither can be read, or where the next row holds, its files named after the folder the path led to when it was started stay where they are: a dispatcher started later under its session name in that folder finds them, and session-workspace-removal::US-001/AC-06 does not hold for it |
| Another dispatcher of the workspace has the same session name, as `c` of the project `a.b` has that of `b.c` of the project `a` | Only the files and the workers of the folder that the dispatcher's own path leads to now count as its own |
| A live session elsewhere answers to the session's name or holds its conversation, or a tool that restoring it needs is missing | The session can be removed |
| The roster or the task board of the dispatcher cannot be read | It is put aside as it is, except where the row on a path that leads elsewhere has it stay |
| A session is started under the name of a removed one in the same folder and ends, also by hibernation, before anything was said in it | It has no conversation: the removed one's is not taken for its own, also when another session goes on with it ([session-workspace](session-workspace.md), "A dispatcher's conversation") |

## Implementation Decisions

- **A removed dispatcher's files.** With the dispatcher, the app moves what bears one of its keys, every entry whose name begins with the key and `.` in `~/.claude-session-pool/groups` and in the folders beside it whose names begin with `group-`, into `~/.claude-session-pool/removed/<key>-<time>/`, each into a folder of the name of the one it was in. Its keys are `<key>`, formed from the folder that its path leads to now ([session-workspace](session-workspace.md), "A dispatcher's roster"), and, except as "Failure modes and boundaries" states for a session name that another dispatcher has too, the key of every roster and look record whose `dispatcher` is that session name. `<time>` is the moment as in "The workspace file" ([session-workspace](session-workspace.md)). Nothing reads what is there, and nothing deletes it. The hibernation marks ([session-workspace-idle-stop](session-workspace-idle-stop.md), "Hibernation mark") of a removed session and of the workers its rosters name, its conversation record ([session-workspace-idle-stop](session-workspace-idle-stop.md), "Conversation record"), and its seen record and turn record ([session-workspace-waiting](session-workspace-waiting.md), "Implementation Decisions") are deleted, a dispatcher's for each of the folders that its keys are formed from; one that cannot be deleted does not keep the session from being removed.

## Out of Scope

- Removing a session that runs: the owner ends it in its terminal first, so that no choice made in the list ends work.
- Removing a whole project in one step: it goes with its last session.
- Bringing a removed session back from the app: `/resume` in a session of the same folder opens its conversation, and the files of a dispatcher can be moved back by hand.
- Deleting conversations: Claude Code keeps them, and deletes them by its own rules.
