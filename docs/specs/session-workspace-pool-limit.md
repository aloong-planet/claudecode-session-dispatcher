# Pool worker limit

> Related: [ADR-0009 — The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore](../adr/0009-the-app-saves-its-workspace-and-restores-groups-through-the-plugin.md).

## Problem Statement

A dispatcher the app started opens as many worker sessions as it decides to, with nothing to bound them. Each worker is a whole Claude Code session holding the Mac's resources and the owner's usage, and the owner has no say in how many there are.

## Solution

Each pool of a dispatcher the app started has a worker limit. The owner sets it when creating the dispatcher and changes it later in the task board drawer, or tells the dispatcher to change it. The dispatcher opens workers as before, up to the limit. Lowering the limit closes the workers that are not working beyond it.

## User Stories

### session-workspace-pool-limit::US-001 Set a new pool's limit

As the owner, I choose how many workers a new dispatcher may have when I create it.

- session-workspace-pool-limit::US-001/AC-01: With 会话池 chosen, the creation card ([session-workspace-creation::US-006/AC-03](session-workspace-creation.md)) has, after the name field, the field worker 上限: the value chosen and a slider from 1 to 10, prefilled 4. With 普通会话 the field is not shown. Changing the kind keeps the value chosen.
- session-workspace-pool-limit::US-001/AC-02: Starting the dispatcher writes its limit file (session-workspace-pool-limit::REQ-003) with the value chosen before the dispatcher's session starts. When the file cannot be written, the dispatcher is not started and the card shows the reason ([session-workspace-creation::US-001/AC-07](session-workspace-creation.md)).

### session-workspace-pool-limit::US-002 Change a pool's limit in the task board drawer

As the owner, I see a running pool's workers against its limit and change the limit, so that it opens more or keeps fewer.

- session-workspace-pool-limit::US-002/AC-01: The task board drawer's header ([session-workspace-task-board::US-005/AC-02](session-workspace-task-board.md)) shows, on the title's row after the completion and before the dispatcher's state, 「worker a/b」 in the completion's muted text with a/b in bold ink: a is the pool's workers, every slot on its roster with a hibernated one counted, and b the limit in force. It is shown whatever the board's read found, also while the dispatcher is offline or hibernated.
- session-workspace-pool-limit::US-002/AC-02: In a narrow window, 「worker a/b」 stays on the title's row while it fits there with the title and the state, once the completion has taken its own line. When it does not fit, it goes to the right end of the completion's line if it fits there beside the completion with its bar at its shortest, or else to a line of its own under the completion, starting under the title; on a board without the completion it takes the line under the title. The title and the state keep their place in every case.
- session-workspace-pool-limit::US-002/AC-03: 「worker a/b」 is a button. Under the pointer it has the UI kit's accent ground, and while its editor is open the same ground with a ring inside it. It opens, in the UI kit's pop-up box 6 px under it with its right edge under the figure's, an editor with: 上限 and the value chosen; a slider from 1 to 10 with the numbers under it, starting at b; a line naming the slider's two marks; the line of session-workspace-pool-limit::US-002/AC-05; 取消 and 确认. The editor stays inside the window and is placed again when the window is resized.
- session-workspace-pool-limit::US-002/AC-04: The slider cannot go below the floor, the number of the pool's working workers (session-workspace-pool-limit::REQ-002) and never below 1, whether it is dragged, pressed on the track or moved with the keys. An amber bar crosses the track at the floor, drawn over the thumb when the thumb stops there, and a small triangle under the track points at a. The line naming them reads 「n 个在干活，上限不能更低」, n being the working workers, or 「上限最少为 1」 when none works, then 「现有 a 个 worker」.
- session-workspace-pool-limit::US-002/AC-05: While the value changes, a line under the slider says what 确认 would do: 「改为 n 会关闭 <workers>」 when it closes workers, naming them by slot name in the order they close (session-workspace-pool-limit::REQ-002/AC-02), separated by 、; 「改为 n，不会关闭 worker」 when it closes none; 「上限仍为 n，没有改动」 while the value is b. 确认 is unavailable while the value is b.
- session-workspace-pool-limit::US-002/AC-06: Every change, up or down, takes effect only on 确认, which applies the limit as session-workspace-pool-limit::REQ-002 states and closes the editor. 取消, Escape and a press outside the figure and its editor discard the change and close the editor; Escape leaves the drawer open. Until 确认, the figure shows b.
- session-workspace-pool-limit::US-002/AC-07: Opening the editor puts the keyboard focus on the slider. ← and ↓ lower the value by one, → and ↑ raise it, Home goes to the floor and End to 10; Return confirms when 确认 is available. Closing the editor returns the focus to the figure.
- session-workspace-pool-limit::US-002/AC-08: When applying the limit closes workers that do not close (session-workspace-pool-limit::REQ-002/AC-04), the editor stays open showing 「已改为 n，未能关闭 <workers>：<reason>」 for each such worker, <reason> being the error's own text, and the figure shows the new limit.

