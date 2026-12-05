# Session workspace

> Related: [ADR-0001 — Interactive worker sessions in Terminal windows](../adr/0001-interactive-terminal-worker-sessions.md) governs the separate Terminal.app pool; [ADR-0005 — App-managed sessions run in a tmux server of the desktop app's own](../adr/0005-app-managed-sessions-in-the-apps-own-tmux-server.md); [ADR-0004 — The server, the hooks and the mod are one plugin](../adr/0004-one-plugin-installed-once.md); [ADR-0007 — The desktop app ships the plugin](../adr/0007-the-app-ships-the-plugin.md); [ADR-0006 — A dispatcher the app started has a pool of its own](../adr/0006-a-pool-per-app-dispatcher.md).

> Pending: the desktop app can show an offline session with its reason, and recover its groups after a host restart.

## Problem Statement

The owner needs to see which of several projects' sessions needs attention, take over the right conversation, and recover unfinished work without manually reconstructing a collection of windows.

## Solution

One desktop window presents the owner's projects, dispatcher sessions and worker sessions beside an interactive terminal. A saved roster lets the owner return to running sessions or bring back unfinished conversations.

## User Stories

### session-workspace::US-001 Start a dispatcher from the app

As the owner, I can start work from a folder even when my workspace has no sessions yet.

- session-workspace::US-001/AC-01: With tmux, Claude Code, Node and Git available, the owner chooses a folder and confirms a dispatcher name, prefilled with `dispatcher` or, when the project already has a dispatcher of that name, `dispatcher-<n>` with the smallest unused `n` from 2. The dispatcher's interactive terminal then opens in that folder and the dispatcher is listed under its project. The owner need not open Terminal.app.
- session-workspace::US-001/AC-02: The app looks for tmux, Claude Code, Node and Git when it opens and when the owner chooses **Recheck**. While any of them is missing, the creation card shows, in place of folder and name, each tool with its state and, for a missing one, how to install it: for tmux the command `brew install tmux` and for Git the command `xcode-select --install`, each with a copy button, for Claude Code and Node a pointer to their official installation instructions. A copy button says 复制; once the clipboard answers a click, it says 已复制 if the clipboard took the command or 复制失败 if it refused it, and 复制 again 1.5 s after its text changed. The card then offers **Recheck** and no **Start**; a recheck that still finds a tool missing names the tools still missing. The app installs nothing.
- session-workspace::US-001/AC-08: A missing tool of session-workspace::US-001/AC-02 keeps only a new dispatcher from starting. While tmux is found, the roster lists the sessions running, and each can be selected and typed into as session-workspace::US-002/AC-03 states. While Claude Code is missing, no row and no detail header shows a state, in place of the states of session-workspace::US-002/AC-02, and the roster header gives the count of online sessions without the count of sessions waiting for input of session-workspace::US-002/AC-01. While tmux is missing, nothing can be listed: the roster header gives no counts, and the roster says 找不到 tmux and 无法列出会话。 in place of saying there are no projects yet (session-workspace::US-001/AC-05).
- session-workspace::US-001/AC-03: A name is what the owner types without the spaces around it. An empty name, or a name that another dispatcher of the same project already has, is refused before anything starts, with the reason shown below the name field and **Start** unavailable.
- session-workspace::US-001/AC-05: Creating a dispatcher happens in the terminal area: the detail header and terminal give way to one creation card. In a workspace with no sessions the roster says there are no projects yet and the card is shown without **Cancel**. Otherwise the roster header's new-dispatcher button, with the Lucide `plus` icon, opens the card; while it is open no roster row is shown as selected. **Cancel** returns to the session that was selected; choosing a row shows that row's session.
- session-workspace::US-001/AC-06: The card asks for a folder through the macOS folder picker. Once one is chosen, the card shows its path, the project it belongs to and whether that is an existing project it joins, a Git repository, a renamed project under session-workspace::REQ-001/AC-03 or a plain folder, and the name field of session-workspace::US-001/AC-01, focused with its name selected. **Start** is unavailable until a folder is chosen; Return in a valid name field starts the dispatcher, which is then selected, except a Return that commits text typed through an input method.
- session-workspace::US-001/AC-07: If starting a dispatcher fails, the creation card stays with its folder and name, shows the reason, and **Start** is available again.
- session-workspace::US-001/AC-04: The app passes no model or permission mode to a dispatcher it starts, so Claude Code applies the owner's own defaults; creating a dispatcher offers no such options.

### session-workspace::US-002 Observe and take over the right session

As the owner, I can see the workers of multiple dispatchers and interact with one without disturbing the others.

- session-workspace::US-002/AC-01: The workspace has a left navigation rail, a roster grouped by project and then dispatcher, and one terminal detail area. The roster header shows the counts of online sessions and sessions waiting for input across the workspace. Collapsing a project hides its rows without changing the selected session.
- session-workspace::US-002/AC-02: At desktop width, a session row shows its name, its subtitle and its state. A worker's subtitle is its task name (session-workspace::REQ-002/AC-04); a dispatcher's subtitle, and that of a worker without a task name, is the latest prompt of the session's current conversation, or the session's folder name until there is one. Idle has a hollow dot, busy a green dot and text, and waiting or unavailable sessions a labelled state; a session that runs but that Claude Code does not list yet, while it starts or asks whether to trust its folder, is shown as waiting. At widths of 760 px or less the busy text is omitted; at 480 px or less row subtitles and state labels are omitted. The selected session's state remains visible in the detail header.
- session-workspace::US-002/AC-03: Selecting a dispatcher or worker shows its project and, for a worker, its owning dispatcher above the session name and subtitle. The terminal shows that session's output, and what the owner types into the terminal goes to that session; there is no separate input field. Switching between identically named workers changes both the displayed conversation and the input destination; it neither interrupts the other session nor submits its pending input.
- session-workspace::US-002/AC-04: A pending prompt is visible in its terminal. An offline selection shows its reason instead of a live prompt and accepts no input.

### session-workspace::US-003 Reattach or recover the workspace

As the owner, I can return to work without recreating projects and assigning each worker to its dispatcher by hand.

- session-workspace::US-003/AC-01: Closing the app does not terminate its dispatcher or worker sessions. Reopening connects to surviving sessions without starting duplicates.
- session-workspace::US-003/AC-02: After a host restart, the saved projects, dispatcher groups and worker slots are visible before any session is restarted. Opening the app alone does not relaunch ended sessions.
- session-workspace::US-003/AC-03: One **Restore all projects** action handles the groups. It reuses live sessions; for an ended dispatcher it resumes that dispatcher's saved conversation and restores its role before bringing back its workers. A restored worker can report to its own dispatcher.
- session-workspace::US-003/AC-04: A worker with recorded work resumes its own saved conversation in its working directory. An empty slot remains on the roster and is reported as skipped. A missing transcript is reported against its session; a fresh conversation does not count as a successful restore.
- session-workspace::US-003/AC-05: If a dispatcher cannot be restored, the result identifies the failed dispatcher and defers that group's worker recoveries. Other groups remain eligible for restoration.
- session-workspace::US-003/AC-06: Recovering a conversation sends no work to it and does not replay a task or command interrupted by shutdown.
- session-workspace::US-003/AC-07: The workspace notice shares the detail header at desktop width and overlays the top of the terminal at widths of 760 px or less. Dismissing the explanation while recovery is pending leaves **Restore all projects** reachable. The result distinguishes recovered conversations, skipped slots and failures.

## Functional Requirements

### session-workspace::REQ-001 Project grouping

- session-workspace::REQ-001/AC-01: Worktrees of the same local Git repository appear under one sidebar project, named after the folder of the repository's main checkout whichever worktree a dispatcher starts in. Each dispatcher's working directory remains the folder from which it was started.
- session-workspace::REQ-001/AC-02: A selected folder outside a Git repository is itself a project, named after that folder. Launching a dispatcher there does not require Git initialization.
- session-workspace::REQ-001/AC-03: When another project already has the name a new project would get, the new project is named `<name>-<n>` with the smallest unused `n` from 2. A project keeps its name for as long as it is on the roster.

### session-workspace::REQ-002 Dispatcher ownership

- session-workspace::REQ-002/AC-01: Each dispatcher manages its own worker roster, including when another dispatcher runs in the same directory. Slot names are unique within one roster; the same slot name may appear under different dispatchers. Addressing, resetting, closing or restoring one group's worker does not affect another group's.
- session-workspace::REQ-002/AC-03: The Claude Code session name of an app-managed session is `<project>.<dispatcher>` for a dispatcher and `<project>.<dispatcher>.<slot>` for a worker, for example `atlas.dispatcher-qa.worker-01`, where `<project>` is its project's sidebar name. The sidebar and detail header show the dispatcher or slot name alone. A cross-session message that one group's session sends to a live session of its own group reaches no session of another group.
- session-workspace::REQ-002/AC-02: Workers are created by the dispatcher. A worker it opens appears under that dispatcher without the owner manually creating or assigning a worker in the sidebar. A dispatcher the app started is not offered `adopt`.
- session-workspace::REQ-002/AC-04: A dispatcher the app started names the work it gives a worker with the pool's tool `assign`, which takes the name of a slot of the dispatcher's roster, also of one whose session has ended, and a task name, records the task name for that slot in the dispatcher's roster and sends the worker nothing. Only a dispatcher the app started is offered `assign`.
- session-workspace::REQ-002/AC-05: The app does not start a dispatcher under a session name (session-workspace::REQ-002/AC-03) that a live session already answers to: the start fails as session-workspace::US-001/AC-07 states, with a reason that names that session. A dispatcher's pool does not open a worker under such a name either ([claude-session-pool::US-001/AC-05](claude-session-pool.md)).
- session-workspace::REQ-002/AC-06: `assign` records the task name without the white space at its start and end. It refuses, and records nothing, a task name that is then empty, holds a control character (Unicode category Cc, line breaks among them) or a line or paragraph separator (U+2028, U+2029), or is longer than 100 Unicode code points.
- session-workspace::REQ-002/AC-07: A slot's task name holds for the slot's conversation: `open`, `recycle`, `close` and a `clear` whose new session ID is confirmed drop it; `restore`, and a `clear` that is not confirmed, keep it.

### session-workspace::REQ-003 Terminal content

- session-workspace::REQ-003/AC-01: ⌘-click on an `http` or `https` link in the terminal opens it in the default browser. A plain click opens nothing and reaches the session as it would in a terminal; a link of any other scheme opens nothing.
- session-workspace::REQ-003/AC-02: Files dropped onto the window are ignored: nothing is opened, typed or started.

### session-workspace::REQ-004 Interface text (direct acceptance)

The interface text is Simplified Chinese. The controls this spec names in English read 启动 (**Start**), 取消 (**Cancel**), 重新检测 (**Recheck**) and 恢复所有项目 (**Restore all projects**). The roster and the creation card call a dispatcher 主会话.

## Constraints

### session-workspace::CON-001 Desktop stack

- session-workspace::CON-001/AC-01: The desktop app runs on macOS, uses Tauri with a Rust backend, and hosts app-managed interactive sessions in local tmux (ADR-0005).
- session-workspace::CON-001/AC-02: The frontend uses the owner's React UIKit. Missing reusable UI components belong in that kit rather than a parallel app-specific component library.

### session-workspace::CON-002 Separate from Terminal.app (direct acceptance)

Opening, using or restoring the desktop workspace does not import, adopt, rewrite or close sessions or rosters of the Terminal.app pool.

### session-workspace::CON-003 Plugin shipped with the app (direct acceptance)

App-managed sessions load the cc-session-pool plugin that the app ships, so the Mac needs no installation of the plugin; Node must be installed to run it. A session on a Mac where the plugin is also installed loads one copy of it.

### session-workspace::CON-004 Plugin options (direct acceptance)

The option values that the owner stored for the installed cc-session-pool plugin hold in the app-managed sessions as well.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| Two same-named workers have the same working directory and different dispatchers | session-workspace::REQ-002/AC-01; session-workspace::US-002/AC-03 |
| The UI returns, but only some original processes still run | session-workspace::US-003/AC-01; session-workspace::US-003/AC-03 |
| The saved group has an empty slot, missing worker transcript or missing dispatcher conversation | session-workspace::US-003/AC-04; session-workspace::US-003/AC-05 |
| The owner dismisses the only visible recovery explanation before restoring | session-workspace::US-003/AC-07 |
| A session runs but Claude Code does not list it yet | session-workspace::US-002/AC-02 |
| A tool is missing while the app's tmux server runs sessions | session-workspace::US-001/AC-08 |
| Starting a dispatcher fails | session-workspace::US-001/AC-07 |
| Claude Code's sessions cannot be listed when the owner starts a dispatcher | Nothing is started: the start fails as session-workspace::US-001/AC-07 states, with a reason that says the sessions could not be listed and why |
| The owner clicks a link in the terminal or drops a file onto the window | session-workspace::REQ-003 |
| A group's session sends a cross-session message to a session that has ended, and a live session of another group now answers to that name, which only dotted project, dispatcher or slot names make possible | The message reaches that session; session-workspace::REQ-002/AC-05 keeps two live sessions from sharing a name, not a later session from taking an ended one's name |

## Implementation Decisions

- **Latest prompt.** Claude Code writes records `{"type": "last-prompt", "lastPrompt": <text>, "leafUuid": <id>, "sessionId": <id>}` into a conversation's transcript (the file of [claude-session-pool](claude-session-pool.md), "Facts about Claude Code and Terminal the behaviour rests on", item "Transcript"); records written before the conversation's first prompt have no `lastPrompt`, and neither do records marked `"explicit": true`, which also follow records that have it. The latest prompt of session-workspace::US-002/AC-02 is the `lastPrompt` of the last record that has one. Claude Code writes no generated title (`ai-title` record) for a session started with a name, which every app-managed session is (session-workspace::REQ-002/AC-03). Observed in local transcripts of Claude Code 2.1.327; Claude Code does not document these records.
- **Session state.** The state of session-workspace::US-002/AC-02 is the `status` of the `claude agents --json` entry whose `pid` is the session's Claude Code process ([claude-session-pool](claude-session-pool.md), "Session listing").
- **Git on macOS.** `/usr/bin/git` comes with macOS and is the same file as `/usr/bin/make` and `/usr/bin/clang`, a stand-in for the Command Line Tools; while those tools are not installed it runs no Git, and Git is missing under session-workspace::US-001/AC-02. Checking for Git opens no dialog: the app does not run `/usr/bin/git`, and counts it, by whatever path it is reached, as Git only while the developer folder that `xcode-select -p` prints holds `usr/bin/git`; otherwise another `git` the app finds counts. Not measured on a Mac without the Command Line Tools.
- **Session environment.** The app starts each dispatcher, and the plugin's server each worker of a dispatcher the app started, in the owner's login shell, run as a login and interactive shell, so the session has the environment a Terminal window would give it, also when the app was opened from Finder.
- **A dispatcher's roster.** The roster of a dispatcher the app started is the file `~/.claude-session-pool/groups/<key>.json`, where `<key>` is the first 16 hexadecimal digits of the SHA-256 hash of the dispatcher's folder, its symbolic links resolved, followed by a line feed and its session name. Its content is that of a pool's roster file ([claude-session-pool](claude-session-pool.md), "Roster file") with `dispatcher`, the session name, beside `directory`; a slot may also have `task`, its task name. A file whose `dispatcher` or `directory` differs from the dispatcher's is handled as a roster file that cannot be parsed. Its look record is `~/.claude-session-pool/group-states/<key>.json`, a pool's look record ("Look records") with `dispatcher` beside `directory`.
- **A worker's tmux session.** The tmux session in which the plugin's server opens a worker of a dispatcher the app started has the tmux user options `@sw-worker-of`, the dispatcher's session name, `@sw-worker-folder`, the dispatcher's folder with its symbolic links resolved, and `@sw-slot`, the slot's name. Under a dispatcher the app shows each tmux session with its session name and its folder: first those whose slot the dispatcher's roster has, in the roster's order, then, oldest first, those whose slot the roster does not have, such as one its pool is still opening, one whose slot `release` has taken out, and one `open` has given up on; each row has the name in `@sw-slot` and the task name of that slot in the roster.
- **Plugin options.** Claude Code gives a plugin loaded with `--plugin-dir` the options stored under `cc-session-pool@inline` in `pluginConfigs`, not those of the installed plugin's entry `cc-session-pool@cc-session-pool` (measured, Claude Code 2.1.327). For session-workspace::CON-004 an app-managed session starts with `--settings` holding the options of the installed plugin's entry in the owner's user settings under `cc-session-pool@inline`, when that entry holds any.

## Out of Scope

- Migrating running Terminal.app processes or importing their old roster: the desktop and Terminal.app pools have different ownership boundaries.
- Implementing Projects, Search or Settings destinations from the navigation rail: those entries provide visual context for the workspace, not confirmed features of those destinations.
- Relaunching editors, shell jobs or other machine processes after shutdown: the unit of recovery is the agent conversation.
- Grouping under session-workspace::REQ-001/AC-01 the linked worktrees of a repository whose Git directory is kept apart from its checkouts (`git init --separate-git-dir`, `git clone --separate-git-dir`): Git records no main checkout for such a repository, so a dispatcher started in one of those worktrees joins a project named after the folder that holds the Git directory.
