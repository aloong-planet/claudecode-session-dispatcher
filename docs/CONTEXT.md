# claude-session-pool

A Claude Code plugin whose MCP server lets one Claude Code session open, reset, compact and close a set of interactive Claude Code sessions running in Terminal windows on the same Mac, and offers every session that loads it a tool with which that session compacts its own conversation; the plugin's mod, or where it does not run a hook of the plugin, wakes that session afterwards. Where the plugin's mod runs and Claude Code accepts the mod's tool, the plugin also offers every session a tool that reports the size of its own context. In an interactive session the plugin's mod also watches the session's subagents and, in a dispatcher session, the slots of its pool, and starts a turn there with a report when one of them needs attention. It exists so that a session handing out tickets no longer needs a person to create its worker sessions or to type `/clear` and `/compact` into them. The repository's desktop app is the other way to run such sessions: it hosts dispatcher sessions of its own in tmux, whose pools open their worker sessions in tmux too, and shows them all in one window, apart from the Terminal windows.

## Contents

- Sessions and pools: Dispatcher session, Attached session, Worker session, Slot, Pool, Roster, Typed command, Clear order, Start order, Wake request, Hook record, Activity record, Mod, Look, Look record
- Tasks: Task name, Task, Task board, Dispatch, Held task, Task's conversation, Task report, Decision gate
- Settings: Worker settings, Model gateway
- Desktop app: Workspace, Sidebar, Project, Known project, Standalone session, Command line, Keeper, Conversation record, Unseen session, Turn record, Seen record, Hibernated session

## Language

**Dispatcher session**:
The Claude Code session that the start-up command started, or that the desktop app started as a dispatcher, and the only one the server offers a pool's tools to. It is never a slot of its own pool.
_Avoid_: main session, lead, master (in Claude Code "lead" names an agent-team role, which this is not)

**Attached session**:
The Claude Code session that started a given server process. Every session that loads the server has a process of its own, so an attached session is a dispatcher session only when the start-up command or the desktop app started it as one.
_Avoid_: caller, own session, current session

**Worker session**:
An interactive Claude Code session that occupies a slot, running in a Terminal window or, in the pool of a dispatcher session the desktop app started, in the app's tmux server. It is not a background session started with `claude --bg`, a subagent or an agent-team teammate.
_Avoid_: agent, teammate, pool session

**Slot**:
A name in a pool that successive worker sessions answer to, in the pool of a dispatcher session the desktop app started through a session name that the project's and the dispatcher's names qualify. A slot is the name, not the process or the conversation: after a clear the same slot holds a new conversation, and after a recycle a new process.
_Avoid_: member, seat

**Pool**:
The slots registered for one directory, or for one dispatcher session the desktop app started. A session started in that directory is not in the pool until the server opens it or adopts it.
_Avoid_: fleet, team

**Roster**:
The persisted list of a pool's slots. It is not the sidebar, which shows the workspace's sessions in the desktop window.
_Avoid_: registry, session table

**Typed command**:
A slash command the server delivers to a worker session by typing it into the session's Terminal tab or tmux pane, after an interrupt that discards the input box. It is not a cross-session message: a slash command inside a message arrives as plain text and never runs. The `/compact` that `compact_self` types into the attached session's tab, without the interrupt, is not a typed command.
_Avoid_: sent command, injected command

**Task name**:
The name that a dispatcher session the desktop app started gives, with `assign` or by dispatching a task, to the work it hands a slot's session. It is neither the title Claude Code generates for a conversation nor the conversation's latest prompt.
_Avoid_: title, ticket (the work need not be a ticket)

**Task**:
An item of work on a pool's task board, with a title, a description, the tasks it depends on and, when it has one, a risk tier. It is not a task name, a ticket file or an item of Claude Code's own task list.
_Avoid_: job, work item, ticket (a task need not be a ticket)

**Task board**:
The persisted tasks of one pool, with their dispatches and decision gates. A pool has one task board, which no other grouping divides.
_Avoid_: backlog, run, queue

**Dispatch**:
One handing of a task to one slot, from the dispatcher session's call that hands it until a task report settles it or the dispatch ends. It is not the cross-session message that carries the work to the slot's session.
_Avoid_: assignment (`assign` names work but records no dispatch), attempt

**Held task**:
The task that a slot's latest dispatch gave it, until the task leaves the slot. It is not only the task of a dispatch in force: a slot also holds the task it has reported.
_Avoid_: current task (a slot can hold a task on which it no longer works), assigned task (`assign` names work without a task)

**Task's conversation**:
The conversation in which a task is worked on: the one its dispatch gave it or, once it is reported, the one that gave the report. It is not the slot's present conversation once the slot has taken another task, or the owner has cleared the session or resumed another conversation in it.
_Avoid_: task session (a session can go from one conversation to another)

**Task report**:
What a worker session gives through the server's tool to settle the dispatch it holds: an outcome, succeeded or failed, and a summary. It is neither a report of the plugin's mod, which the mod gives the dispatcher session, nor a cross-session message.
_Avoid_: report (alone it names a report of the mod), done message

**Decision gate**:
A question that the dispatcher session puts on a task, which keeps the task from being dispatched until the dispatcher session records its answer. A question a worker session asks its dispatcher session by message is not a decision gate.
_Avoid_: approval (a permission prompt is not a gate), question, checkpoint

**Worker settings**:
The model, effort and permission mode that supply defaults when a dispatcher session opens a new worker session. They are not Claude Code's settings, which the owner's settings files hold.
_Avoid_: worker defaults, worker config

**Model gateway**:
The service that `ANTHROPIC_BASE_URL` sends Claude Code's requests to when it is not Anthropic's own, such as Magpie, which routes each model to a provider. Claude Code's documentation calls it an LLM gateway; it is not the plugin's server, which serves the plugin's tools.
_Avoid_: proxy, router, model provider (a gateway may route to several)