### session-workspace-pool-limit::US-003 Have the dispatcher change its limit

As the owner, I tell the dispatcher session to change its pool's limit, so that I need not open the app.

- session-workspace-pool-limit::US-003/AC-01: A dispatcher session the app started has the tool `worker_limit`. Without arguments it returns the pool's workers, its limit and its working workers. With `limit`, an integer from 1 to 10, it applies that limit as session-workspace-pool-limit::REQ-002 states and returns the new limit, the workers it closed, and each worker it could not close with the reason.
- session-workspace-pool-limit::US-003/AC-02: `worker_limit` refuses, and changes nothing, a `limit` that is not an integer from 1 to 10, and one below the pool's working workers; the refusal states the bounds and the working workers by slot name.
- session-workspace-pool-limit::US-003/AC-03: The server's instructions to a dispatcher session the app started say that its pool has a worker limit, that `open` and `init` stop at it, and that it calls `worker_limit` with `limit` only when the owner asks for a change.
- session-workspace-pool-limit::US-003/AC-04: `status` states the pool's limit beside its slots.

## Functional Requirements

### session-workspace-pool-limit::REQ-001 The limit bounds the pool's workers

- session-workspace-pool-limit::REQ-001/AC-01: In the pool of a dispatcher the app started, `open` of a name that is not yet a slot refuses, opens nothing and leaves the roster unchanged while the pool's workers are as many as its limit or more; the error says 池已满（上限 N）, N being the limit. A hibernated slot counts as a worker.
- session-workspace-pool-limit::REQ-001/AC-02: `init` opens its names in order while the pool has room and refuses each name after that as session-workspace-pool-limit::REQ-001/AC-01 states, stating the outcome for every name ([claude-session-pool::US-001/AC-04](claude-session-pool.md)).
- session-workspace-pool-limit::REQ-001/AC-03: `restore`, `recycle`, `clear` and a dispatch that brings back a hibernated worker ([session-workspace-idle-stop::US-004](session-workspace-idle-stop.md)) add no slot and are not bounded by the limit.
- session-workspace-pool-limit::REQ-001/AC-04: The pools of the Terminal.app pool have no limit.

### session-workspace-pool-limit::REQ-002 Applying a limit

- session-workspace-pool-limit::REQ-002/AC-01: A worker is working while its slot holds a task ([task-board::REQ-007](task-board.md)), whether its session runs or not. A limit below the working workers, or outside 1 to 10, is never applied.
- session-workspace-pool-limit::REQ-002/AC-02: Applying a limit below the pool's workers closes at once as many of the workers that are not working as the pool has beyond the limit, in this order: the slots whose names end in digits, highest number first, then the others, the latest added to the roster first. Which workers work is judged at the moment of closing, not at the moment the change was asked for, and a working worker is never closed.
- session-workspace-pool-limit::REQ-002/AC-03: Closing a worker is `close` with `force` ([claude-session-pool::US-006](claude-session-pool.md)) for a slot whose session runs, and for a hibernated slot removing the slot from the roster and its hibernation mark ([session-workspace-idle-stop](session-workspace-idle-stop.md), "Hibernation mark"). A closed worker's row leaves the sidebar.
- session-workspace-pool-limit::REQ-002/AC-04: The limit is written before any worker is closed and stays in force when a worker does not close; such a worker stays on the roster. While the pool has more workers than its limit, session-workspace-pool-limit::REQ-001/AC-01 refuses every `open` of a new name.

