# Session hibernation

> Related: [ADR-0015 — A keeper in the app's tmux server hibernates the app's idle sessions](../adr/0015-a-keeper-in-the-apps-tmux-server-hibernates-idle-sessions.md); [ADR-0005 — App-managed sessions run in a tmux server of the desktop app's own](../adr/0005-app-managed-sessions-in-the-apps-own-tmux-server.md); [ADR-0009 — The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore](../adr/0009-the-app-saves-its-workspace-and-restores-groups-through-the-plugin.md).

## Problem Statement

The app's dispatcher, worker and standalone sessions keep running while nobody uses them, also while the app is closed, and each holds a Claude Code process and its memory for as long as it runs.

## Solution

Once a session of the workspace has stayed idle for the time the owner sets, a dispatcher or standalone session counted from when the owner has seen that it stopped, the keeper ends it and the sidebar shows it hibernated. Its conversation is kept: a dispatch starts a hibernated worker again, and the owner starts a hibernated dispatcher or standalone session from its detail.

## User Stories

### session-workspace-idle-stop::US-001 Hibernate idle sessions

As the owner, I have the sessions I left idle ended on their own, so that they stop holding the Mac's resources and I can carry on with them later.

- session-workspace-idle-stop::US-001/AC-01: A dispatcher, worker or standalone session of the workspace is due when Claude Code lists it as `idle` ([session-workspace](session-workspace.md), "Session state") and its idle time (session-workspace-idle-stop::REQ-001) is at least the hibernation timeout (session-workspace-idle-stop::US-003). A session that Claude Code lists as busy or waiting, or does not list, is not due, and neither is an unseen one ([session-workspace-waiting::US-008/AC-01](session-workspace-waiting.md)). The sessions of the Terminal.app pool are never hibernated.
- session-workspace-idle-stop::US-001/AC-02: A dispatcher is due only while, besides session-workspace-idle-stop::US-001/AC-01, no worker session of its pool runs in the app's tmux server.
- session-workspace-idle-stop::US-001/AC-03: The keeper looks at the workspace's sessions every 60 seconds, whether the app is open or closed. At a look it hibernates each session that is due: it writes the session's hibernation mark, then ends the session's Claude Code process and its tmux session. A session that is no longer due under session-workspace-idle-stop::US-001/AC-01 when the keeper is about to end it is not ended, and its mark is removed. At a look the keeper ends the due workers before it judges their dispatchers, so that a dispatcher whose workers were all ended at that look is judged by session-workspace-idle-stop::US-001/AC-02 at the same look.
- session-workspace-idle-stop::US-001/AC-04: Hibernating a worker keeps its slot in the roster with its task name, and keeps its dispatch and its task's status as they were ([task-board::REQ-002/AC-02](task-board.md)). Hibernating any session keeps its conversation.
- session-workspace-idle-stop::US-001/AC-05: A session stays hibernated while it does not run, also across a restart of the app or of the host. Once a session runs in the app's tmux server under its session name and folder, it is no longer hibernated.
- session-workspace-idle-stop::US-001/AC-06: A session without a conversation is hibernated as any other. A session is without a conversation when its transcript does not exist or holds no prompt or response ("Prompts and responses"). Starting such a dispatcher or standalone session again (session-workspace-idle-stop::US-005) starts it under its name with a new conversation.

### session-workspace-idle-stop::US-002 See which sessions are hibernated

As the owner, I tell a hibernated session from one that ended otherwise.

- session-workspace-idle-stop::US-002/AC-01: A hibernated session is offline ([session-workspace::US-003/AC-08](session-workspace.md)) and is shown as an offline session is ([session-workspace::US-002/AC-02](session-workspace.md); for a worker that holds a task, [session-workspace::US-002/AC-09](session-workspace.md)), except that its label is 已休眠 in place of 已离线 and of the labels of [session-workspace::US-003/AC-07](session-workspace.md); it has those labels only while its own 启动 (session-workspace-idle-stop::US-005/AC-01) waits or runs, and afterwards as session-workspace::US-003/AC-07 gives them.
- session-workspace-idle-stop::US-002/AC-02: A hibernated session's reason, shown in its offline detail ([session-workspace::US-002/AC-04](session-workspace.md)) in place of those of [session-workspace::US-003/AC-09](session-workspace.md), except the 恢复失败：<reason>。 that its own 启动 leaves when it fails and, for a dispatcher or standalone session, the 找不到 <tool>，暂时无法恢复。 that [session-workspace::US-003/AC-09](session-workspace.md) gives while a tool restoring it is missing, is 空闲超过 <N> 小时，已自动休眠，对话已保留。 for a dispatcher or standalone session and 空闲超过 <N> 小时，已自动休眠。主会话给它派活时会自动接回。 for a worker, <N> being the hibernation timeout in hours under which the keeper hibernated it.

### session-workspace-idle-stop::US-003 Set the hibernation timeout

As the owner, I choose how long a session may stay idle before it is hibernated, or that none is.

- session-workspace-idle-stop::US-003/AC-01: The settings card ([worker-settings::US-004](worker-settings.md)) has, after the group of the worker settings, a group headed 会话休眠 with a drop-down list 空闲多久后休眠 of 1 小时, 2 小时, 4 小时, 8 小时 and 不自动停止, and below it the help 主会话、worker 和普通会话空闲超过这个时长后自动停止，对话保留，需要时再启动；主会话和普通会话做完后，从你看过算起；主会话还要等它的 worker 都停了才停。修改立即对正在运行的会话生效。 It shows the value of the hibernation settings file, as read when the card opens, or 1 小时 without the file.
  > Pending: an unseen session has the label 做完了. Until then the help does not have 主会话和普通会话做完后，从你看过算起；.
- session-workspace-idle-stop::US-003/AC-02: The hibernation timeout is the value of the hibernation settings file at the keeper's look, so that a change applies at the next look to running sessions too. Without the file, or while the file cannot be used (session-workspace-idle-stop::US-003/AC-03), it is 1 hour. With 不自动停止 no session is due.
- session-workspace-idle-stop::US-003/AC-03: A hibernation settings file that cannot be read, is not JSON, not a JSON object, has a `version` other than 1, or a `hibernateAfterHours` other than those of "Hibernation settings file" makes the group say 休眠设置文件 ~/.claude-session-pool/session-settings.json 无法使用：<reason>。会话按 1 小时休眠，直到在这里保存。保存时原文件会改名留在原处。 and show 1 小时. <reason> is the first of these that applies: 无法读取（<text>）, <text> being the error's own text; 不是有效的 JSON; 不是 JSON 对象; version 不是 1; hibernateAfterHours 缺失或不是允许的取值. A save renames the file to `session-settings.json.unreadable-<time>` beside it, `<time>` as for the workspace file ([session-workspace](session-workspace.md), "The workspace file").

### session-workspace-idle-stop::US-004 Give a hibernated worker its next task

As a dispatcher session the app started, I dispatch a task to a hibernated worker as to a running one, so that I need not wake it first.

- session-workspace-idle-stop::US-004/AC-01: `task_dispatch` to a hibernated slot starts the slot's session, as for any slot whose session does not run ([task-conversation::US-001/AC-02](task-conversation.md), [task-conversation::US-002/AC-02](task-conversation.md)).
- session-workspace-idle-stop::US-004/AC-03: The server's instructions to a dispatcher session the app started tell it to `restore` a hibernated worker before it sends that worker any message other than a dispatch's text.

### session-workspace-idle-stop::US-005 Start a hibernated dispatcher or standalone session

As the owner, I start a hibernated dispatcher or standalone session when I want to use it, without starting its workers.

- session-workspace-idle-stop::US-005/AC-01: The offline detail of a hibernated dispatcher or standalone session has, below its reason, a button 启动, except while Claude Code or, for a dispatcher, Node is missing and its 启动 neither waits nor runs. Choosing it is a restore that covers only that session ([session-workspace::US-003/AC-11](session-workspace.md)): it resumes the session's conversation as [session-workspace::US-003/AC-03](session-workspace.md) resumes an ended dispatcher's, brings back no worker, and shows its progress and its result as a restore does ([session-workspace::US-003/AC-07](session-workspace.md), [session-workspace::US-003/AC-09](session-workspace.md)), the button reading what the offline view's restore button reads while the restore waits or runs.
- session-workspace-idle-stop::US-005/AC-02: Selecting a hibernated session starts nothing. A hibernated worker's detail has no button.

## Functional Requirements

### session-workspace-idle-stop::REQ-001 Idle time

- session-workspace-idle-stop::REQ-001/AC-01: A session's idle time runs from the latest of its start ([session-workspace::US-002/AC-02](session-workspace.md)), the time of the last prompt or response in its conversation's transcript ("Prompts and responses"), the last keystroke the owner sent it through a client of the app's tmux server, for a dispatcher or standalone session the `seenAt` of its seen record ([session-workspace-waiting](session-workspace-waiting.md), "Seen record") and, for a worker that is on a task ([task-board::REQ-007/AC-01](task-board.md)), the dispatch that gave it the task.
- session-workspace-idle-stop::REQ-001/AC-02: A keystroke counts for the session that the client showed at the look at which the keeper first finds it.
- session-workspace-idle-stop::REQ-001/AC-03: When looking for, opening or reading a session's transcript fails for any reason other than that it does not exist, the transcript file's modification time takes the place of the time of the last prompt or response in session-workspace-idle-stop::REQ-001/AC-01. When no file was found, or its modification time cannot be read either, the session is not judged at that look. Looking for it fails when the transcript is in none of the project folders that can be searched and a folder that holds transcripts, or the directory that holds those folders, cannot be searched.

### session-workspace-idle-stop::REQ-002 Restores leave hibernated sessions alone

- session-workspace-idle-stop::REQ-002/AC-01: A hibernated session is none that a restore would bring back for [session-workspace::US-003/AC-10](session-workspace.md), and a project's or pool's restore does not set out to bring it back ([session-workspace::US-003/AC-11](session-workspace.md)), except under session-workspace-idle-stop::REQ-002/AC-02.
- session-workspace-idle-stop::REQ-002/AC-02: A project's or pool's restore that sets out to bring back an offline worker that is not hibernated, under a hibernated dispatcher, brings that dispatcher back first; the pool's other hibernated workers stay hibernated.
- session-workspace-idle-stop::REQ-002/AC-03: The pool's `restore` without `names` does not act on a hibernated slot, and its result names such slots as hibernated; with `names` it acts on a hibernated slot as on any other `gone` slot.

### session-workspace-idle-stop::REQ-003 The dispatcher session is not told of hibernation

- session-workspace-idle-stop::REQ-003/AC-01: A hibernated slot is not due for a report under [claude-session-pool-monitor::US-001/AC-02](claude-session-pool-monitor.md) or [claude-session-pool-monitor::US-001/AC-03](claude-session-pool-monitor.md). Once a look has found a slot hibernated, the ending of its session stays not due until a look, or a write of [claude-session-pool-monitor::REQ-004/AC-03](claude-session-pool-monitor.md), next finds the slot live, also when its mark is later removed or can no longer be read; an ending after the slot was live again is due as usual.
- session-workspace-idle-stop::REQ-003/AC-02: `status` states for a hibernated slot, besides [claude-session-pool::US-005/AC-04](claude-session-pool.md), that it is hibernated and the time of its hibernation.

### session-workspace-idle-stop::REQ-004 One keeper

- session-workspace-idle-stop::REQ-004/AC-01: The app's tmux server runs at most one keeper. When the app starts, and whenever its window refreshes the sidebar, it starts a keeper if none runs, and replaces one whose identity ("The keeper's identity") differs from the one the app computed as it started; a keeper of the same identity is left running. A change to the keeper's files, also in a build for development, takes effect when the app is next started.
- session-workspace-idle-stop::REQ-004/AC-02: The sidebar does not list the keeper, and nothing in the window shows it.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| A session's state changes from `idle` between the look that finds it due and the end of the session | session-workspace-idle-stop::US-001/AC-03 |
| A worker's pool replaces its session ([task-conversation::REQ-002](task-conversation.md)) while the keeper hibernates it | The session that the pool starts in its place runs on, and the worker is not hibernated (session-workspace-idle-stop::US-001/AC-05) |
| A task that goes on in a worker's session ([task-conversation::US-001/AC-02](task-conversation.md), [task-conversation::US-002/AC-02](task-conversation.md)) is dispatched while the keeper hibernates the worker | The worker is no longer due (session-workspace-idle-stop::REQ-001/AC-01) and runs on, or `task_dispatch` refuses ([task-conversation::REQ-004/AC-06](task-conversation.md)) |
| Other programs run in panes beside a session's own, as Claude Code opens them for its teammates | The session is the one in the pane that its tmux session was created with, whichever pane is the active one; the others end with the tmux session |
| The owner types into a session in the moment between the keeper's last check and the end of the session | The input not yet submitted is lost; the conversation is kept (session-workspace-idle-stop::US-001/AC-04) |
| The keeper cannot write a session's hibernation mark | The session is not ended at that look |
| A hibernation mark cannot be read or is not in its form | The session it would name is not hibernated: it is listed as an offline session that ended otherwise |
| The keeper cannot tell whether a conversation has a transcript, or cannot write a conversation record; or a record cannot be read or is not in its form | The look goes on without it, and nothing new is taken from the record |
| The hibernation settings file cannot be used | session-workspace-idle-stop::US-003/AC-03 |
| The task board of a worker's pool cannot be used | The worker's idle time is measured as if it were on no task |
| Claude Code moves a session to the background ([session-workspace](session-workspace.md), "A session moved to the background") | It does not list the session's own process any more, so the session is not due (session-workspace-idle-stop::US-001/AC-01) |
| A session auto-compacts while idle | It is busy while it compacts (session-workspace-idle-stop::US-001/AC-01), and the compaction is no prompt or response (session-workspace-idle-stop::REQ-001/AC-01) |
| No keeper runs: after a host restart before the app is opened, after the keeper ended, or while the app finds no Node | No session is hibernated, and no conversation record written, until the app starts one (session-workspace-idle-stop::REQ-004/AC-01) |
| The app cannot compute the keeper's identity as it starts: the `src` folder or one of the keeper's files cannot be read, or an import leads out of the folder holding the plugin | Until it is started again, the app neither ends nor starts a keeper: a keeper already running keeps running, and with none no session is hibernated |
| A worker under a hibernated dispatcher ended otherwise, and the owner restores its project or pool | session-workspace-idle-stop::REQ-002/AC-02 |
| A session is started under the name and folder of a hibernated one | session-workspace-idle-stop::US-001/AC-05 |
| The app or the plugin's server cannot remove a session's hibernation mark before it starts the session | Nothing is started: the restore that set out for the session, 启动 included, leaves it 恢复失败 with the error ([session-workspace::US-003/AC-09](session-workspace.md); for the label of a hibernated session, session-workspace-idle-stop::US-002/AC-01), and `task_dispatch` refuses and states it |
| A hibernated session's transcript exists but cannot be opened or read | It is not without a conversation (session-workspace-idle-stop::US-001/AC-06): 启动 resumes its conversation, and a resume that fails leaves it 恢复失败 (session-workspace-idle-stop::US-005/AC-01) |
| A hibernated dispatcher or standalone session without a conversation, whose session name a live session answers to | It is not started; 启动 leaves it 恢复失败 with that reason ([session-workspace::US-003/AC-09](session-workspace.md)) |

## Implementation Decisions

- **Hibernation settings file.** `~/.claude-session-pool/session-settings.json`, a JSON object:

  | Field | Type | Meaning |
  |---|---|---|
  | `version` | number | `1`. |
  | `hibernateAfterHours` | `1`, `2`, `4`, `8` or `null` | The hibernation timeout in hours; `null` is 不自动停止. |

  Other fields are ignored. A file of another `version` cannot be used (session-workspace-idle-stop::US-003/AC-03).
- **Hibernation mark.** `~/.claude-session-pool/hibernated/<key>.json`, `<key>` formed from the session's folder and session name as a dispatcher's roster key is ([session-workspace](session-workspace.md), "A dispatcher's roster"), the folder being a worker's dispatcher's folder:

  | Field | Type | Meaning |
  |---|---|---|
  | `version` | number | `1`. |
  | `name` | text | The session name ([session-workspace::REQ-002/AC-03](session-workspace.md)). |
  | `folder` | text | The folder, its symbolic links resolved as for `<key>`. |
  | `hibernatedAt` | text | The moment of hibernation, ISO 8601 in UTC: `YYYY-MM-DDTHH:MM:SS`, up to three digits of fraction, and `Z`, a time JavaScript's `Date.parse` reads. |
  | `afterHours` | `1`, `2`, `4` or `8` | The hibernation timeout in hours in force then. |

  A mark whose `name` or `folder` differs from what its key names, or whose `afterHours` or `hibernatedAt` is not as the table gives it, is one that is not in its form. The keeper removes a mark when it finds the session running; the app before it starts the session, and the plugin's server before it brings the slot back, remove it too, as does the removal of its session from the workspace ([session-workspace-removal](session-workspace-removal.md), "A removed dispatcher's files").
- **Conversation record.** `~/.claude-session-pool/conversations/<key>.json`, `<key>` formed from the session's folder and session name as a dispatcher's roster key is ([session-workspace](session-workspace.md), "A dispatcher's roster"). The app goes by it for the conversation that a session resumes ([session-workspace](session-workspace.md), "A dispatcher's conversation"). The keeper writes it for a dispatcher or standalone session at each look, also with 不自动停止, at which Claude Code lists the session in a conversation that has a transcript, also from the listing by which it finds, before ending it, that it is still due:

  | Field | Type | Meaning |
  |---|---|---|
  | `version` | number | `1`. |
  | `name` | text | The session name ([session-workspace::REQ-002/AC-03](session-workspace.md)). |
  | `folder` | text | The folder, its symbolic links resolved as for `<key>`. |
  | `sessionId` | text | The conversation. |
  | `seenAt` | text | When the keeper set out to read Claude Code's listing, in UTC as `YYYY-MM-DDTHH:MM:SS.sssZ`. |

  A record with another `version`, a `name` or `folder` other than its key names, or a `seenAt` in another form is not in its form.
- **Prompts and responses.** The records of a conversation's transcript ([claude-session-pool](claude-session-pool.md), "Facts about Claude Code and Terminal the behaviour rests on", item "Transcript") whose `type` is `user` or `assistant` and that do not have `isCompactSummary` true; the time is the record's `timestamp`. Claude Code writes, at a compaction, a record of `type` `system` and `subtype` `compact_boundary`, records of `type` `attachment`, and a `user` record with `isCompactSummary` true (observed in local transcripts, Claude Code 2.1.327, not documented).
- **Keystrokes.** The time of a client's last keystroke is tmux's `client_activity` of that client, and the session it shows the `session_id` tmux gives for that client. `client_activity` advances when a person types into the client, and not on output to the pane or on keys sent with `send-keys` (measured on tmux 3.8, not documented). It starts at the time the client attached, which so counts as a keystroke for the session shown when the app opens and whenever the window draws its terminal anew ([session-workspace](session-workspace.md), "The terminal's client").
- **The keeper.** A Node process running the keeper of the plugin the app ships, in a tmux session of the app's server that has the tmux user option `@sw-keeper` holding the keeper's identity and none of the options by which the sidebar lists a session.
- **The keeper's identity.** `<version>+<fingerprint>`: the app's version, then the first 16 lowercase hexadecimal digits of a SHA-256 over the keeper's files. The keeper's files are every `.ts` file under the `src` folder beside the app's copy of the plugin, which holds `keeper-command.ts`, and every file that `keeper-command.ts` imports by a relative path, and those files in turn. Each file adds, in the order of the paths, its path below the folder holding `plugin` and `src` (with `/` between folders) and its content, each preceded by its length in bytes as an 8-byte little-endian number. Other files, such as those Claude Code writes into the plugin's folder, do not count. A keeper session whose `@sw-keeper` holds anything else, such as the bare version an earlier app wrote, is one of another identity.

## Out of Scope

- A button that starts a hibernated worker by itself: a worker comes back with a dispatch (session-workspace-idle-stop::US-004) or with a `restore` of its dispatcher session that names it (session-workspace-idle-stop::REQ-002/AC-03).
- Hibernating a session that waits for the owner: what it waits for would be lost, and a restore does not replay it ([session-workspace::US-003/AC-06](session-workspace.md)).
