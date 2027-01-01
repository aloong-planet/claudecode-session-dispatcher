# ADR-0009: The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore

- Status: Accepted (2027-01-01)

## Context

After a host restart the app's tmux server is gone, and with it what the app learns from it: the projects, their names and the dispatchers and standalone sessions it started ([session-workspace::US-003/AC-02](../specs/session-workspace.md)). A restore must resume each ended dispatcher's conversation before its workers, and judge each worker slot as the pool's `restore` does, without sending the dispatcher work ([session-workspace::US-003/AC-06](../specs/session-workspace.md)). Claude Code keeps no record of which dispatchers the app started, and lists the conversation a session is in only while the session runs.

## Options

1. **The app keeps its projects, dispatchers and standalone sessions in `~/.claude-session-pool/workspace.json`, and for either it resumes the conversation in which Claude Code last listed it, as seen by the app or, also while that is closed, by the keeper (ADR-0015). It brings back a group's workers by running, with Node, a command of the plugin it ships that performs the pool's `restore` for that group.**
2. The workspace file in the app's own data folder. Rejected by the owner on 2026-12-05: the app's state would lie in two folders.
3. The workspace written into the groups' roster files under `groups/`. Rejected by the owner on 2026-12-05: two writers of one file, and a change to the roster's form.
4. The app judging and restoring worker slots itself. Rejected by the owner on 2026-12-05: a second copy of the judgement, free to drift from the one the dispatcher's own `restore` uses.
5. The app asking the resumed dispatcher to call `restore`. Rejected by the owner on 2026-12-05: it sends the dispatcher work.
6. Only the conversation the app recorded. Rejected by the owner on 2026-12-05: it misses a conversation that changed while the app was closed.
7. Only the conversation whose transcript bears the session name. Rejected by the owner on 2026-12-05: it misses a conversation whose transcript bears no name.
8. The newest conversation that bears the session name, else the one recorded; or the newest of both. Rejected on 2027-01-01: a conversation that the session has left bears its name as well, and is the newest after `/resume` in the session and once another window has opened it.
9. A `SessionStart` hook that notes the conversation, given to each session with `--settings`. Rejected on 2027-01-01: standalone sessions would gain a hook of the app's, and sessions already running would have none.

## Decision

We adopt option 1, as [session-workspace::US-003](../specs/session-workspace.md) and the spec's "Implementation Decisions" state.

## Consequences

- Positive: a worker slot is judged by one rule, whether the app or the dispatcher restores it.
- Positive: a dispatcher or standalone session resumes the conversation it was in when it ended, also when it went there while the app was closed, and whatever other sessions do with the ones it left.
- Negative: judging and restoring workers needs Node and starts a Node process for each group, as the app's dispatchers and workers already need Node ([ADR-0007](0007-the-app-ships-the-plugin.md)).
- Negative: a change of conversation that neither the app nor the keeper sees is missed: one in the last minute before the session ends, or at any time while the app is closed and no keeper runs. The conversation before it is resumed, which is not reported; nothing is lost, and `/resume` sets it right.
- Negative: relies on Claude Code's listing following a session to each conversation it goes to (measured on 2.1.354, not documented); were it to stop, an earlier conversation would be resumed without a report.
- Negative: a workspace file the app cannot read, or that is not in the file's form, is set aside and a new one started, so the ended dispatchers and standalone sessions it held leave the sidebar until the owner puts them back by hand.
- Negative: the plugin's command that the app runs is a second writer of a dispatcher's roster, and nothing keeps it apart from the dispatcher's own plugin, so a roster update the dispatcher makes at the same moment can be lost without a report, and a slot the dispatcher restores or opens while a restore starts it can get a second session under its name ([session-workspace](../specs/session-workspace.md), "Failure modes and boundaries"). The pool's own exclusion holds within each process, so only a dispatcher acting on its roster while a restore brings back its workers meets it.
- Neutral: in the plugin's state folder the app writes the workspace file, which the plugin never reads, and reads what the keeper notes of conversations.

## Sources

- The owner's choices of 2026-12-05 and 2027-01-01, each made among options put with their costs.
- Claude Code 2.1.354: the conversations of a session started with `claude -n <name>` bear the name, also those that `/clear` starts; `/resume` and `claude --resume` write into the conversation they open, and `claude --resume` leaves it the name while the session runs.
