# ADR-0010: A pool keeps a task board whose tasks are dispatched by the dispatcher session, settled by task reports and completed only on acceptance

- Status: Accepted (2026-12-07)

## Context

A dispatcher session needs its dependencies and acceptance decisions to survive compaction and clearing, and the server cannot read the cross-session messages through which workers can send results. A ticket is unblocked only when the changes of the tickets it is blocked by are in the default branch ([issue tracker](../agents/issue-tracker.md)), and the server does not know whether a pull request is merged ([claude-session-pool](../specs/claude-session-pool.md), "Out of Scope"). Every session that loads the plugin has the server ([claude-session-pool-plugin::CON-001](../specs/claude-session-pool-plugin.md)), so a worker session can be given a tool.

## Options

1. **One task board per pool, which the plugin's server keeps and only the plugin's servers write: the dispatcher session creates tasks with their dependencies, dispatches a ready task to a slot of its choice, and puts and answers decision gates; the worker session settles its dispatch with a task report, which the server accepts only from the dispatched slot for the dispatch in force; a successful report leaves the task awaiting acceptance, and the task is completed, unblocking the tasks that depend on it, only when the dispatcher session accepts it.**
2. A successful task report completes the task and unblocks its dependents at once. A dependent could start before the changes it builds on are in the default branch.
3. The server dispatches ready tasks to idle slots by itself. It would pass over the dispatcher session's choice to clear or compact a slot before giving it work.
4. Only the dispatcher session changes a task's status, from the messages it reads. The board would be right only as long as the dispatcher session remembers to change it, which a compaction can make it forget.
5. Several groups of tasks, one per goal, in one pool. A dispatcher session works towards one goal at a time.
6. The server creates tasks from the ticket files and their `Blocked by` lines. Those lines are not written in one form, and a task need not be a ticket.
7. The desktop app answers gates or edits tasks on its board. A writer in the app's Rust side would share the store with the Node servers; the board is read-only.
8. Retries with a limit on failed starts, answering a worker session's permission prompts, agents other than Claude Code, worktrees made by the server, other machines and messages to groups of slots. These operations fall outside a pool of interactive Claude Code sessions on one Mac.

## Decision

We adopt option 1. A slot’s lifecycle affects its dispatch under [task-board::REQ-002](../specs/task-board.md).

## Consequences

- Positive: what is done, blocked and in progress outlives the dispatcher session's compactions and clears, and the owner can see it on the app's board.
- Positive: a report from a slot that no longer holds the task, or from an earlier dispatch of it, cannot settle the task.
- Negative: a task whose work is merged stays awaiting acceptance until the dispatcher session accepts it, and its dependents wait with it; nothing accepts it in the dispatcher session's place.
- Negative: a worker session that does not load the plugin cannot give a task report, and its task is settled only by the dispatcher session's hand.
- Negative: a ticket's dependencies are entered again on its task, and the two can differ; nothing compares them.
- Negative: a task whose slot’s session has ended can remain dispatched indefinitely. Restoring the slot lets its session report, and the dispatcher can settle the task by hand.
- Neutral: the meaning of a worker’s reported outcome is independent of the dispatcher’s acceptance decision ([task-board::US-003/AC-03](../specs/task-board.md)).

## Sources

- The owner's choices of 2026-12-06 among options put with their costs, and of 2026-12-07 on recording them.
- [Issue tracker](../agents/issue-tracker.md), "Conventions": when a ticket is unblocked.