**Clear order**:
What the server leaves for a worker session so that the plugin's mod, running in that session, runs `/clear` itself instead of the server typing it. It names the conversation to clear by its session ID, so it does not apply to the conversation that the clear starts; it is neither a typed command nor a wake request.
_Avoid_: clear request (a wake request is left for a conversation too), clear message (it is not a cross-session message)

**Start order**:
What the server leaves for the program that runs in a worker session's Terminal window, so that the program starts a session of the slot there: the window's first, or the next once the present one has ended. It is not a clear order, on which the plugin's mod acts inside a session that goes on.
_Avoid_: start request, launch file

**Wake request**:
What a `compact_self` call that the server handles leaves for a conversation so that the plugin's hook wakes the session when that conversation's next compaction, started by `/compact` or asked for by the plugin's mod, has finished. It belongs to the conversation, not to the session's process: after a clear the session holds another conversation, and the request does not apply to it.
_Avoid_: follow-up, pending compaction

**Hook record**:
What the plugin's hook leaves at every session start, by which the server knows that the plugin's hooks run in that session. It is not an entry in the session's transcript and not the declaration that makes Claude Code run the hook.
_Avoid_: marker, hook log

**Activity record**:
The file in which the plugin's mod states its session's activity for the conversation the session holds, named after that conversation's session ID. It is not a hook record, which names the session's process, and not what a look reports.
_Avoid_: heartbeat (it states more than that the session is alive), status file (`status` is a tool of the server)

**Mod**:
The plugin's hooks module: code of the plugin that Claude Code loads into a session's own process. It is not one of the plugin's hooks, which are commands that Claude Code starts as separate processes.
_Avoid_: hook module, extension, in-process hook

**Look**:
One pass of the plugin's mod over what it watches in its session, of the keeper over the app's tmux server, or of the desktop app over the sessions as it refreshes its sidebar, made on a timer and not by the model. It is not a call to `status`, which a dispatcher session makes in a turn of its own.
_Avoid_: poll, check, scan

**Look record**:
The file in which the plugin's mod in a dispatcher session states, for each slot of the pool, what the look that last wrote the slot's entry found. It is not the roster, which lists the slots, and not an activity record, which a worker session's mod writes of its own conversation.
_Avoid_: pool state (a slot's state is what `status` finds now), snapshot

**Workspace**:
The projects, with the dispatcher sessions, slots and standalone sessions under them, that the desktop app hosts in its tmux server or has saved in order to restore them, and the window that shows them. It is not a pool: the Terminal-window sessions of the plugin's server are never part of it.
_Avoid_: pool (the plugin's sessions of one directory), session list

**Sidebar**:
The column of the desktop window, left of the terminal area, that lists the workspace's projects with their dispatcher sessions, slots and standalone sessions.
_Avoid_: roster (the persisted list of a pool's slots), session list (too close to Claude Code's session listing)

**Project**:
A group of the workspace: the folders of one local Git repository, its main checkout and every worktree, or one folder outside any Git repository. It is not Claude Code's project, which Claude Code keeps for each working directory, so two worktrees of one repository are one project here and two there.
_Avoid_: repository, repo (a plain folder is a project too), folder

**Known project**:
A local folder that Claude Code's or Codex's own configuration lists as a project. It is not a project of the workspace: a dispatcher started in it joins one, as in any other folder.
_Avoid_: recent folder (the list is not ordered by recency alone), configured project

**Standalone session**:
An interactive Claude Code session that the desktop app started in a project without a pool. It is neither a dispatcher session nor a worker session, and no slot holds it.
_Avoid_: ordinary session, plain session, normal session

**Command line**:
A shell of the owner's that the desktop app opened for a project, in a tmux session of its own in the app's tmux server. It is no session of the workspace, also while the owner runs Claude Code in it.
_Avoid_: terminal (each session of the workspace runs in one too), console, shell session

**Keeper**:
The one process of the plugin that the desktop app ships which runs in the app's tmux server outside every session, ends the app's sessions that stayed idle too long and keeps the conversation records. It is neither the plugin's mod, which runs inside a session, nor the plugin's server, which serves one session's tools.
_Avoid_: daemon, watchdog, reaper

**Conversation record**:
The file in which the keeper states in which conversation it last saw a dispatcher session or standalone session of the workspace. It is not the conversation's transcript, which Claude Code writes, and not an activity record, which says what a session does in its conversation.
_Avoid_: conversation file (too close to the transcript)

**Unseen session**:
A dispatcher session or standalone session of the workspace whose turn has ended or was cut off, which leaves the next step to the owner, and that the owner has not looked at since. It is not a waiting session, whose prompt stands in its terminal, and not an idle one, which the owner may have seen.
_Avoid_: finished session (an error may have ended its turn, and a dispatcher's workers may still run), unread session

**Turn record**:
The file that states how the latest turn of a dispatcher session or standalone session of the workspace ended, as Claude Code gave it to the desktop app's hook. It is not a hook record, which shows that the plugin's hooks run, and not an activity record, which the plugin's mod writes.
_Avoid_: stop record, turn file

**Seen record**:
The file in which the desktop app states when the owner last saw a dispatcher session or standalone session of the workspace after it had ended its turn. It is not a look record: a look is the plugin's, the keeper's or the app's, never the owner's.
_Avoid_: read mark, last look

**Hibernated session**:
A dispatcher session, worker session or standalone session of the workspace that the keeper ended for staying idle, until it runs again. It is not an offline session that ended any other way, which a restore of its project or pool brings back.
_Avoid_: sleeping session, suspended session (its process has ended), stopped session (too close to the monitor's report that a slot has stopped)
