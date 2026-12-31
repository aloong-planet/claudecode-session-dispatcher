# ADR-0014: The desktop app learns of task board changes through a queue of its own, fed over a local socket by the plugin's servers

- Status: Accepted (2026-12-07)

## Context

The desktop app shows what is on the task boards of the dispatchers it lists, and needs timely updates. The plugin's Node servers write the board, a SQLite database ([ADR-0012](0012-the-task-board-is-a-sqlite-database.md)), and the app may be closed while they do. The owner wants the app told of changes, without it reading the board on a timer or watching the board's files.

## Options

1. **The app's Rust side listens on a local Unix socket, and after a server commits a change to the board of a dispatcher the app started, the server sends it one line naming that board; the app queues the messages, reads a named board once for those queued for it, and plays the board's changes in the order it reads them. A server that cannot reach the socket sends nothing and goes on, and the app reads a board whenever it starts to show it.**
2. The app reads the board on a timer of about 2 seconds. It polls.
3. The app watches the board's database files through macOS file-system events. It relies on file watching.
4. Signals through the app's tmux server (`tmux wait-for`). They say only that something changed, and how they behave with no one waiting was not verified.
5. A NATS server beside the app. It is a separate server to install and keep running, not part of the app.

## Decision

We adopt option 1. A message carries no task data: the board is the only source of what changed.

## Consequences

- Positive: a listening app can learn of a commit without polling or watching files.
- Positive: a lost message loses no data, since the app reads the board itself.
- Negative: a message lost while the app lists the dispatcher, as one sent while the app's socket is not yet listening, leaves what the window shows of its board stale until the next message for it or until the owner opens the board, on its own or in the topology of its project.
- Negative: the servers learn the socket's path from an environment variable that the app sets for the dispatchers it starts and the plugin's server for their workers; any other session sends nothing, which suits a board the app does not show.
- Negative: any process of the owner's user can connect and send a line; a line only makes the app read a board, so the worst it does is cause extra reads.
- Neutral: the sessions of dispatchers started by the start-up command neither have nor use the socket.

## Sources

- The owner's choices of 2026-12-07 among options put with their costs.
- NATS documentation, [What is NATS?](https://docs.nats.io/nats-concepts/what-is-nats): "Applications connect to a NATS server and exchange messages by subject".
