# task-board

> Related: [ADR-0010](../adr/0010-a-pools-task-board-and-completion-on-acceptance.md) (a pool's task board and completion on acceptance), [ADR-0011](../adr/0011-task-reports-reach-the-dispatcher-through-notices.md) (task reports reach the dispatcher session through notices the mod is told of), [ADR-0012](../adr/0012-the-task-board-is-a-sqlite-database.md) (the task board is a SQLite database), [ADR-0014](../adr/0014-the-app-learns-of-board-changes-through-a-queue-of-its-own.md) (the app learns of board changes through a queue of its own)

## Problem Statement

A dispatcher session needs to know which tasks can start, who holds the work and which results it has accepted, even after its conversation is compacted or cleared. The owner needs to see the run’s progress without reconstructing it from messages.

## Solution

The plugin keeps a task board for every pool. The dispatcher session puts its tasks on the board with their dependencies and risk tiers, hands a task that can start to a slot of its choice, holds a task for a decision, and accepts finished work; a worker session gives a task report when its task ends; the plugin's mod tells the dispatcher session of the task reports it has not seen; and the desktop app shows the board of each dispatcher it started ([session-workspace](session-workspace.md)).

## User Stories

### task-board::US-001 Keep a run's tasks on the board

As a dispatcher session, I put the tasks of a run on my pool's task board with what each depends on, so that what is done and what waits outlives my compactions and clears.

- task-board::US-001/AC-01: `task_create` takes `title` and optionally `description`, `dependsOn` (task numbers) and `tier` (`light`, `standard` or `core`). The title is trimmed, whitespace-only descriptions are omitted and a repeated dependency counts once. It adds a task numbered one more than the highest number the board has ever given, from 1, and returns its number. The task is `pending` when one of its dependencies is not `completed`, and `ready` otherwise.
- task-board::US-001/AC-02: `task_create` refuses, and adds nothing, when the title is empty, the title or description violates the [text boundary](#failure-modes-and-boundaries), a dependency names no task on the board, or the tier is not one of the three.
- task-board::US-001/AC-03: `task_update` takes the task number (`task`) and at least one of `title`, `description`, `dependsOn` and `tier`. Empty or whitespace-only description text removes the description, and `tier` set to `none` removes the tier. The title and description must meet the [text boundary](#failure-modes-and-boundaries). The title and dependency list follow task-board::US-001/AC-01, and the new title and tier must pass task-board::US-001/AC-02. A change of dependencies that names no task on the board, or makes the task depend on itself directly or through other tasks, is refused and changes nothing. After a change of dependencies a task that is `pending` or `ready` is `pending` or `ready` by task-board::US-001/AC-01; a task in another status keeps it.
- task-board::US-001/AC-04: `board` takes no arguments and lists every task in number order with its number, title, description, tier, status, dependencies, the slot that holds it (task-board::REQ-007) and whether that slot is on it or has reported it, its latest task report (outcome, summary, slot and time) and its gates with their questions, options and answers. Each entry starts with `#<number> <title>` and a `status` line. The listing omits an absent tier or description and an empty dependency list. Dependencies appear in ascending number order. Gates appear in the order they were put. Each shows its question, an options line only if it has options, and its answer or `(unanswered)`.
  > Pending: `board` gives the slot that holds a reported task.

### task-board::US-002 Hand a task to a slot

As a dispatcher session, I hand a task that can start to a slot I choose, so that the board knows who works on what and whose report counts.

- task-board::US-002/AC-01: `task_dispatch` takes a task number (`task`) and a slot name (`slot`). It dispatches the task when the task is `ready`, `awaiting_acceptance` or `failed`, every dependency of it is `completed`, no gate of it is unanswered, and the slot is in the roster and holds no dispatch in force. The task becomes `dispatched`, and the result gives the dispatch ID and the text the dispatcher session passes to the slot's session: the task's number and title, the dispatch ID, and that the session ends the task with `task_report` naming that dispatch ID.
- task-board::US-002/AC-02: In any other case `task_dispatch` refuses, leaves the board unchanged, and states which condition of task-board::US-002/AC-01 does not hold; for a slot that holds a dispatch in force it names that dispatch's task.
- task-board::US-002/AC-03: For a dispatcher session the desktop app started, a dispatch sets the slot's task name ([session-workspace::REQ-002/AC-04](session-workspace.md)) to `#<number> <title>`.
- task-board::US-002/AC-04: A dispatch sends the slot's session nothing; the dispatcher session sends the work as a cross-session message.
- task-board::US-002/AC-05: Before it dispatches the task, `task_dispatch` gives the slot's session the conversation in which the task is worked on ([task-conversation](task-conversation.md)); when it cannot, it refuses as [task-conversation::REQ-004](task-conversation.md) states.
  > Pending: a dispatch gives its task a conversation of its own.

### task-board::US-003 End my task with a report

As a worker session, I report the end of the task I was dispatched, so that the board and my dispatcher session learn it without my writing a message.

- task-board::US-003/AC-01: `task_report` takes a dispatch ID (`dispatch`), an `outcome` (`succeeded` or `failed`) and a `summary` within the limit in task-board::US-003/AC-02. It is accepted when the dispatch is in force and the calling session is the session of the dispatch's slot, whichever conversation it runs; the board records that conversation ("Board file"). The dispatch ends with the report; the task becomes `awaiting_acceptance` for `succeeded` and `failed` for `failed`.
  > Pending: the task board records the conversations of dispatches and reports.
- task-board::US-003/AC-02: `task_report` refuses, and changes nothing, when the dispatch ID names no dispatch of the calling session's pool, the dispatch has ended (by a report or by the dispatcher session), the calling session is not the session of the dispatch's slot, the outcome is neither of the two, or the summary is empty or only white space, longer than 2,000 characters or violates the [text boundary](#failure-modes-and-boundaries); the error states which.
- task-board::US-003/AC-03: The tool's description tells a session to report `failed` only when it could not finish the task, and to report finished work whose checks found problems as `succeeded` with the problems in the summary.

### task-board::US-004 Accept, send back or settle a task by hand

As a dispatcher session, I accept finished work, send back what is not done and settle a task by hand, so that dependents start only on work in the default branch.

- task-board::US-004/AC-01: `task_status` takes the task number (`task`) and sets its `status` to `completed`, `failed` or `ready`. Setting `ready` makes the task `pending` instead while one of its dependencies is not `completed`.
- task-board::US-004/AC-02: When a task becomes `completed`, every task that depends on it, is `pending`, and has all its dependencies `completed` becomes `ready`.
- task-board::US-004/AC-03: When a `completed` task becomes `ready`, `pending` or `failed`, every task that depends on it and is `ready` becomes `pending`; tasks that depend on it in other statuses keep them.
- task-board::US-004/AC-04: A `task_status` call on a `dispatched` task ends its dispatch; a report given for that dispatch afterwards is refused (task-board::US-003/AC-02).
- task-board::US-004/AC-05: `task_status` refuses, and changes nothing, for a task that is `gated`.

### task-board::US-005 Hold a task for a decision

As a dispatcher session, I hold a task until a question is answered, so that it is not dispatched before the decision it waits on.

- task-board::US-005/AC-01: `gate_put` takes a task number (`task`), a `question` and optionally `options`, a list of at least two texts. The question and each option are trimmed before storage. It puts a gate on a task that is `pending`, `ready`, `awaiting_acceptance` or `failed`, which becomes `gated`.
- task-board::US-005/AC-02: `gate_put` refuses, and changes nothing, for a task that is `dispatched`, `completed` or `gated`, or when the trimmed question or any trimmed option is empty.
- task-board::US-005/AC-03: `gate_answer` takes a task number (`task`) and an `answer`. It trims the answer before matching and storing it. It answers the task's unanswered gate; when the gate has options, the trimmed answer must match one of them. The task then becomes `pending` or `ready` by task-board::US-001/AC-01.
- task-board::US-005/AC-04: `gate_answer` refuses, and changes nothing, for a task without an unanswered gate, an answer that is empty after trimming, or an answer that does not match a gate option when options were given. An answered gate keeps its answer; a later gate on the task is a new gate.

### task-board::US-006 Be told of task reports

As a dispatcher session, I am told of the task reports given in my pool, so that I accept or send back work without the owner telling me.

- task-board::US-006/AC-01: In a dispatcher session the plugin's mod reads the pool's notices (task-board::REQ-003) when Claude Code tells it that a notice was written, and at every look ([claude-session-pool-plugin::REQ-004](claude-session-pool-plugin.md)), without a model request. A notice it has not reported is due 30 seconds after the earliest such notice was found, and all notices not reported at that moment go into one report.
- task-board::US-006/AC-02: The mod follows [claude-session-pool-plugin::REQ-005](claude-session-pool-plugin.md), except that a task board report may also be made between looks when its batching interval ends. If it cannot be made then, it stays due as [claude-session-pool-plugin::REQ-005/AC-02](claude-session-pool-plugin.md) states. At a look, a due task board report waits for a due report of the pool monitor, as the subagent watch's does ([claude-session-pool-plugin::REQ-005/AC-01](claude-session-pool-plugin.md)), and a due report of the subagent watch waits for it.
- task-board::US-006/AC-03: Each notice is reported once, including across a reload or restart, subject to the [failure boundaries](#failure-modes-and-boundaries).
- task-board::US-006/AC-04: Changes that the dispatcher session makes with its own tools, including the tasks that become `ready` by task-board::US-004/AC-02, are not reported.

## Functional Requirements

### task-board::REQ-001 One board per pool (direct acceptance)

Every pool has one task board, created as specified under "Failure modes and boundaries". Tasks are never removed from it.

### task-board::REQ-002 A slot's change ends its dispatch

- task-board::REQ-002/AC-01: When `clear`, `recycle`, `open`, `close` or `release` of the dispatcher session acts on a slot that holds a dispatch in force, the dispatch ends and its task becomes `pending` or `ready` by task-board::US-001/AC-01, without a report. This happens when the tool has done its step, also when it returns an error after that step ([claude-session-pool::REQ-005/AC-02](claude-session-pool.md)).
  > Pending: `open` ends the dispatch of the slot it opens.
- task-board::REQ-002/AC-02: When a slot's session ends otherwise, and when the slot is `gone`, its dispatch stays in force; after `restore` the resumed session can report for it.

### task-board::REQ-003 A notice for every accepted task report

- task-board::REQ-003/AC-01: When the server accepts a task report, it writes the report to the board and then leaves a notice of it ("Notices"). A notice that cannot be written does not undo the report; the tool's result says that the dispatcher session will not be told of it.
- task-board::REQ-003/AC-02: The server removes a task's notices when the dispatcher session next changes that task with `task_status`, `task_dispatch` or `gate_put`.

### task-board::REQ-004 What the server offers

- task-board::REQ-004/AC-01: To a dispatcher session the server offers `task_create`, `task_update`, `task_status`, `task_dispatch`, `gate_put`, `gate_answer` and `board`, beside the pool's tools ([claude-session-pool::REQ-006](claude-session-pool.md)). To any other attached session it offers `task_report`, and none of the others.
- task-board::REQ-004/AC-02: The server's instructions to a dispatcher session tell it to keep its run's tasks on the board, to dispatch a task with `task_dispatch` and pass the text it returns in the message that hands over the work, to accept a task with `task_status` once its work is merged under the authorization rules in place, and to answer a gate only with the owner's decision or under the owner's authorization.
- task-board::REQ-004/AC-03: They also tell it that a worker that has reported a task can take another before that task is settled, and to choose a worker that holds no task (task-board::REQ-007) over such a one, because what that one left running for the acceptance ends with its next task ([task-conversation::US-001/AC-05](task-conversation.md)).
  > Pending: a dispatch gives its task a conversation of its own.
- task-board::REQ-004/AC-04: They also tell it that a dispatch gives a task a conversation of its own, and that a task sent back to the worker that reported it goes on in the conversation that reported it, unless `task_status` has set the task since ([task-conversation](task-conversation.md)); so it clears no worker between two tasks, and sends a worker what a task needs after the task's dispatch, not before it.
  > Pending: a dispatch gives its task a conversation of its own.

### task-board::REQ-005 Refusals and failures (direct acceptance)

Every refusal and failure of these tools is a tool error that states the reason, as [claude-session-pool::REQ-005/AC-01](claude-session-pool.md) states for the pool's tools. A change that waited 5 seconds for another writer's lock is refused with that reason and changes nothing.

### task-board::REQ-006 The server tells the desktop app of a change

- task-board::REQ-006/AC-01: After a server commits a change to the board of a dispatcher the desktop app started, it sends the app's board socket ("Board messages") one message naming that board ([ADR-0014](../adr/0014-the-app-learns-of-board-changes-through-a-queue-of-its-own.md)).
- task-board::REQ-006/AC-02: When the session has no socket path, or the socket cannot be reached within 1 second, the server sends nothing and the change and the tool's result are as without it.

### task-board::REQ-007 The task a slot holds

- task-board::REQ-007/AC-01: A slot holds at most one task: the one its latest dispatch gave it, from that dispatch until the task leaves the slot. It is on the task while the dispatch is in force, and has reported the task once a task report has ended the dispatch.
- task-board::REQ-007/AC-02: A task leaves the slot at once when its dispatch ends otherwise than by a task report. After a task report it leaves when the dispatcher session sets its status with `task_status`, accepting it included, and when it is dispatched again; and it leaves with its status unchanged when another task is dispatched to the slot, and when `clear`, `recycle`, `open`, `close` or `release` of the dispatcher session has done its step on the slot (task-board::REQ-002/AC-01). A gate put on it or answered does not take it from the slot.
  > Pending: the task board records when a reported task leaves its slot.

## Constraints

### task-board::CON-001 Writers of the board (direct acceptance)

Applies to: every task board. Only the plugin's servers write it, through Node's built-in SQLite module, each change in one transaction ([ADR-0012](../adr/0012-the-task-board-is-a-sqlite-database.md)); the desktop app opens it read-only, and the plugin's mod does not open it.

## Failure modes and boundaries

- **The roster of a dispatcher session the desktop app started cannot record the task name after a dispatch** (task-board::US-002/AC-03): the dispatch stays in force. The error includes the dispatch ID and the text of task-board::US-002/AC-01, and the roster's failure.
- **The reporting session cannot be identified as exactly one live slot of one pool**: task-board::US-003/AC-02 applies if the session listing does not give exactly one named interactive session for the attached session's process, its name does not identify it uniquely in its directory, or the candidate rosters do not identify exactly one slot. The candidates are the full name as a slot of the pool of that directory, and, at each dot in the name, the text after the dot as a slot of the pool of the dispatcher session the desktop app started there whose session name is the text before the dot.
- **A roster needed to distinguish candidate pools is unreadable**: `task_report` follows the [pool’s roster failure rule](claude-session-pool.md#failure-modes-and-boundaries); no task is settled and no notice is written.
- **A conversation that declared `task_report` resumes as a dispatcher session**: its model requests keep the definition, but the server does not offer the tool; a call is refused and changes no board (measured on Claude Code 2.1.327; its mod API documents that the declaration lasts until compaction, not measured).
- **Two writers change the board at the same moment** (two task reports, or a report and a call of the dispatcher session): one change waits for the other's transaction; both are applied, or one is refused under task-board::REQ-005. Neither is lost without an error.
- **A pool tool acts on a slot that holds a task** (task-board::REQ-002/AC-01, task-board::REQ-007/AC-02): while it takes its step, another board change waits and may be refused under task-board::REQ-005. If the pool tool itself cannot get the board within that wait, it refuses before its step and does nothing.
- **A report arrives for a dispatch that the dispatcher session ended a moment before** (by `task_status` or a pool tool): refused under task-board::US-003/AC-02; the task keeps the status the dispatcher session gave it.
- **The worker session reports, then the dispatcher session dispatches the task again to the same slot**: the earlier report stays on the task as its previous report; only a report naming the new dispatch ID counts for the new dispatch.
- **A task that others depend on is reopened** (task-board::US-004/AC-03) while a dependent is `dispatched`: the dependent's dispatch stays in force.
- **A reported task left its slot under an earlier version of the plugin**, which recorded no `left_at` ("Board file"): the slot, or a later one of its name, counts as holding the task where the task's records allow it ("Task status and records").
- **A task title or description, report summary, or gate question, option or answer contains an unpaired UTF-16 surrogate**: the tool refuses it without changing the board.
- **The board's file is missing**: `board` shows an empty board without creating a file. The first successful `task_create` creates the board with its first task. A refused `task_create` does not create a board file. `task_update`, `task_status`, `task_dispatch`, `gate_put` and `gate_answer` refuse an unknown task.
- **An existing board file is unusable**: if the file cannot be opened, is not a regular SQLite file, or has a different journal mode or `user_version` from the one specified under [Board file](#board-file), any task tool that accesses it refuses, names the file and leaves it unchanged. This also applies to an existing empty database with `user_version` 0 and to a file that violates [Task status and records](#task-status-and-records).
- **A pool tool acts on a slot while the board's file is unusable in one of those ways**: `clear`, `recycle`, `open`, `close` or `release` proceeds as it would with no board, including its normal confirmation and cleanup. Its error gives the pool operation’s result, any failure of that operation, and the board’s reason why a dispatch on the slot could not be ended. The board file is left unchanged.
- **The session listing identifies the reporting slot’s session but gives no valid session ID**: the report is accepted and a notice is written with `sessionId` set to null.
- **The server cannot remove earlier notices after committing a change under task-board::REQ-003/AC-02**: the change stands. The tool finishes its normal follow-up and returns an error with its full result, the removal failure and any other follow-up failure. It warns that an earlier task report may still be reported. The next such change to the task retries removal.
- **Claude Code takes the report but the mod cannot save `reported.json`, or its process ends before saving it**: this is the exception to task-board::US-006/AC-03. The mod records notices only after the prompt is taken. While running it remembers them and retries the write on later reads without repeating them or withholding new reports. A reload or restart before the write succeeds can repeat those notices rather than lose the report.
- **The notices cannot be listed or read by the mod**: nothing is reported, and the board still holds the reports; the dispatcher session reads them with `board`.
- **The mod does not run in the dispatcher session**: no task report is reported (ADR-0011).

## Implementation Decisions

### Status changes

Each trigger is the condition in the cited rule. For the board’s columns, see [session-workspace-task-board::US-005/AC-03](session-workspace-task-board.md).

| From | Trigger | To |
|---|---|---|
| New task, `pending` or `ready` | task-board::US-001/AC-01, task-board::US-001/AC-03 | `pending` or `ready` |
| `pending` | task-board::US-004/AC-02 | `ready` |
| `ready` | task-board::US-004/AC-03 | `pending` |
| `ready`, `awaiting_acceptance` or `failed` | task-board::US-002/AC-01 | `dispatched` |
| `dispatched` | task-board::US-003/AC-01 | `awaiting_acceptance` or `failed` |
| `dispatched` | task-board::REQ-002/AC-01 | `pending` or `ready` |
| Any status except `gated` | task-board::US-004/AC-01, task-board::US-004/AC-04 | `completed`, `failed`, `pending` or `ready` |
| `pending`, `ready`, `awaiting_acceptance` or `failed` | task-board::US-005/AC-01 | `gated` |
| `gated` | task-board::US-005/AC-03 | `pending` or `ready` |

### Tools

Task numbers and dependency numbers are positive integers. A dispatch ID is 12 lowercase hexadecimal digits, unique on the board. Slot names follow [claude-session-pool::CON-003/AC-01](claude-session-pool.md). Every result is text.

### Board file

- One file per pool: `~/.claude-session-pool/pool-boards/<key>.sqlite` for a pool of a dispatcher session the start-up command started, and `~/.claude-session-pool/group-boards/<key>.sqlite` for one the desktop app started, `<key>` being the key of the pool's roster ([claude-session-pool](claude-session-pool.md), "Roster file"; [session-workspace](session-workspace.md), "A dispatcher's roster").
- A SQLite database in WAL mode with `user_version` 1. The lock wait follows task-board::REQ-005.
- A file that an earlier version of the plugin created lacks the columns `session_id`, `left_at` and `status_set_at` below. A server adds them with its first change to the file; until then a reader takes them as null.

> Pending: the task board records the conversations of dispatches and reports, when a reported task leaves its slot and when `task_status` sets one.

| Table | Column | Type | Meaning |
|---|---|---|---|
| `board` | `directory` | text | The pool directory, as in the roster; one row. |
| `board` | `dispatcher` | text or null | The dispatcher's session name for a pool the desktop app started. |
| `board` | `next_number` | integer | The number the next task gets. |
| `tasks` | `number` | integer, key | The task's number. |
| `tasks` | `title`, `description` | text; text or null | |
| `tasks` | `tier` | `light`, `standard`, `core` or null | |
| `tasks` | `status` | one of the seven statuses | |
| `tasks` | `created_at` | text | ISO 8601 in UTC. |
| `dependencies` | `task`, `depends_on` | integers | One row per dependency; both name tasks of the board. |
| `dispatches` | `id` | text, key | The dispatch ID. |
| `dispatches` | `task`, `slot`, `dispatched_at` | integer, text, text | `task` names a task on this board. |
| `dispatches` | `ended_at`, `ended_by` | text or null | When and how it ended: `report`, `status`, `dispatch`, `clear`, `recycle`, `close` or `release`; null while in force. `open` writes `recycle`. Readers accept `dispatch` in existing files. No tool writes that value. |
| `dispatches` | `session_id` | text or null | The conversation the dispatch gave its task ([task-conversation](task-conversation.md)), by its session ID ([Session IDs](claude-session-pool-startup.md#implementation-decisions)); null where the session listing gave none, or an earlier version of the plugin wrote the row. |
| `dispatches` | `left_at` | text or null | When the task left the slot after the report that ended the dispatch (task-board::REQ-007/AC-02); null otherwise. |
| `reports` | `dispatch` | text, key | The dispatch it ended. |
| `reports` | `outcome`, `summary`, `reported_at` | text | |
| `reports` | `session_id` | text or null | The conversation that gave the report, as in `dispatches`. |
| `reports` | `status_set_at` | text or null | When `task_status` first set the task's status while this report was the task's latest ([task-conversation::US-002/AC-01](task-conversation.md)); null while it has not, or where an earlier version of the plugin did. |
| `gates` | `id` | integer, key | |
| `gates` | `task`, `question`, `options`, `put_at` | integer, text, JSON list or null, text | `task` names a task on this board. |
| `gates` | `answer`, `answered_at` | text or null | Null while unanswered. |

For task-board::US-001/AC-04, a task’s latest report is the last one written: the report for that task with the greatest `reports.rowid`, regardless of `reported_at`.

A dispatch is in force while `ended_at` is null; a task has at most one. A row whose values are outside these forms makes the file one that cannot be read under "Failure modes and boundaries".

#### Task status and records

A task is `dispatched` if and only if it has a dispatch in force. It is `gated` if and only if it has an unanswered gate. A task that is `awaiting_acceptance` must have a report; `failed` does not require one.

Which task a slot holds (task-board::REQ-007) is read from the records. A slot's latest dispatch, and a task's, is the last one written: the one with the greatest `dispatches.rowid`. A slot whose latest dispatch is in force holds its task. One whose latest dispatch ended by its report holds the task while `left_at` of that dispatch is null, that dispatch is also the task's latest and the task is `awaiting_acceptance` or `gated`, is `failed` and the `outcome` of that dispatch's report is `failed`, or is `ready` or `pending` and one of its gates has an `answered_at` later than the `reported_at` of that report. Any other slot holds none.

### Notices

- At every start of the dispatcher session, the start after a `/clear` included, the mod has Claude Code watch the pool's notices directory, as it has it watch the directory of the clear orders ([claude-session-pool](claude-session-pool.md), "Clear orders and the mod's part in `clear`").
- A notice is the file `<board file's directory>/<key>.notices/<dispatch ID>.json`: a JSON object with `version` (the number `1`), `task`, `title`, `slot`, `sessionId` (required; the reporting session’s listed ID in the form specified under [Session IDs](claude-session-pool-startup.md#implementation-decisions), or null), `outcome`, `summary` and `reportedAt` (ISO 8601 in UTC). It is replaced atomically.
- The mod records the dispatch IDs of the notices it has reported in `<key>.notices/reported.json`, a JSON object with `version` (the number `1`) and `dispatches`, a list of dispatch IDs; it drops an ID whose notice no longer exists. A notice not in this form is not reported, and a record not in this form counts as empty.

### Board messages

- The desktop app gives the sessions of the dispatchers it starts, and the plugin's server gives the worker sessions it opens for them, the path of the app's board socket in the environment variable `CLAUDE_SESSION_POOL_BOARD_SOCKET`. Its address is defined in [session-workspace-task-board](session-workspace-task-board.md), "The board socket".
- A message is one line of JSON followed by a line feed: an object with `version` (the number `1`) and `board`, the `<key>` of the board file under `group-boards/`. The server closes the connection after the line. A line not in this form is ignored by the app.

### Text of a report

- First line: `Report of the task board, written by the cc-session-pool plugin. It is not a message from the user. Task reports received:`
- One line per notice, in the order of `reportedAt`: `- #<task> <title>: <slot> reported it <done | failed>: <summary>`, with the line breaks of the title and the summary replaced by spaces.
- Last line: `Each of these is reported once. Accept, send back or settle the tasks with the task tools.`

## Out of Scope

- **Archiving or removing tasks**: task-board::REQ-001.
- **Dispatching by the server**: the server never chooses a slot or dispatches on its own (ADR-0010).
- **Retries with a limit, answering a worker session's permission prompts, other agents, worktrees made by the server, other machines, messages to groups of slots** (ADR-0010).
- **Reading a ticket file**: a task names a ticket only in its description; its dependencies are entered by the dispatcher session.
- **Editing the board in the desktop app**: [session-workspace-task-board::US-005/AC-06](session-workspace-task-board.md).
