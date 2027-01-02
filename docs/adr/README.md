# Architecture decision records

Each record states one decision that is in force in this project, with the options it rejected. It does not tell the history of the decision, which git keeps.

- **When to write one.** Only when all three hold: the decision is hard to reverse, a later reader would not understand it without the context, and it came from a real trade-off between alternatives. Even then, a record holds only this project's architectural decisions, the trade-offs behind a product behaviour or a calculation, and this project's choice among ways of working. A rule for people who change code goes to the project's `AGENTS.md`, the statement of a behaviour to its spec, an incident to a post-mortem, and how code implements a decision to a comment in that code.
- **Sections.** Every record has all five. Context holds the problem and the constraints on it, in at most 3 sentences. Options holds one item per option, the chosen one first, in at most 2 sentences each; an option that was not compared at the time is marked "(not recorded)" and is given no invented comparison. Decision holds the rule in force. Consequences holds the positive, negative and neutral effects that still hold, in at most 2 sentences each. Sources holds pointers to the evidence and the key numbers with the premises they hold under.
- **What no section holds.** How the rule was proposed or found needed; how it was verified or put into place; one-off costs already paid; how the code implements it, and interface detail; how a measurement was taken; line numbers and lists of places; what another record, a spec or a skill already says, for which a pointer is enough; options about how the decision is recorded.
- **Length.** At most 5,000 characters apart from the title and the status line.
- **Status.** Only `Accepted (date)`, where the date is the one on which the owner confirmed the decision in force; a decision the owner has not confirmed is not recorded. A decision whose direction is chosen while its evidence is incomplete is accepted too, and each missing piece of evidence, like each premise that what it relies on does not document, is a negative consequence.
- **Changing a record.** A record states only the decision in force; when the decision changes, the record is changed and no new one is opened to replace it. A change to what a record chose, rejected or accepts needs the owner's confirmation and moves its date; a rewrite that changes no decision does not. A new decision goes into the existing record whose Decision it makes untrue, and only when there is none is a new record opened.
- **Numbering.** Files are `NNNN-slug.md`, numbered in order; a number is never reused. A record that is merged into another, or whose decision is withdrawn, loses its number: its file is deleted, every reference to it is pointed to the record it merged into or removed, and the number is listed under "Retired numbers" with that record's number or "Withdrawn".

| # | Decision | Status |
|---|---|---|
| [0001](0001-interactive-terminal-worker-sessions.md) | Worker sessions of the start-up command's dispatcher sessions are interactive sessions in Terminal windows, and worker sessions are cleared through the plugin's mod where its hooks run | Accepted (2026-12-03) |
| [0002](0002-wake-a-self-compacting-session.md) | A self-compacting session is woken by the plugin's mod, or by a hook where the mod does not run | Accepted (2026-11-26) |
| [0004](0004-one-plugin-installed-once.md) | The server, the hooks and the mod are one plugin, installed once at user scope | Accepted (2026-12-10) |
| [0005](0005-app-managed-sessions-in-the-apps-own-tmux-server.md) | App-managed sessions run in a tmux server of the desktop app's own | Accepted (2026-12-03) |
| [0006](0006-a-pool-per-app-dispatcher.md) | A dispatcher the app started has a pool of its own, and its worker sessions answer to qualified session names | Accepted (2026-12-04) |
| [0007](0007-the-app-ships-the-plugin.md) | The desktop app ships the plugin, and its dispatchers and their workers start with that copy and the owner's option values | Accepted (2026-12-10) |
| [0008](0008-a-test-build-driven-over-webdriver-in-the-background.md) | The desktop app's end-to-end suite drives a test build of the app over WebDriver, with its window hidden | Accepted (2026-12-05) |
| [0009](0009-the-app-saves-its-workspace-and-restores-groups-through-the-plugin.md) | The desktop app saves its workspace beside the plugin's state and restores each group's workers through the plugin's restore | Accepted (2027-01-01) |
| [0010](0010-a-pools-task-board-and-completion-on-acceptance.md) | A pool keeps a task board whose tasks are dispatched by the dispatcher session, settled by task reports and completed only on acceptance | Accepted (2026-12-07) |
| [0011](0011-task-reports-reach-the-dispatcher-through-notices.md) | Task reports reach the dispatcher session through notices that the plugin's mod is told of, not through Claude Code channels | Accepted (2026-12-07) |
| [0012](0012-the-task-board-is-a-sqlite-database.md) | A task board is a SQLite database that the plugin's servers change in transactions through Node's built-in module | Accepted (2026-12-07) |
| [0013](0013-the-worker-settings-card-lists-models-as-claude-codes-model-picker-does.md) | The worker settings card lists models as Claude Code's /model picker does, asking the model gateway itself | Accepted (2026-12-07) |
| [0014](0014-the-app-learns-of-board-changes-through-a-queue-of-its-own.md) | The desktop app learns of task board changes through a queue of its own, fed over a local socket by the plugin's servers | Accepted (2026-12-07) |
| [0015](0015-a-keeper-in-the-apps-tmux-server-hibernates-idle-sessions.md) | A keeper in the app's tmux server hibernates the app's idle sessions | Accepted (2026-12-12) |
| [0016](0016-a-conversation-for-each-task.md) | Each task is worked on in a conversation of its own, which its dispatch opens in a new session of the slot | Accepted (2026-12-30) |
| [0017](0017-a-hook-and-a-small-model-tell-whose-turn-it-is.md) | A hook tells the app that a turn has ended, and a small model whether the owner has to act while background work still runs | Accepted (2027-01-02) |

## Retired numbers

- 0003 → 0001
