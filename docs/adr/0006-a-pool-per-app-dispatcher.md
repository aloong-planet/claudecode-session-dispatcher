# ADR-0006: A dispatcher the app started has a pool of its own, and its worker sessions answer to qualified session names

- Status: Accepted (2026-12-04)

## Context

The desktop app's dispatchers open their worker sessions in the app's tmux server, and two of them can run in one folder while each owns its workers ([session-workspace::REQ-002/AC-01](../specs/session-workspace.md)). The plugin's server keyed a pool by its directory and found a slot's session by the slot name alone, and the rosters of the Terminal.app pool must stay as they are ([session-workspace::CON-002](../specs/session-workspace.md)). The server and the mod learn only from their session's environment which kind of dispatcher session they serve.

## Options

1. **The app marks the dispatcher session as the start-up command does and names, in further environment variables, its session name and the app's tmux server; the server and the mod keep its roster and look record under `~/.claude-session-pool/groups/` and `group-states/`, keyed by its folder and session name, and its worker sessions answer to `<project>.<dispatcher>.<slot>`.**
2. Option 1 with these rosters in `pools/`, beside the Terminal.app pool's, under another key. Rejected by the owner on 2026-12-04: reading the Terminal pool's rosters would have to tell the two forms apart, and leaving them untouched would be harder to show.
3. Option 1 with the rosters in the app's own data folder, its path handed to the server and the mod. Rejected by the owner on 2026-12-04: they would trust a path from outside, and the plugin's state would lie in two places.
4. Option 1 keyed by the session name alone. Rejected with option 1's choice on 2026-12-04: a dispatcher started under an earlier one's name in another worktree of the project would get a roster of another folder.
5. Slot names as the worker sessions' names, as in the Terminal.app pool. Rejected by the owner on 2026-12-03: same-named slots of two dispatchers would answer to one name, and a cross-session message could reach the other group.

## Decision

We adopt option 1, as [session-workspace::REQ-002](../specs/session-workspace.md) and [claude-session-pool::REQ-010](../specs/claude-session-pool.md) state.

## Consequences

- Positive: two dispatchers in one folder never act on each other's slots, and same-named slots of two dispatchers answer to different session names.
- Positive: nothing under `pools/` is read or written for a dispatcher the app started.
- Negative: dotted project, dispatcher or slot names can make two groups' session names equal. The app and the server refuse a name that a live session answers to, but a message to a session that has ended can reach a later session of another group under that name ([session-workspace](../specs/session-workspace.md), "Failure modes and boundaries").
- Negative: a dispatcher started again under its name in another folder gets a new, empty roster; the file of the earlier one stays.
- Negative: like the start-up command's mark, the variables are trusted as found: a process of the same user that starts Claude Code with them gets a pool under that name.
- Neutral: the roster and look record of such a pool have the form of a pool's, with the dispatcher's session name added.

## Sources

- The owner's choices of 2026-12-03 (qualified session names) and 2026-12-04 (where the rosters lie), each made among options put with their costs.
- [session-workspace](../specs/session-workspace.md), "Implementation Decisions": the files' names and form.
