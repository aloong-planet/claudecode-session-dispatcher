# ADR-0012: A task board is a SQLite database that the plugin's servers change in transactions through Node's built-in module

- Status: Accepted (2026-12-07)

## Context

The dispatcher session's server and the server of every worker session write a pool's task board, several processes at once, and a task report lost between two writes would leave a task dispatched for good. The plugin keeps two of its own calls apart only within one process, and has no lock across processes. The desktop app reads the board and writes none of it ([ADR-0010](0010-a-pools-task-board-and-completion-on-acceptance.md)).

## Options

1. **A SQLite database for each task board, which the plugin's Node servers open through Node's built-in `node:sqlite` and change only within transactions, waiting for a lock a set time before refusing, and which the desktop app opens read-only.**
2. Only the dispatcher session's server writes the board, as a JSON file, and each worker session's server leaves a file for its task report, which that server folds in. Rejected by the owner on 2026-12-07: each report is checked once when it is left and again when it is folded in, and the folding is logic of its own.
3. A JSON file that every writer changes under a lock file shared across processes. Rejected by the owner on 2026-12-07: the plugin has no such lock, and one left by a process that ended while holding it would have to be found and removed.

## Decision

We adopt option 1. The plugin's other state stays in its JSON files.

## Consequences

- Positive: two task reports, or a report and a call of the dispatcher session, given at the same moment are both applied or one is refused with an error; none is lost without a word.
- Negative: `node:sqlite` is experimental in Node 22, which runs it without a flag from v22.13.0; the plugin runs on the `node` of the session's `PATH`, so a later Node can change the module under it. Mitigation: none beyond the plugin's stated Node range ([claude-session-pool-plugin::CON-002](../specs/claude-session-pool-plugin.md)).
- Negative: the desktop app needs a SQLite reader on its Rust side, a dependency it did not have.
- Negative: the board is a binary file; reading it by hand needs a SQLite client.
- Neutral: a change refused because the lock was held past the wait is reported to the caller as a failure, like the pool's other refusals.

## Sources

- The owner's choice of 2026-12-07 among options put with their costs.
- Node.js v22.18.0 documentation: `doc/api/cli.md`, "`--no-experimental-sqlite`" ("SQLite is unflagged but still experimental", v22.13.0); `doc/api/sqlite.md`, "Stability: 1.1 - Active development", and "Class: `DatabaseSync`" (the `timeout` option from v22.16.0, `readOnly`).
- Loaded with `require('node:sqlite')` on Node v26.13.0 without a flag (2026-12-07).
