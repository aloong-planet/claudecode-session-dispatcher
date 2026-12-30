# A conversation for each task

> Related: [ADR-0016 — Each task is worked on in a conversation of its own, which its dispatch opens in a new session of the slot](../adr/0016-a-conversation-for-each-task.md); [task-board](task-board.md), which holds the tasks and their dispatches; [claude-session-pool](claude-session-pool.md), whose slots they are dispatched to.

## Problem Statement

A worker session that takes one task after another carries the conversation of the earlier ones into the next, with the settings changed in it and the programs left running in it. A task that comes back for a correction finds its worker without the conversation in which it was done, or with that conversation mixed with other work.

## Solution

Each task is worked on in a conversation of its own. Dispatching a new task starts the slot's worker session anew with an empty conversation; sending a task back to the worker that reported it goes on in the conversation that reported it. The earlier conversations are kept, the task board records in which conversation each task was worked on, and a worker that has lost its task's conversation can be brought back to it.

## User Stories

### task-conversation::US-001 Start each new task from an empty conversation

As a dispatcher session, I dispatch a task to a worker that has done others without preparing the worker first, so that nothing of an earlier task reaches the new one.

- task-conversation::US-001/AC-01: `task_dispatch` ([task-board::US-002](task-board.md)) gives a task a new conversation, unless it sends the task back (task-conversation::US-002). A new conversation is one that is empty and that no task was given before (task-conversation::REQ-001).
- task-conversation::US-001/AC-02: When the slot's session is listed as `idle` and its conversation is such a one, as that of a session just opened is, the task gets that conversation and the session goes on. Otherwise the slot's session is replaced (task-conversation::REQ-002) or, when none runs, as for a hibernated slot, one is started.
- task-conversation::US-001/AC-03: A session started for a new conversation has the model, the effort and the permission mode that the roster records for the slot ([claude-session-pool](claude-session-pool.md), "Roster file"), to which [claude-session-pool::REQ-009/AC-03](claude-session-pool.md) applies. A value the roster does not record is not passed, and Claude Code starts the session with its own. A recorded value that [claude-session-pool::CON-003](claude-session-pool.md) does not allow makes `task_dispatch` refuse.
- task-conversation::US-001/AC-04: The conversation the slot had is kept: it can be resumed for as long as Claude Code keeps its transcript.
- task-conversation::US-001/AC-05: What Claude Code still runs in the background of the session that is replaced, such as a development server or a subagent, ends with that session ("What ends with a session").
- task-conversation::US-001/AC-06: The result of `task_dispatch` gives the session ID of the task's conversation, says whether that conversation is new or goes on, gives the session ID of the conversation whose session was ended for it, and names the values that were not passed to a session it started because the roster does not record them.

### task-conversation::US-002 Send a task back to the conversation that reported it

As a dispatcher session, I dispatch a task again to the worker that reported it, so that the worker corrects its work knowing what it did.

- task-conversation::US-002/AC-01: `task_dispatch` sends a task back when the slot gave the task's latest report and `task_status` has not set the task's status since ([task-board](task-board.md), "Board file"). The task then goes on in the conversation that reported it, also when the slot has taken another task since, was cleared, or was closed and opened again under its name.
- task-conversation::US-002/AC-02: When the slot's session runs that conversation, nothing is ended or started, whether or not a turn runs in it. When it runs another one, the session is replaced (task-conversation::REQ-002), and when none runs, one is started; either resumes the conversation, with the values of [claude-session-pool::US-008/AC-02](claude-session-pool.md).
- task-conversation::US-002/AC-03: When the board does not record which conversation reported the task, the task is sent back only while the slot still holds it ([task-board::REQ-007](task-board.md)). The conversation of the slot's session, unless it is empty (task-conversation::REQ-001/AC-01), then counts as the one that reported it or, when no session runs, the one that the slot's look record entry names ([claude-session-pool](claude-session-pool.md), "Look records").
- task-conversation::US-002/AC-04: `task_dispatch` refuses to send a task back when nothing says which conversation that is (task-conversation::US-002/AC-03), or when it cannot be resumed: its transcript cannot be found or holds no prompt or response ([session-workspace-idle-stop](session-workspace-idle-stop.md), "Prompts and responses"), or another live session holds it. The refusal says that the task gets a new conversation once `task_status` has set it to `ready`, or when it is dispatched to another slot.

### task-conversation::US-003 Bring a worker back to its task's conversation

