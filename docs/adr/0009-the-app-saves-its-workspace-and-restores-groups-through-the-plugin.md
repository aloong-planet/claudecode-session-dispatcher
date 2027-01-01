# ADR-0009: The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore

- Status: Accepted (2027-01-01)

## Context

After a host restart the app's tmux server is gone, and with it what the app learns from it: the projects, their names and the dispatchers and standalone sessions it started ([session-workspace::US-003/AC-02](../specs/session-workspace.md)). A restore must resume each ended dispatcher's conversation before its workers, and judge each worker slot as the pool's `restore` does, without sending the dispatcher work ([session-workspace::US-003/AC-06](../specs/session-workspace.md)). Claude Code keeps no record of which dispatchers the app started, and lists the conversation a session is in only while the session runs.

## Options

1. **The app keeps its projects, dispatchers and standalone sessions in `~/.claude-session-pool/workspace.json`, and for either it resumes the conversation in which Claude Code last listed it, also in the background, as seen by the app or, also while that is closed, by the keeper (ADR-0015). It brings back a group's workers by running, with Node, a command of the plugin it ships that performs the pool's `restore` for that group.**
2. The workspace file in the app's own data folder. Rejected by the owner on 2026-12-05: the app's state would lie in two folders.
3. The workspace written into the groups' roster files under `groups/`. Rejected by the owner on 2026-12-05: two writers of one file, and a change to the roster's form.
4. The app judging and restoring worker slots itself. Rejected by the owner on 2026-12-05: a second copy of the judgement, free to drift from the one the dispatcher's own `restore` uses.
5. The app asking the resumed dispatcher to call `restore`. Rejected by the owner on 2026-12-05: it sends the dispatcher work.
6. Only the conversation the app recorded. Rejected by the owner on 2026-12-05: it misses one that changed while the app was closed.
7. Only the conversation whose transcript bears the session name. Rejected by the owner on 2026-12-05: it misses one whose transcript bears no name.
8. The newest conversation that bears the session name, else the one recorded; or the newest of both. Rejected on 2027-01-01: one that the session has left bears its name too, and is the newest after `/resume` in the session or once another window has opened it.
9. A `SessionStart` hook that notes the conversation, given to each session with `--settings`. Rejected on 2027-01-01: standalone sessions would gain a hook of the app's, and sessions already running would have none.

## Decision

We adopt option 1, as [session-workspace::US-003](../specs/session-workspace.md) and the spec's "Implementation Decisions" state.

## Consequences

- Positive: a worker slot is judged by one rule, whether the app or the dispatcher restores it.
- Positive: a dispatcher or standalone session resumes the conversation it was in when it ended, also one it went to while the app was closed, whatever others do with those it left.
- Negative: judging and restoring workers needs Node, as the app's dispatchers and workers do ([ADR-0007](0007-the-app-ships-the-plugin.md)), and a process of it for each group.
- Negative: a change of conversation that neither the app nor the keeper sees is missed, but for a move to the background soon after a look: in the last seconds before the end with the window in view, in the last minute otherwise, and always while the app is closed and no keeper runs. The one before, if any, is resumed without a report; nothing is lost, and `/resume` sets it right.
- Negative: another window moved to the background out of the conversation, within 90 seconds after the session was last seen there and has ended, is taken for it without a report. What is then resumed starts with all of its own.
- Negative: relies on Claude Code's listing to follow a session to each conversation, and on its files to name the background session that it moves one to (measured on 2.1.354, not documented); without them an earlier conversation would be resumed without a report.
- Negative: a workspace file the app cannot read or use is set aside and a new one started, so the ended sessions it held leave the sidebar until the owner puts them back.
- Negative: the plugin's command that the app runs writes a dispatcher's roster beside the dispatcher's plugin, and nothing keeps the two apart: of two updates at the same moment one can be lost without a report, and a slot both start then can get a second session under its name ([session-workspace](../specs/session-workspace.md), "Failure modes and boundaries").
- Neutral: the plugin's state folder holds the app's workspace file, which the plugin never reads, and the keeper's notes of conversations, which the app reads.

## Sources

- The owner's choices of 2026-12-05 and 2027-01-01, each among options put with their costs.
- Claude Code 2.1.354: a conversation of a session started with `claude -n <name>` bears the name, also the next one after `/clear` in it; `/resume` and `claude --resume` write into the conversation they open, which can keep the name.
