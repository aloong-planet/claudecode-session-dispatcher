# ADR-0005: App-managed sessions run in a tmux server of the desktop app's own

- Status: Accepted (2026-12-03)

## Context

The desktop workspace shows and drives interactive Claude Code sessions inside its own window, and those sessions must keep running when the app closes ([session-workspace::US-003/AC-01](../specs/session-workspace.md)). The Terminal.app pool of [ADR-0001](0001-interactive-terminal-worker-sessions.md) must stay untouched ([session-workspace::CON-002](../specs/session-workspace.md)), and the owner chose local tmux to host app-managed sessions.

## Options

1. **One tmux server that only the app starts and configures, reached under a socket name of its own, with the owner's tmux configuration not read; the window shows the selected session through one tmux client of the app.**
2. The owner's default tmux server (not recorded; the usual alternative). Ruled out: the app's sessions would mix with the owner's own, and the owner's configuration, such as a prefix key or a status line, would change what the app's terminal shows and receives.
3. Terminal.app windows, as for the pool of ADR-0001 (not recorded). Ruled out by the requirement that the terminal is inside the app's window.
4. A session host of the app's own, written in Rust, that owns the pseudo-terminals without tmux. Ruled out: it would keep sessions alive and reattach to them as tmux does, but the app would then carry the pseudo-terminals, reattaching, screen restore and the host's upgrades itself.

## Decision

We adopt option 1: app-managed sessions run in one tmux server under the socket name `session-dispatcher`, which the app starts when it first needs it and configures by itself, and the window shows the selected session by switching a single tmux client between sessions.

## Consequences

- Positive: app-managed sessions keep running when the app quits or crashes, and the app finds them again in the same server.
- Positive: the owner's own tmux sessions and configuration are neither read nor changed, and `tmux -L session-dispatcher attach` in a Terminal window reaches the app's sessions without the app.
- Negative: tmux is a dependency the Mac may lack; while it is missing no session can start ([session-workspace-creation::US-001/AC-02](../specs/session-workspace-creation.md)).
- Negative: the server does not outlive a host restart, so after one the sessions come back only from the saved workspace ([session-workspace::US-003/AC-02](../specs/session-workspace.md)); a session host of the app's own shares this.
- Negative: anyone who stops that server, for example with `tmux -L session-dispatcher kill-server`, ends every app-managed session at once, and the app then shows them gone.
- Neutral: the window shows one session at a time; a second session on screen would need a second tmux client.

## Sources

- [session-workspace::CON-001/AC-01](../specs/session-workspace.md): the app hosts app-managed interactive sessions in local tmux.
- The owner's choice of 2026-12-03 between local tmux and a session host of the app's own, on the costs named in option 4.