As a dispatcher session, I bring back the conversation of the task a worker holds after its session has ended or has gone to another conversation, so that the work carries on where it stood.

- task-conversation::US-003/AC-01: On a `gone` slot that holds a task, `restore` ([claude-session-pool::US-008](claude-session-pool.md)) resumes the task's conversation, whatever the pool's look record says of the slot: the conversation that reported the task or, while the slot is on it, the one its dispatch gave it. A call without `names` acts on such a slot too, unless that conversation is empty (task-conversation::REQ-001/AC-01), in which case its result names the slot as not restored. Exception: [session-workspace-idle-stop::REQ-002/AC-03](session-workspace-idle-stop.md).
- task-conversation::US-003/AC-02: With `names`, `restore` also acts on a live slot that holds a task and whose session runs another conversation than the task's: it replaces that session (task-conversation::REQ-002) with one that resumes the task's conversation. While that session is in a turn (task-conversation::REQ-003), it does so only with the argument `force` true.
- task-conversation::US-003/AC-03: `restore` refuses the name of a slot that holds a task when the task's conversation cannot be resumed, for a reason that task-conversation::US-002/AC-04 gives. The refusal says that `task_status` can set the task to `ready`, after which a dispatch gives it a new conversation.
- task-conversation::US-003/AC-04: Where the board does not record the task's conversation, or cannot be used, `restore` acts as on a slot that holds no task.
- task-conversation::US-003/AC-05: `status` ([claude-session-pool::US-005](claude-session-pool.md)) says of a live slot that holds a task when its session runs another conversation than the task's.

## Functional Requirements

### task-conversation::REQ-001 An empty conversation that no task was given

- task-conversation::REQ-001/AC-01: A conversation is empty while no turn has started in it: its activity record, where one counts ([claude-session-pool-monitor::REQ-001/AC-02](claude-session-pool-monitor.md)), does not say that one has, and its transcript does not exist or holds no prompt or response. A transcript that cannot be looked for or read counts as holding one.
- task-conversation::REQ-001/AC-02: A conversation was given to a task when a dispatch on the pool's task board names it ([task-board](task-board.md), "Board file"), whatever became of that dispatch: a message for that task can still be on its way to it.

### task-conversation::REQ-002 Replacing a slot's session

- task-conversation::REQ-002/AC-01: To replace a slot's session, the server ends it and starts another under the slot's name where it ran: in the same tab of its Terminal window, or in the same pane of its tmux session. No window opens, closes or comes to the front, and a client attached to the tmux session stays attached.
- task-conversation::REQ-002/AC-02: A Terminal window that cannot start another session ("A worker's window in Terminal") is closed or left open as `close` does ([claude-session-pool::US-006/AC-01](claude-session-pool.md), [claude-session-pool::US-006/AC-02](claude-session-pool.md)), and the new session gets a window as `open` gives it one. The same holds for the place of any session after whose end the new one has not begun there within 5 seconds, as when the owner closes the window at that moment; the result says so.
- task-conversation::REQ-002/AC-03: The call refuses, and ends nothing, while the slot's session is in a turn (task-conversation::REQ-003; exception: task-conversation::US-003/AC-02), when the slot is `ambiguous`, when the slot's session is the dispatcher session, and when another session has come to answer to the slot since the call first judged it. It judges the session last of all, right before it ends it.
- task-conversation::REQ-002/AC-04: The limits of [claude-session-pool::US-006/AC-05](claude-session-pool.md) for the end of the session and of [claude-session-pool::US-001/AC-06](claude-session-pool.md) for the new one to be idle hold. When the session has not ended in time, nothing is started.
- task-conversation::REQ-002/AC-05: The slot keeps its place in the roster, also when the call starts a session for a slot that has none running.

### task-conversation::REQ-003 A session in a turn (direct acceptance)

A slot's session is in a turn unless the session listing gives it as `idle`, or as `busy` while the activity record of its present session ID, where one counts, says that no turn is running. A session that only has work in the background is therefore not in a turn, and one that waits on a prompt or compacts its conversation ([claude-session-pool-plugin::REQ-008/AC-02](claude-session-pool-plugin.md)) is.

### task-conversation::REQ-004 A dispatch without its conversation dispatches nothing

