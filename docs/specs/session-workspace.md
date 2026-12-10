# Session workspace

> Related: [ADR-0001 — Interactive worker sessions in Terminal windows](../adr/0001-interactive-terminal-worker-sessions.md) governs the separate Terminal.app pool; [ADR-0005 — App-managed sessions run in a tmux server of the desktop app's own](../adr/0005-app-managed-sessions-in-the-apps-own-tmux-server.md); [ADR-0004 — The server, the hooks and the mod are one plugin](../adr/0004-one-plugin-installed-once.md); [ADR-0007 — The desktop app ships the plugin](../adr/0007-the-app-ships-the-plugin.md); [ADR-0006 — A dispatcher the app started has a pool of its own](../adr/0006-a-pool-per-app-dispatcher.md); [ADR-0009 — The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore](../adr/0009-the-app-saves-its-workspace-and-restores-groups-through-the-plugin.md).

## Problem Statement

The owner needs to see which of several projects' sessions needs attention, take over the right conversation, and recover unfinished work without manually reconstructing a collection of windows.

## Solution

One desktop window presents the owner's projects and their dispatcher, worker and standalone sessions beside an interactive terminal. The saved workspace lets the owner return to running sessions or bring back unfinished conversations.

For the settings card, see [worker-settings::US-004](worker-settings.md). For starting a session, see [session-workspace-creation](session-workspace-creation.md); for a dispatcher's task board, [session-workspace-task-board](session-workspace-task-board.md); for a part of the window that fails, [session-workspace-part-failures](session-workspace-part-failures.md).

## User Stories

### session-workspace::US-002 Observe and take over the right session

As the owner, I can see the workers of multiple dispatchers and interact with one without disturbing the others.

- session-workspace::US-002/AC-01: The workspace has a left navigation rail, a sidebar grouped by project and then dispatcher, and one terminal detail area. The sidebar header shows the counts of online sessions and sessions waiting for input across the workspace. Dispatchers keep the order in which the app first started or found them, and projects the order of the workspace file's `projects` ("The workspace file"). A project is headed by a band across the sidebar's width, with the Lucide `folder` icon and the project's name; choosing the band collapses or expands the project, and while the list scrolls, the band of the project whose rows are passing stays at the top of the list. Collapsing a project hides its rows without changing the selected session.
- session-workspace::US-002/AC-02: At desktop width, a session's row is one line: a dispatcher's row shows the Lucide `network` icon, its name, its task-board button ([session-workspace-task-board::US-005/AC-01](session-workspace-task-board.md)) and its state's label; a worker's row shows a dot, its name, its subtitle and its state's label. A worker's subtitle is its task name (session-workspace::REQ-002/AC-04); a dispatcher's subtitle, and that of a worker without a task name, is the latest prompt of the session's current conversation, or the session's folder name until there is one; an offline session's conversation is the one session-workspace::US-003/AC-03 and session-workspace::US-003/AC-04 resume. A dispatcher's subtitle is in its row's tooltip and in the detail header (session-workspace::US-002/AC-03), not in the row. An idle session has a hollow dot and the label 空闲, a busy one a green dot and 工作中, a waiting one an amber dot and 等你处理; an offline session (session-workspace::US-003/AC-08) has a dotted hollow dot and the label 已离线, or the label session-workspace::US-003/AC-07 gives it; a session that runs but that Claude Code does not list yet, while it starts or asks whether to trust its folder, is shown as waiting. A dispatcher's icon has the colour of its state's dot: grey while idle, green while busy, amber while waiting, and a fainter grey while offline. The selected row has the UI kit's strong accent colour as its ground, also under the pointer, and another row under the pointer the kit's lighter accent colour. At widths of 760 px or less the labels 空闲 and 工作中 are omitted; at 480 px or less a worker's subtitle and every state label are omitted. The selected session's state remains visible in the detail header.
- session-workspace::US-002/AC-03: Selecting a dispatcher or worker shows its project and, for a worker, its owning dispatcher above the session name and subtitle. The terminal shows that session's output, and what the owner types into the terminal goes to that session; there is no separate input field. Switching between identically named workers changes both the displayed conversation and the input destination; it neither interrupts the other session nor submits its pending input.
- session-workspace::US-002/AC-04: A pending prompt is visible in its terminal. An offline selection shows its label and its reason (session-workspace::US-003/AC-09) in place of the terminal and accepts no input.
- session-workspace::US-002/AC-05: A selected session stays selected when it ends and is listed offline (session-workspace::US-003/AC-08) and when it runs again: a dispatcher stays the same session while its project and name do, a worker while its dispatcher and slot do.
- session-workspace::US-002/AC-06: While the sidebar lists at least one project, its header has, before the new-dispatcher button, a button that collapses every project while at least one is open, named 折叠所有项目 with the Lucide `chevrons-down-up` icon, and expands every project while none is open, named 展开所有项目 with the Lucide `chevrons-up-down` icon. Neither changes the selected session.
- session-workspace::US-002/AC-07: The subtitle in the detail header (session-workspace::US-002/AC-03) stands on the session name's line and, when it is longer than the room left there, is cut with …; however long it is, the detail header is as tall as with a subtitle that fits. That room runs up to the session's state in the header.

### session-workspace::US-003 Reattach or recover the workspace

As the owner, I can return to work without recreating projects and assigning each worker to its dispatcher by hand.

- session-workspace::US-003/AC-01: Closing the app does not terminate its sessions. Reopening connects to surviving sessions without starting duplicates.
- session-workspace::US-003/AC-02: After a host restart, the saved projects, dispatcher groups and worker slots are visible before any session is restarted. Opening the app alone does not relaunch ended sessions.
- session-workspace::US-003/AC-03: The owner restores a project, a pool or a standalone session; nothing restores every project at once, and a worker is restored only by its pool's restore. A pool's restore reuses its live sessions; for an ended dispatcher it resumes that dispatcher's conversation ("A dispatcher's conversation") and restores its role before bringing back its workers; under a running dispatcher it brings back the ended workers. A standalone session's restore resumes its conversation as for an ended dispatcher. A project's restore brings back its pools one after another in the sidebar's order, then its standalone sessions in the sidebar's order. A restored worker can report to its own dispatcher.
- session-workspace::US-003/AC-04: A worker with recorded work resumes its own saved conversation in its working directory. An empty slot remains on the roster and is reported as skipped. A missing transcript is reported against its session; a fresh conversation does not count as a successful restore. An ended dispatcher that has no conversation, or whose conversation has no latest prompt (session-workspace::US-002/AC-02), is skipped as an empty slot is: nothing is started for it.
- session-workspace::US-003/AC-05: If a dispatcher cannot be restored, its pool's worker recoveries are deferred, as they are for a dispatcher skipped under session-workspace::US-003/AC-04. A dispatcher that Claude Code does not list as idle within 60 seconds of its start counts as not restored; its tmux session is left running. A project's restore goes on with its other pools.
- session-workspace::US-003/AC-06: Recovering a conversation sends no work to it and does not replay a task or command interrupted by shutdown.
- session-workspace::US-003/AC-07: A restore's progress and result are shown on the rows of its sessions; the window shows no notice and no count. While a restore runs, each session it set out to bring back and has not finished with is labelled 恢复中; while a restore waits (session-workspace::US-003/AC-11), each offline session that no running restore covers and that it would bring back is labelled 等待恢复. After a restore, a session that was offline when it started, that it covers and that is still offline is labelled 已跳过 when its reason was 没有需要恢复的对话，工位保留。 or 还没有对话，无需恢复。, and 恢复失败 otherwise; the label stays until the app is closed or a later restore covers the session.
- session-workspace::US-003/AC-08: The sidebar lists every dispatcher of the workspace file ("The workspace file") under its project, offline while no tmux session of the app's server runs it, and under every dispatcher, running or offline, its workers as "A worker's tmux session" states.
- session-workspace::US-003/AC-09: An offline worker's reason follows how its slot's group's `restore` would judge it ([claude-session-pool::US-008/AC-03](claude-session-pool.md), claude-session-pool::US-008/AC-04): 没有需要恢复的对话，工位保留。 for a slot it would only name; 已有会话使用名称 <session name>，无法恢复。 when the slot is not `gone` or a live session answers to the name; 原对话已在另一个会话中打开，无法恢复。 when a live session holds the conversation; 找不到原对话记录，无法恢复。 when the pool has no look record or the conversation's transcript cannot be found. An offline dispatcher's reason is 还没有对话，无需恢复。 under the skip of session-workspace::US-003/AC-04, 已有会话使用名称 <session name>，无法恢复。 when a live session answers to its session name, 原对话已在另一个会话中打开，无法恢复。 when a live session holds its conversation, and 找不到原对话记录，无法恢复。 when that conversation's transcript cannot be found. A worker that would otherwise be restored, under an offline dispatcher that has one of those reasons, has 主会话未能恢复，这个 worker 暂不恢复。. Any other offline session has 进程已结束，可恢复上次对话。 and is one that a restore would bring back. While Claude Code or, for a dispatcher or a worker, Node is missing, the offline session has 找不到 <tool>，暂时无法恢复。, the missing tools named as the creation card names them ([session-workspace-creation::US-001/AC-02](session-workspace-creation.md)) and joined by 、. After a restore, a session it set out to bring back and did not has 恢复失败：<reason>。 when it was refused for one of the reasons above, <reason> being that reason's text before its comma; 恢复失败：60 秒内没有就绪。 for a dispatcher not ready in time (session-workspace::US-003/AC-05); 主会话未能恢复，这个 worker 暂不恢复。 when its dispatcher's recovery deferred it; and otherwise 恢复失败：<text>, <text> being the error's own text.
- session-workspace::US-003/AC-10: A restore button, with the Lucide `rotate-ccw` icon, is on a project's band before its create button, named 恢复项目; on a dispatcher's row before its task-board button, named 恢复会话池; and on a standalone session's row in that column, named 恢复会话. A worker's row has none. Each is shown while at least one session its restore covers (session-workspace::US-003/AC-11) is offline, is one that a restore would bring back (session-workspace::US-003/AC-09) and is covered by no restore that runs or waits, as the app judges at every refresh of the sidebar; and while its own restore runs or waits (session-workspace::US-003/AC-11). An offline dispatcher or worker selected while its pool's button is shown shows, below its reason, a button 恢复会话池, and an offline standalone session selected while its row's button is shown a button 恢复会话; each does what that row's button does and shows its state.
- session-workspace::US-003/AC-11: A project's restore covers its dispatchers, their workers and its standalone sessions; a pool's restore covers its dispatcher and its workers; a standalone session's restore covers that session. Two restores never run at the same time: one chosen while another runs or waits waits, and the waiting ones start one at a time in the order they were chosen. A restore sets out, when it starts, to bring back the sessions it covers that are offline and that a restore would bring back at that moment, and reuses those that run by then. While a restore waits, its button shows the Lucide `x` icon, named 取消等待, and the offline view's button reads 取消等待; choosing either takes the restore off the queue, and nothing of it has started. While a restore runs, its button shows the Lucide `loader-circle` icon, turning unless the system asks for reduced motion, named 正在恢复, and the offline view's button reads 正在恢复…; neither can be chosen, and a running restore cannot be cancelled.

### session-workspace::US-006 Standalone sessions

As the owner, I can start a Claude Code session without workers beside a project's dispatchers.

- session-workspace::US-006/AC-06: A project's standalone sessions are listed after its dispatchers and their workers, in the order the app first found them, each a row at a dispatcher's level: the Lucide `message-square` icon, coloured as a dispatcher's icon is, its name and its state's label, without a task-board button. Its subtitle, its detail header and its identity while selected are a dispatcher's (session-workspace::US-002/AC-02, session-workspace::US-002/AC-05).
- session-workspace::US-006/AC-07: A standalone session is kept in the workspace file and listed offline as a dispatcher is (session-workspace::US-003/AC-08), with an offline dispatcher's reasons (session-workspace::US-003/AC-09) and conversation.

## Functional Requirements

### session-workspace::REQ-001 Project grouping

- session-workspace::REQ-001/AC-01: Worktrees of the same local Git repository appear under one sidebar project, named after the folder of the repository's main checkout whichever worktree a dispatcher starts in. Each dispatcher's working directory remains the folder from which it was started.
- session-workspace::REQ-001/AC-02: A selected folder outside a Git repository is itself a project, named after that folder. Launching a dispatcher there does not require Git initialization.
- session-workspace::REQ-001/AC-03: When another project already has the name a new project would get, the new project is named `<name>-<n>` with the smallest unused `n` from 2. A project keeps its name for as long as it is in the sidebar.

### session-workspace::REQ-002 Dispatcher ownership

- session-workspace::REQ-002/AC-01: Each dispatcher manages its own worker roster, including when another dispatcher runs in the same directory. Slot names are unique within one roster; the same slot name may appear under different dispatchers. Addressing, resetting, closing or restoring one group's worker does not affect another group's.
- session-workspace::REQ-002/AC-03: The Claude Code session name of an app-managed session is `<project>.<dispatcher>` for a dispatcher and `<project>.<dispatcher>.<slot>` for a worker, for example `atlas.dispatcher-qa.worker-01`, where `<project>` is its project's sidebar name. The sidebar and detail header show the dispatcher or slot name alone. A cross-session message that one group's session sends to a live session of its own group reaches no session of another group.
- session-workspace::REQ-002/AC-02: Workers are created by the dispatcher. A worker it opens appears under that dispatcher without the owner manually creating or assigning a worker in the sidebar. A dispatcher the app started is not offered `adopt`.
- session-workspace::REQ-002/AC-04: A dispatcher the app started names the work it gives a worker with the pool's tool `assign`, which takes the name of a slot of the dispatcher's roster, also of one whose session has ended, and a task name, records the task name for that slot in the dispatcher's roster and sends the worker nothing. Only a dispatcher the app started is offered `assign`.
- session-workspace::REQ-002/AC-05: The app does not start a dispatcher under a session name (session-workspace::REQ-002/AC-03) that a live session already answers to: the start fails as [session-workspace-creation::US-001/AC-07](session-workspace-creation.md) states, with a reason that names that session. A dispatcher's pool does not open a worker under such a name either ([claude-session-pool::US-001/AC-05](claude-session-pool.md)).
- session-workspace::REQ-002/AC-06: `assign` records the task name without the white space at its start and end. It refuses, and records nothing, a task name that is then empty, holds a control character (Unicode category Cc, line breaks among them) or a line or paragraph separator (U+2028, U+2029), or is longer than 100 Unicode code points.
- session-workspace::REQ-002/AC-07: A slot's task name holds for the slot's conversation: `open`, `recycle`, `close` and a `clear` whose new session ID is confirmed drop it; `restore`, and a `clear` that is not confirmed, keep it.

### session-workspace::REQ-003 Terminal content

- session-workspace::REQ-003/AC-01: ⌘-click on an `http` or `https` link in the terminal opens it in the default browser. A plain click opens nothing and reaches the session as it would in a terminal; a link of any other scheme opens nothing.
- session-workspace::REQ-003/AC-02: Files dropped onto the window are ignored: nothing is opened, typed or started.

### session-workspace::REQ-004 Interface text (direct acceptance)

The interface text is Simplified Chinese. The controls this spec names in English read 启动 (**Start**), 取消 (**Cancel**), 重新检测 (**Recheck**) and 保存 (**Save**). The interface calls a dispatcher 主会话, a dispatcher with its workers, which the creation entries start, a 会话池, and a standalone session 普通会话.

## Constraints

### session-workspace::CON-001 Desktop stack

- session-workspace::CON-001/AC-01: The desktop app runs on macOS, uses Tauri with a Rust backend, and hosts app-managed interactive sessions in local tmux (ADR-0005).
- session-workspace::CON-001/AC-02: The frontend uses the owner's React UIKit. Missing reusable UI components belong in that kit rather than a parallel app-specific component library.

### session-workspace::CON-002 Separate from Terminal.app (direct acceptance)

Opening, using or restoring the desktop workspace does not import, adopt, rewrite or close sessions or rosters of the Terminal.app pool.

### session-workspace::CON-003 Plugin shipped with the app (direct acceptance)

Dispatchers and workers load the cc-session-pool plugin that the app ships, so the Mac needs no installation of the plugin; Node must be installed to run it. A session on a Mac where the plugin is also installed loads one copy of it.

### session-workspace::CON-004 Plugin options (direct acceptance)

The option values that the owner stored for the installed cc-session-pool plugin hold in the app-managed sessions as well.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| Two same-named workers have the same working directory and different dispatchers | session-workspace::REQ-002/AC-01; session-workspace::US-002/AC-03 |
| The UI returns, but only some original processes still run | session-workspace::US-003/AC-01; session-workspace::US-003/AC-03 |
| The saved group has an empty slot, missing worker transcript or missing dispatcher conversation | session-workspace::US-003/AC-04; session-workspace::US-003/AC-05 |
| A session runs but Claude Code does not list it yet | session-workspace::US-002/AC-02 |
| The owner clicks a link in the terminal or drops a file onto the window | session-workspace::REQ-003 |
| The window narrows until a line on the selected session's screen is longer than the terminal is wide, and widens again, also with another session selected in between | The terminal shows the selected session's tmux pane as tmux holds it at each width (session-workspace::US-002/AC-03). At the narrower width tmux wraps the line and its screen can hold only the line's end, the rest in the pane's history; once the pane is wider than the line, tmux shows the line whole again (observed with tmux 3.8) |
| The workspace file cannot be read, is not JSON, not in its form or of another version | "The workspace file" |
| The plugin's command cannot judge a group's slots | Its offline workers have none of the reasons a judgement gives and are ones a restore would bring back (session-workspace::US-003/AC-09); the pool's `restore` judges each slot again when a restore sets out for it |
| A dispatcher changes its roster while a restore brings back its workers | Nothing keeps the two apart (ADR-0009): a roster update the dispatcher makes at the same moment as one of the restore can be lost, and a `restore` or `open` of a slot it makes while the restore starts that slot's session can start a second session under the slot's session name |
| A restore waits behind another that covers some of the same sessions, or a session it covers ends or runs again while it waits | session-workspace::US-003/AC-11 |
| The owner starts the app while it is running | The running app's window comes to the front; the second start exits and changes nothing |
| The app is closed while a restore runs or waits | The running restore stops: the sessions it has brought back keep running and the others stay offline; the waiting ones are dropped. Opening the app shows no restore running or waiting |
| A group's session sends a cross-session message to a session that has ended, and a live session of another group now answers to that name, which only dotted project, dispatcher or slot names make possible | The message reaches that session; session-workspace::REQ-002/AC-05 keeps two live sessions from sharing a name, not a later session from taking an ended one's name |

## Implementation Decisions

- **Latest prompt.** Claude Code writes records `{"type": "last-prompt", "lastPrompt": <text>, "leafUuid": <id>, "sessionId": <id>}` into a conversation's transcript (the file of [claude-session-pool](claude-session-pool.md), "Facts about Claude Code and Terminal the behaviour rests on", item "Transcript"); records written before the conversation's first prompt have no `lastPrompt`, and neither do records marked `"explicit": true`, which also follow records that have it. The latest prompt of session-workspace::US-002/AC-02 is the `lastPrompt` of the last record that has one. Claude Code writes no generated title (`ai-title` record) for a session started with a name, which every app-managed session is (session-workspace::REQ-002/AC-03). Observed in local transcripts of Claude Code 2.1.327; Claude Code does not document these records.
- **Session state.** The state of session-workspace::US-002/AC-02 is the `status` of the `claude agents --json` entry whose `pid` is the session's Claude Code process ([claude-session-pool](claude-session-pool.md), "Session listing").
- **Session environment.** The app starts each dispatcher and standalone session, and the plugin's server each worker of a dispatcher the app started, in the owner's login shell, run as a login and interactive shell, so the session has the environment a Terminal window would give it, also when the app was opened from Finder.
- **A dispatcher's roster.** The roster of a dispatcher the app started is the file `~/.claude-session-pool/groups/<key>.json`, where `<key>` is the first 16 hexadecimal digits of the SHA-256 hash of the dispatcher's folder, its symbolic links resolved, followed by a line feed and its session name. Its content is that of a pool's roster file ([claude-session-pool](claude-session-pool.md), "Roster file") with `dispatcher`, the session name, beside `directory`; a slot may also have `task`, its task name. A file whose `dispatcher` or `directory` differs from the dispatcher's is handled as a roster file that cannot be parsed. Its look record is `~/.claude-session-pool/group-states/<key>.json`, a pool's look record ("Look records") with `dispatcher` beside `directory`.
- **A worker's tmux session.** The tmux session in which the plugin's server opens a worker of a dispatcher the app started has the tmux user options `@sw-worker-of`, the dispatcher's session name, `@sw-worker-folder`, the dispatcher's folder with its symbolic links resolved, and `@sw-slot`, the slot's name. Under a dispatcher the sidebar lists each slot of the dispatcher's roster, in the roster's order, with the tmux sessions that have its session name, its folder and the slot's name, or as one offline row when none has; then, oldest first, the tmux sessions with its session name and folder whose slot the roster does not have, such as one its pool is still opening, one whose slot `release` has taken out, and one `open` has given up on. Each row has the slot's name and the task name of that slot in the roster.
- **The workspace file.** The app keeps its projects and sessions in `~/.claude-session-pool/workspace.json`, a JSON object with `version` (the number `1`), `projects`, `dispatchers` and `sessions`, the standalone sessions, whose entries have a dispatcher's fields; a file without `sessions` holds none:

  | Field | Type | Meaning |
  |---|---|---|
  | `projects[].name` | text | The project's sidebar name (session-workspace::REQ-001). |
  | `projects[].key` | text | The path of the project's main checkout, or of the folder outside Git. |
  | `dispatchers[].project` | text | The `key` of its project. |
  | `dispatchers[].name` | text | The dispatcher's name. |
  | `dispatchers[].folder` | text | The folder it was started in. |
  | `dispatchers[].sessionId` | text, may be absent | The conversation the app last saw Claude Code list for its process. |

  The lists are in the order the app first started or found each session and project. A dispatcher or standalone session the app starts or finds running in its tmux server is added, with its project, while the file does not hold it. A file that cannot be read, is not JSON, not in this form or of another `version` is renamed to `workspace.json.unreadable-<time>` beside it, `<time>` being the moment in UTC as `YYYYMMDDTHHMMSSZ`, and a new file is started from the sessions running; while it cannot be renamed, it is left as it is and the app writes no file. A missing file holds no projects.
- **A dispatcher's conversation.** The conversation the app resumes for an offline dispatcher, and whose latest prompt titles it, is the most recently modified transcript in the folder of `~/.claude/projects/` named after the dispatcher's folder, its symbolic links resolved, with every character other than an ASCII letter or digit turned into `-`, whose last record of `type` `custom-title` has the dispatcher's session name as `customTitle`; when no transcript there has, it is the conversation `sessionId` of the workspace file names, and without one there is none. Claude Code names those folders so, and writes these records into the transcripts of a session started with a name (observed with Claude Code 2.1.327, not documented).
- **Judging and restoring workers.** The reason of an offline worker (session-workspace::US-003/AC-09) and the restore of its slot come from the pool's `restore` of its group, which the app has the plugin it ships perform (ADR-0009); a restored dispatcher starts as the app starts one, resuming its conversation.
- **Plugin options.** Claude Code gives a plugin loaded with `--plugin-dir` the options stored under `cc-session-pool@inline` in `pluginConfigs`, not those of the installed plugin's entry `cc-session-pool@cc-session-pool` (measured, Claude Code 2.1.327). For session-workspace::CON-004 a dispatcher or worker starts with `--settings` holding the options of the installed plugin's entry in the owner's user settings under `cc-session-pool@inline`, when that entry holds any.

## Out of Scope

- Migrating running Terminal.app processes or importing their old roster: the desktop and Terminal.app pools have different ownership boundaries.
- Implementing Projects or Search destinations from the navigation rail: those entries provide visual context for the workspace, not confirmed features of those destinations.
- Relaunching editors, shell jobs or other machine processes after shutdown: the unit of recovery is the agent conversation.
- Removing a dispatcher or a project from the workspace file: entries stay, and removing them is a feature of its own.
- Grouping under session-workspace::REQ-001/AC-01 the linked worktrees of a repository whose Git directory is kept apart from its checkouts (`git init --separate-git-dir`, `git clone --separate-git-dir`): Git records no main checkout for such a repository, so a dispatcher started in one of those worktrees joins a project named after the folder that holds the Git directory.
