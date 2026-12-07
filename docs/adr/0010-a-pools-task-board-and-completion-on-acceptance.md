# ADR-0010: A pool keeps a task board whose tasks are dispatched by the dispatcher session, settled by task reports and completed only on acceptance

- Status: Accepted (2026-12-07)

## Context

A dispatcher session holds which tickets are done, which wait on which and which a slot is working on only in its conversation, which a compaction or a clear shortens, and a worker session's result reaches it as a cross-session message that the server cannot read. A ticket is unblocked only when the changes of the tickets it is blocked by are in the default branch ([issue tracker](../agents/issue-tracker.md)), and the server does not know whether a pull request is merged ([claude-session-pool](../specs/claude-session-pool.md), "Out of Scope"). Every session that loads the plugin has the server ([claude-session-pool-plugin::CON-001](../specs/claude-session-pool-plugin.md)), so a worker session can be given a tool.

## Options

1. **One task board per pool, which the plugin's server keeps and only the plugin's servers write: the dispatcher session creates tasks with their dependencies, dispatches a ready task to a slot of its choice, and puts and answers decision gates; the worker session settles its dispatch with a task report, which the server accepts only from the dispatched slot for the dispatch in force; a successful report leaves the task awaiting acceptance, and the task is completed, unblocking the tasks that depend on it, only when the dispatcher session accepts it.**
2. A successful task report completes the task and unblocks its dependents at once. Rejected by the owner on 2026-12-06: a dependent could start before the changes it builds on are in the default branch.
3. The server dispatches ready tasks to idle slots by itself. Rejected by the owner on 2026-12-06: it would pass over the dispatcher session's choice to clear or compact a slot before giving it work.
4. Only the dispatcher session changes a task's status, from the messages it reads. Rejected by the owner on 2026-12-06: the board would be right only as long as the dispatcher session remembers to change it, which a compaction can make it forget.
5. Several groups of tasks, one per goal, in one pool. Rejected by the owner on 2026-12-06: a dispatcher session works towards one goal at a time.
6. The server creates tasks from the ticket files and their `Blocked by` lines. Rejected by the owner on 2026-12-06: those lines are not written in one form, and a task need not be a ticket.
7. The desktop app answers gates or edits tasks on its board. Rejected by the owner on 2026-12-06: a writer in the app's Rust side would share the store with the Node servers; the board is read-only.
8. Retries with a limit on failed starts, answering a worker session's permission prompts, agents other than Claude Code, worktrees made by the server, other machines and messages to groups of slots. Left out by the owner on 2026-12-06 as not needed for a pool of interactive Claude Code sessions on one Mac.

## Decision

We adopt option 1. When the dispatcher session itself clears, recycles or closes a slot whose dispatch is in force, the dispatch ends and its task is ready again; when the slot's session ends on its own, the task stays dispatched until the dispatcher session restores the slot or changes the task.

## Consequences

- Positive: what is done, blocked and in progress outlives the dispatcher session's compactions and clears, and the owner can see it on the app's board.
- Positive: a report from a slot that no longer holds the task, or from an earlier dispatch of it, cannot settle the task.
- Negative: a task whose work is merged stays awaiting acceptance until the dispatcher session accepts it, and its dependents wait with it; nothing accepts it in the dispatcher session's place.
- Negative: a worker session that does not load the plugin cannot give a task report, and its task is settled only by the dispatcher session's hand.
- Negative: a ticket's dependencies are entered again on its task, and the two can differ; nothing compares them.
- Negative: a task whose slot's session has ended stays dispatched, and is moved only when the dispatcher session restores the slot or changes the task.
- Neutral: a failed task report means only that the worker session could not finish; finished work whose checks found problems is reported as a success with the problems in its summary.

## Sources

- The owner's choices of 2026-12-06 among options put with their costs, and of 2026-12-07 on recording them.
- [Issue tracker](../agents/issue-tracker.md), "Conventions": when a ticket is unblocked.