- task-conversation::REQ-004/AC-01: `task_dispatch` ends and starts nothing until it has checked everything else that would make it refuse ([task-board::US-002/AC-02](task-board.md), task-conversation::US-001/AC-03, task-conversation::US-002/AC-04, task-conversation::REQ-002/AC-03, task-conversation::REQ-005/AC-01).
- task-conversation::REQ-004/AC-02: The task is dispatched once the session with its conversation is idle, or at once when it goes on where it is. When the slot's session cannot be ended, or the new one cannot be started or is not idle in time, `task_dispatch` refuses and the board is unchanged; the error states what was done and the slot's state at that moment. The next dispatch to the slot sets out from what it finds then.
- task-conversation::REQ-004/AC-03: When the dispatch is refused after the session was started, by the board, by the roster or under task-conversation::REQ-004/AC-06, that session is not ended. The refusal says why the task was not dispatched and that the session keeps running or, when the roster cannot record the session or the slot has left it or its conversation, in which state the slot is.
- task-conversation::REQ-004/AC-04: From the beginning of a `task_dispatch`, or of another call that replaces or starts a slot's session, until that call is done with the slot, every other call of the dispatcher session that would change that slot or its session is refused at once, changes nothing, and states that another call is at work on the slot. One that came before it and has done nothing to the slot yet is refused so too, as a `clear` or `compact` that waits for the slot's session to become idle, or for a step of another call; but not a `close`, after which the later call judges the slot anew. `init`, and a `restore` of several slots, are at work from their beginning on every slot that they would act on as it is then.
- task-conversation::REQ-004/AC-05: `task_dispatch` is refused in the same way from the beginning of a `clear`, `close` or `release` of the slot until that call has ended.
- task-conversation::REQ-004/AC-06: `task_dispatch` also refuses, and leaves the board unchanged, when one of these holds right before the task is dispatched: the slot's session is no longer the one it gave the conversation to or found in it; that session has gone to another conversation; the conversation it found there for a new task (task-conversation::US-001/AC-02) is no longer a new one, or its session no longer `idle`; `task_status` has set the task, so that it is no longer sent back; the sessions cannot be listed. The same holds while the slot has a hibernation mark ([session-workspace-idle-stop](session-workspace-idle-stop.md), "Hibernation mark") less than 30 seconds old and the task would go on in the session found there. The refusal states which of these it is and, for the first three, the slot's state.

### task-conversation::REQ-005 A session that was started and is not listed

The session listing has no entry for a session that the server or the desktop app has started for a slot while that session is coming up, also for as long as Claude Code's question whether to trust the folder waits for an answer (measured on Claude Code 2.1.354), and for a moment while it ends. The criteria below hold for as long as the listing has none, whatever keeps the session out of it.

