# ADR-0015: A keeper in the app's tmux server hibernates the app's idle sessions

- Status: Accepted (2026-12-12)

## Context

The app's dispatcher sessions, worker sessions and standalone sessions keep running in its tmux server, also while the app is closed ([ADR-0005](0005-app-managed-sessions-in-the-apps-own-tmux-server.md)), and the owner wants each one ended once it has stayed idle past a timeout, whether or not the app is open ([session-workspace-idle-stop](../specs/session-workspace-idle-stop.md)). A standalone session loads no plugin, and a dispatcher session may only be ended once none of its workers runs.

## Options

1. **A keeper: one Node process of the plugin the app ships, which the app starts in its tmux server outside every session, looks at all the app's sessions every 60 seconds, and marks and ends those that are due.**
2. Each session's mod ends its own session, a dispatcher's mod its workers and then itself, with standalone sessions made to load the plugin. Rejected by the owner on 2026-12-12: standalone sessions would gain the plugin's hooks and tools, and the judgement would be spread over every session.
3. The app's own process times and ends the sessions. Rejected by the owner on 2026-12-12: sessions would not be ended while the app is closed, when they stay idle longest.

## Decision

We adopt option 1, as [session-workspace-idle-stop](../specs/session-workspace-idle-stop.md) states its behaviour.

## Consequences

- Positive: sessions are hibernated while the app is closed, standalone sessions keep starting without the plugin, and one process judges every session, a dispatcher together with its workers.
- Negative: one more resident process; it does not outlive a host restart, and runs again only once the app is opened, as the app's sessions do (ADR-0005).
- Negative: a keeper started by an earlier version of the app keeps that version's judgement until the app replaces it.
- Negative: an owner who types into a session in the moment between the keeper's last check and the end of the session loses that input; the session's conversation is kept.
- Negative: relies on Claude Code writing no prompt or response into an idle session's transcript, compactions aside (observed on Claude Code 2.1.327, not documented); were it to write one, a session would never be due, so it would only stay running.
- Negative: relies on tmux's client activity advancing on a person's keystroke and not on output to the pane (measured on tmux 3.8, not documented); were it to stop advancing, a session the owner types into without submitting could be ended.
- Neutral: the keeper reads the plugin's state files, the app's records of when the owner saw each session last, and Claude Code's session listing, transcripts and files on the sessions' processes, and writes only the hibernation marks and, for [ADR-0009](0009-the-app-saves-its-workspace-and-restores-groups-through-the-plugin.md), which conversation each dispatcher and standalone session is in.

## Sources

- The owner's choices of 2026-12-12 among options put with their costs.
- Measured 2026-12-12 on the owner's Mac (Claude Code 2.1.327): idle app sessions whose transcripts were last modified 46 to 47 hours before.
- Measured 2026-12-13 on tmux 3.8: a client's `client_activity` advanced when the owner typed into it, and not on output to its pane or keys sent with `send-keys`.
