# ADR-0011: Task reports reach the dispatcher session through notices that the plugin's mod is told of, not through Claude Code channels

- Status: Accepted (2026-12-07)

## Context

A task report is given in a worker session, and the dispatcher session must learn of it while it is idle, without the owner typing anything. A process of the plugin cannot start a turn in another session by itself; in its own session the mod can submit a prompt when no turn runs ([claude-session-pool-plugin::REQ-005](../specs/claude-session-pool-plugin.md)). The owner wants no model request while nothing has changed, and few reports.

## Options

1. **The server that accepts a task report leaves a notice of it, a JSON file beside the board. Claude Code tells the mod in the dispatcher session when a notice is written, and the pool monitor’s look also reads the notices for the batched report in [task-board::US-006/AC-01](../specs/task-board.md).**
2. Claude Code channels would let the dispatcher session’s server push each report into the session once channels accept this plugin without a development flag. During the research preview only allowlisted plugins register, ours would need `--dangerously-load-development-channels` with a confirmation at every start, also in the app's tmux sessions, and a push that is not registered is dropped without an error.
3. The worker session sends the dispatcher session a cross-session message after its task report. Whether it is sent depends on the model.
4. Options 1 and 3 together. The dispatcher session would be told of one report twice.
5. The mod reads the notices on a timer of about 10 seconds. It wakes the mod even when no notice arrives.

## Decision

We adopt option 1. A change that the dispatcher session makes itself, such as accepting a task, which may make others ready, or putting or answering a gate, is not reported.

## Consequences

- Positive: noticing a report costs no model request and requires no recurring timer; a turn starts only when there are task reports to tell.
- Positive: it relies neither on a preview feature nor on a model remembering to send a message.
- Negative: delivery waits for the mod to find the notice, for its batching interval, and for a running turn to end ([task-board::US-006](../specs/task-board.md)).
- Negative: where the mod does not run in the dispatcher session, no task report is reported, and the dispatcher session learns of them only by reading the board.
- Negative: the mod cannot open the board's SQLite database ([ADR-0012](0012-the-task-board-is-a-sqlite-database.md)), so the notices, not the board, are what it reads; a notice that is never written leaves a report unreported, while the board still holds it.
- Negative: relies on Claude Code telling a mod of changes under a path its `SessionStart` hook named (measured on Claude Code 2.1.327, not documented). After a reload, until the next session start, the mod can find a new notice only at its next look.
- Neutral: the pool monitor keeps its interval. The batching interval starts only when the mod finds an unreported notice ([task-board::US-006/AC-01](../specs/task-board.md)).

## Sources

- The owner's choices of 2026-12-07 among options put with their costs.
- Claude Code documentation, [Channels](https://code.claude.com/docs/en/channels) ("Research preview") and [Channels reference](https://code.claude.com/docs/en/channels-reference) ("Package as a plugin", "Notification format"): the allowlist, the development flag and its confirmation, and events dropped without an error.