- task-conversation::REQ-005/AC-01: While a slot has no listed session and the process of one that was started for it runs without being listed, `init`, `open`, `restore`, `task_dispatch`, `close` and `recycle` refuse the slot, change nothing and say how long ago that session was started. From 60 seconds after its start the refusal also says that the session waits for an answer or is about to end, gives the last lines visible in its window, and says what holds once it is answered: a slot of the roster has its session again; a name that is not in the roster is still no slot, for which the refusal names `adopt` or, in a pool of [claude-session-pool::REQ-010](claude-session-pool.md), which has none, `open` once that session has been ended in its window. This refusal goes before [claude-session-pool::US-001/AC-01](claude-session-pool.md) and claude-session-pool::US-001/AC-05 for `open`, [claude-session-pool::US-006/AC-04](claude-session-pool.md) for `close`, [claude-session-pool::US-008](claude-session-pool.md) for `restore` and task-conversation::US-002/AC-04 for `task_dispatch`.
- task-conversation::REQ-005/AC-02: With the argument `force` true, `close` and `recycle` end such a session, and close its window as for one that the server opened ([claude-session-pool::US-006/AC-01](claude-session-pool.md)). In the app's tmux server, when its process has not exited 15 seconds after they asked it to end, they close its tmux session, which ends what runs in it; a session that the listing has by then they ask once more instead, under [claude-session-pool::US-006/AC-05](claude-session-pool.md). When the tmux session cannot be closed, or the process has not exited 15 seconds after it was, they return an error and keep the slot in the roster.
- task-conversation::REQ-005/AC-03: When a call has started a session that is not idle in time and not listed, its error says that the session may wait for an answer.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| The owner is using a worker that is on no task when one is dispatched to it | task-conversation::REQ-002/AC-03 while a turn runs. Otherwise the session is replaced: input not yet submitted is lost, and the conversation is kept (task-conversation::US-001/AC-04) |
| A turn starts in the session between the last check and its end | The turn is cut off, and the conversation is kept with what it holds by then |
| A message sent to the worker before the dispatch has not arrived when its session is replaced | It can reach the new session: messages are addressed to the slot's session name |
| A program that a command of the worker detached from the session, as with `nohup … &`, runs when the session is replaced | It runs on ("What ends with a session") |
| A live session in another directory answers to the slot's name, and none of the slot runs | `task_dispatch` refuses as `open` does ([claude-session-pool::US-001/AC-05](claude-session-pool.md)) |
| The hibernation mark of the slot cannot be removed | [session-workspace-idle-stop](session-workspace-idle-stop.md), "Failure modes and boundaries" |
| The new session asks a question at its start, as whether to trust the folder or, which Claude Code can ask for a long, old conversation, how to resume it | It is not idle in time (task-conversation::REQ-004/AC-02). task-conversation::REQ-005 holds until the listing has the session, whose entry counts from then on as any other's. The next dispatch after the answer goes on in it |
| A start-up file of the login shell in which the app's tmux server starts the session waits for an answer or hangs | As in the row above. The shell ignores the request to end, so `force` closes its tmux session (task-conversation::REQ-005/AC-02) |
| The window of a session that is not listed was opened by an earlier version of the plugin | In Terminal, task-conversation::REQ-005 does not hold for it; in the app's tmux server, for 60 seconds after its start |
| The owner has given the slot's session another name, so that no session answers to the slot | The session is listed, so task-conversation::REQ-005 does not hold for it: the slot is `gone`, and can be given another session beside it |
| The task board cannot be used | `task_dispatch` refuses before it ends or starts anything ([task-board](task-board.md), "An existing board file is unusable") |
| The server ends after it ended a session in the app's tmux server and before it started the next | The tmux session stays with no program in it, which the app shows as [session-workspace](session-workspace.md), "A worker's tmux session", states. The next start of the slot's session closes it |

## Implementation Decisions

- **What ends with a session.** At the termination signal Claude Code ends the commands it runs in the background, their child processes included, and its subagents, and exits. It knows nothing of a program that a command detached from it. Measured on Claude Code 2.1.354 for background commands, not documented.
- **A worker's window in Terminal.** The server opens a Terminal window with a program of the plugin that starts the session of a start order and, once that session has ended, the one of the order left for the window since; without an order it ends, and nothing is left in the tab. The shell command typed into the new tab starts this program and names the first order, and the pool's key ([claude-session-pool](claude-session-pool.md), "Roster file") with the slot's name, joined by a colon, as the last of its arguments; by that argument the server finds the window's program, and the session it runs, among the running processes (task-conversation::REQ-005). A window in which the owner started the session by hand, and one that an earlier version of the plugin opened, have no such program and cannot start another session. Terminal itself starts nothing in a tab whose program has ended, and the command it types into a new tab is cut at 1,024 bytes when it arrives before the tab's shell reads it (both measured on Terminal 2.15, macOS 27.2.1); the server opens no window for a pool directory whose path would make the command that long.
- **Start order.** A file in `~/.claude-session-pool/next-starts/`. That of a window's next session is `<pid>`, the process ID of the window's program, which is the parent process of the session's: the server writes it before it ends the session, and removes it when the session has not ended in time or the next one has not begun in time (task-conversation::REQ-002/AC-02). That of a window's first session has a name of its own, which the window's command gives: the server writes it before it opens the window, and removes it when no window opens. An order is a text of lines: `1`, the version; the time it was written, in whole seconds since 1970-01-01 UTC; then the arguments of `claude`, each on a line of its own. The window's program removes the order as it reads it, and takes none of another version, nor one for a next session that is older than 60 seconds. The server makes the folder and each order accessible to the owner alone, and when it writes an order it deletes those last written more than 24 hours before.

## Out of Scope

- **Taking a task's conversation to another slot**: a task dispatched to another slot than the one that gave its latest report gets a new conversation there.
- **Ending programs that a worker's commands detached from its session.** Claude Code does not list them.
- **A new conversation for work given without the task board**: the dispatcher session uses `clear` or `recycle` ([claude-session-pool::US-003](claude-session-pool.md), [claude-session-pool::US-006/AC-06](claude-session-pool.md)).