### session-workspace-pool-limit::REQ-003 The limit file

- session-workspace-pool-limit::REQ-003/AC-01: A pool's limit is the value of its limit file ("Limit file"), read each time it is needed, so that a change made in the app or by `worker_limit` holds at once for the other.
- session-workspace-pool-limit::REQ-003/AC-02: When the app finds a dispatcher of its workspace without a limit file, as it starts or when it lists a new dispatcher, it applies the limit 5, or the pool's working workers when more, as session-workspace-pool-limit::REQ-002 states, closing the workers beyond it. Until the file exists, the server takes the limit to be that value.
- session-workspace-pool-limit::REQ-003/AC-03: A limit file that cannot be read, is not JSON, not a JSON object, has a `version` other than 1, or a `workerLimit` that is not an integer from 1 to 10 cannot be used. While it cannot be used, `open` of a new name and `init` refuse, stating the file and what is wrong with it; the drawer shows 「worker a/?」, and its editor starts at the floor; confirming a value there writes a new file and applies it. `worker_limit` with `limit` writes a new file too.

> Pending: the app and the plugin's server read which tasks the slots of a pool hold (task-board::REQ-007).

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| The dispatcher opens a worker, or a task is dispatched to a worker, while the owner's editor is open or between 确认 and the closing | session-workspace-pool-limit::REQ-002/AC-02: the choice is made at closing; a worker that became working is not closed, and the pool may then stay over its limit (session-workspace-pool-limit::REQ-002/AC-04) |
| The pool's task board cannot be read ([task-board](task-board.md), "Failure modes and boundaries") | Every worker of the pool counts as working, since nothing says which slots hold a task: no limit below the pool's workers is applied, and none is closed |
| A worker to close does not exit within the time `close` allows | session-workspace-pool-limit::REQ-002/AC-04, session-workspace-pool-limit::US-002/AC-08 |
| The limit file cannot be written when the owner confirms or `worker_limit` is called | Nothing is closed and the limit in force stays; the editor stays open with 「未能保存上限：<reason>」, `worker_limit` refuses with the reason |
| The limit file cannot be used | session-workspace-pool-limit::REQ-003/AC-03 |
| A pool made before the limit existed has more workers than 5 | session-workspace-pool-limit::REQ-003/AC-02 |
| The owner and `worker_limit` change the limit at the same time | The last limit written is in force; each closes by session-workspace-pool-limit::REQ-002/AC-02 at its own moment of closing |

## Implementation Decisions

- **Limit file.** `~/.claude-session-pool/group-limits/<key>.json`, `<key>` being the dispatcher's roster key ([session-workspace](session-workspace.md), "A dispatcher's roster"). The limit is kept in this file only, not in the roster.

  | Field | Type | Meaning |
  |---|---|---|
  | `version` | number | `1`. |
  | `workerLimit` | integer, 1 to 10 | The pool's worker limit. |

  Other fields are ignored. A file of another `version` cannot be used (session-workspace-pool-limit::REQ-003/AC-03).

## Out of Scope

- A limit on the Terminal.app pools: they have no place to set one and are not part of the workspace (session-workspace-pool-limit::REQ-001/AC-04).
- Starting workers when the limit is raised, or keeping a fixed number running: the dispatcher opens workers as its tasks need them, and a worker opened with nothing to do would only be hibernated.
