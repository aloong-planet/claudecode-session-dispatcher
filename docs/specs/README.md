# Specs

Each file here describes one feature as it is now: what it does, where its boundaries are, and what it deliberately does not do. A spec is rewritten in place when the feature changes and deleted, together with its row below, when the feature is removed; the history of changes is in git, not in the spec.

A spec states product behaviour, facts about the external systems the feature relies on, persisted formats and architectural constraints. It does not describe how the current code is organised, and it does not cite tickets, branches or working records, which are cleaned up while the spec stays. Decisions and the alternatives they rejected are in `docs/adr/`; a spec refers to an ADR by number.

Where a spec states something that is not built yet, a line `> Pending: <condition>` stands under it: what depends on the condition holds only once it is true. Under a spec's title the line stands for the whole spec.

| Spec | In one line |
|---|---|
| [session-workspace](session-workspace.md) | A macOS workspace that lists the owner's projects with their dispatcher, worker and standalone sessions, and what waits for the owner, beside an interactive terminal, and recovers their conversations. |
| [session-workspace-creation](session-workspace-creation.md) | The workspace's creation card, which starts a dispatcher or a standalone session in a chosen folder or known project and shows what to install while a tool is missing. |
| [session-workspace-task-board](session-workspace-task-board.md) | The workspace's drawer that shows a dispatcher's task board and follows it as tasks change status. |
| [session-workspace-topology](session-workspace-topology.md) | The workspace's drawer that shows one project as a picture: its dispatchers' tasks with their dependencies, the workers on the tasks they hold and moving between them, and the standalone sessions. |
| [session-workspace-part-failures](session-workspace-part-failures.md) | What the workspace's window does when a part of it throws an error: a failure box in that part's place, and the front-end error log. |
| [session-workspace-pool-limit](session-workspace-pool-limit.md) | The worker limit of each pool the app started: set on the creation card, changed in the task board drawer or by the dispatcher, bounding the workers the dispatcher opens and closing the idle ones beyond it when lowered. |
| [session-workspace-idle-stop](session-workspace-idle-stop.md) | The workspace's hibernation: a keeper ends the app's sessions that stayed idle past the timeout set in the settings card, keeping their conversations, until a dispatch or the owner starts them again. |
| [session-workspace-removal](session-workspace-removal.md) | Taking an offline dispatcher or standalone session out of the workspace in two steps: its conversation stays, and a dispatcher's roster and task board are put aside. |
| [worker-settings](worker-settings.md) | The workspace's settings card for choosing and saving the default model, effort and permission mode for new workers and the hibernation timeout. |
| [claude-session-pool](claude-session-pool.md) | The tools with which a dispatcher session opens, adopts or names the work of, clears, compacts, inspects, closes, replaces, releases and restores worker sessions running in Terminal windows or the desktop app's tmux server. |
| [claude-session-pool-compact-self](claude-session-pool-compact-self.md) | The tool `compact_self`, with which a session compacts its own conversation and is woken afterwards so that it carries on, and the plugin option with which the owner sets the input tokens below which the tool refuses. |
| [claude-session-pool-context-usage](claude-session-pool-context-usage.md) | The tool `context_usage`, with which a session in which the plugin's mod runs learns the size of its own context. |
| [claude-session-pool-monitor](claude-session-pool-monitor.md) | The pool monitor: in a dispatcher session the plugin's mod looks at every slot once a minute, records what each look finds, which `status` states for a slot whose session has ended, and starts a turn with a report when a slot stops, stalls, waits on a prompt, disappears or leaves its task's conversation. |
| [claude-session-pool-plugin](claude-session-pool-plugin.md) | The one Claude Code plugin that carries the server, the hooks and the mod, the one installation that gives it to every session, the hook record that shows the hooks run, and how the mod looks once a minute, records its session's activity and reports. |
| [claude-session-pool-startup](claude-session-pool-startup.md) | The start-up command that starts a directory's one dispatcher session under one name across restarts, marks it, and gives it the plugin where the installation does not reach it. |
| [task-board](task-board.md) | A pool's task board: the dispatcher session's tasks with their dependencies, risk tiers, dispatches to slots, decision gates and acceptance, the worker sessions' task reports, and the reports and messages that tell the dispatcher session and the desktop app of them. |
| [task-conversation](task-conversation.md) | A conversation for each task: a dispatch starts the worker session anew with an empty one, a task sent back goes on in the one that reported it, and `restore` brings a worker back to its task's. |
| [claude-session-pool-subagent-watch](claude-session-pool-subagent-watch.md) | The subagent watch: in every interactive session the plugin's mod looks at the session's subagents once a minute and starts a turn with a report when one is stuck. |
