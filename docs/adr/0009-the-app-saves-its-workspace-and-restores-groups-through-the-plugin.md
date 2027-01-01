# ADR-0009: The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore

- Status: Accepted (2027-01-01)

## Context

After a host restart the app's tmux server is gone, and with it what the app learns from it: the projects, their names and the dispatchers and standalone sessions it started ([session-workspace::US-003/AC-02](../specs/session-workspace.md)). A restore must resume each ended dispatcher's conversation before its workers, and judge each worker slot as the pool's `restore` does, without sending the dispatcher work ([session-workspace::US-003/AC-06](../specs/session-workspace.md)). Claude Code keeps no record of which dispatchers the app started, but it writes a named session's name into each of its transcripts.

## Options

1. **The app keeps its projects, dispatchers and standalone sessions, with the conversation it last saw each dispatcher or standalone session hold, in `~/.claude-session-pool/workspace.json`; for either it resumes that one, unless the session went to another after the app had last looked, which the session name in its transcript shows; it brings back a group's workers by running, with Node, a command of the plugin it ships that performs the pool's `restore` for that group.**
2. The workspace file in the app's own data folder. Rejected by the owner on 2026-12-05: the app's state would lie in two folders.
3. The workspace written into the groups' roster files under `groups/`. Rejected by the owner on 2026-12-05: two writers of one file, and a change to the roster's form.
4. The app judging and restoring worker slots itself. Rejected by the owner on 2026-12-05: a second copy of the judgement, free to drift from the one the dispatcher's own `restore` uses.
5. The app asking the resumed dispatcher to call `restore`. Rejected by the owner on 2026-12-05: it sends the dispatcher work.
6. Only the conversation the app recorded. Rejected by the owner on 2026-12-05: it misses a conversation that changed while the app was closed.
7. Only the conversation whose transcript bears the session name. Rejected by the owner on 2026-12-05: it misses a conversation whose transcript bears no name.
8. The newest conversation that bears the session name, else the one recorded; or the newest of both. Rejected by the owner on 2027-01-01: a conversation that the session has left bears its name as well, and is the newest one after `/resume` in the session and once another session has gone on with it.

## Decision

We adopt option 1, as [session-workspace::US-003](../specs/session-workspace.md) and the spec's "Implementation Decisions" state.

## Consequences

- Positive: a worker slot is judged by one rule, whether the app or the dispatcher restores it.
- Positive: a dispatcher or standalone session resumes the conversation it was in when it ended, whatever other sessions do with its earlier ones, and also when it changed while the app was closed, wherever Claude Code wrote the session's name.
- Negative: judging and restoring workers needs Node and starts a Node process for each group, as the app's dispatchers and workers already need Node ([ADR-0007](0007-the-app-ships-the-plugin.md)).
- Negative: a change that the app does not see, as while it is closed, is found only by the `custom-title` records Claude Code writes into a named session's transcript (measured on 2.1.354, not documented), which `/clear` carries on and `/resume` does not write. After a `/resume` it did not see, or once another session has gone on with one of the session's earlier conversations meanwhile, the app can resume another conversation than the last, which it does not report and `/resume` sets right.
- Negative: a workspace file the app cannot read, or that is not in the file's form, is set aside and a new one started, so the ended dispatchers and standalone sessions it held leave the sidebar until the owner puts them back by hand.
- Negative: the plugin's command that the app runs is a second writer of a dispatcher's roster, and nothing keeps it apart from the dispatcher's own plugin, so a roster update the dispatcher makes at the same moment can be lost without a report, and a slot the dispatcher restores or opens while a restore starts it can get a second session under its name ([session-workspace](../specs/session-workspace.md), "Failure modes and boundaries"). The pool's own exclusion holds within each process, so only a dispatcher acting on its roster while a restore brings back its workers meets it.
- Neutral: the workspace file is one that the app writes into the plugin's state folder and the plugin never reads.

## Sources

- The owner's choices of 2026-12-05 and 2027-01-01, each made among options put with their costs.
- Transcripts of sessions started with `claude -n <name>`, Claude Code 2.1.327 and 2.1.354: they have records with `type` `custom-title`, `customTitle` the name, and `sessionId`; on 2.1.354 the one that `/clear` starts has them from its first record on, and one that `/resume` goes to has those it had, or another name while a live session has its own.
