# ADR-0011: Task reports reach the dispatcher session through notices that the plugin's mod is told of, not through Claude Code channels

- Status: Accepted (2026-12-07)

## Context

A task report is given in a worker session, and the dispatcher session must learn of it while it is idle, without the owner typing anything. A process of the plugin cannot start a turn in another session by itself; in its own session the mod can submit a prompt when no turn runs ([claude-session-pool-plugin::REQ-005](../specs/claude-session-pool-plugin.md)). The owner wants no model request while nothing has changed, and few reports.

## Options

1. **The server that accepts a task report leaves a notice of it, a JSON file beside the board. Claude Code tells the mod in the dispatcher session when a notice is written, and the pool monitor's once-a-minute look also reads the notices; the mod reports only task reports, waiting 30 seconds after the first so that those that arrive meanwhile go into the same report.**
2. Claude Code channels: the dispatcher session's server pushes each task report into the session. Deferred by the owner on 2026-12-07, until channels accept this plugin without a development flag: during the research preview only allowlisted plugins register, ours would need `--dangerously-load-development-channels` with a confirmation at every start, also in the app's tmux sessions, and a push that is not registered is dropped without an error.
3. The worker session sends the dispatcher session a cross-session message after its task report. Rejected by the owner on 2026-12-07: whether it is sent depends on the model.
4. Options 1 and 3 together. Rejected by the owner on 2026-12-07: the dispatcher session would be told of one report twice.
5. The mod reads the notices on a timer of about 10 seconds. Rejected by the owner on 2026-12-07 in favour of being told of each notice as it is written, without a timer of its own.

## Decision

We adopt option 1. A change that the dispatcher session makes itself, such as accepting a task, which may make others ready, or putting or answering a gate, is not reported.

## Consequences

- Positive: noticing a report costs no model request and no timer; a turn starts only when there are task reports to tell.
- Positive: it relies neither on a preview feature nor on a model remembering to send a message.
- Negative: a task report reaches the dispatcher session about 30 seconds after it is given, and later while a turn runs there ([claude-session-pool-plugin::REQ-005/AC-02](../specs/claude-session-pool-plugin.md)).
- Negative: where the mod does not run in the dispatcher session, no task report is reported, and the dispatcher session learns of them only by reading the board.
- Negative: the mod cannot open the board's SQLite database ([ADR-0012](0012-the-task-board-is-a-sqlite-database.md)), so the notices, not the board, are what it reads; a notice that is never written leaves a report unreported, while the board still holds it.
- Negative: relies on Claude Code telling a mod of changes under a path its `SessionStart` hook named (measured on Claude Code 2.1.327, not documented). A mod loaded again is told of none until the session starts again; then a report waits for the next look, up to a minute more.
- Neutral: the pool monitor's look keeps its once-a-minute interval; reading the notices is added to it, and no other timer is added.

## Sources

- The owner's choices of 2026-12-07 among options put with their costs.
- Claude Code documentation, [Channels](https://code.claude.com/docs/en/channels) ("Research preview") and [Channels reference](https://code.claude.com/docs/en/channels-reference) ("Package as a plugin", "Notification format"): the allowlist, the development flag and its confirmation, and events dropped without an error.
