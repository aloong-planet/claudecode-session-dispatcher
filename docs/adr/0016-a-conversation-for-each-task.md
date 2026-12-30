# ADR-0016: Each task is worked on in a conversation of its own, which its dispatch opens in a new session of the slot

- Status: Accepted (2026-12-30)

## Context

A worker session that goes from one task to the next takes along the earlier task's conversation, the settings changed in it and the programs left running in it. Claude Code keeps each conversation's transcript and can resume it by its session ID, but a session holds one conversation at a time. The owner wants a worker to begin a task with nothing of another one in it, and a task sent back to meet the conversation that did it.

## Options

1. **A dispatch of a new task ends the slot's session and starts another with an empty conversation, in the same window and with the settings the slot was opened with; a task sent back to the worker that reported it goes on in the conversation that reported it.**
2. The plugin clears a worker as soon as its task has left it. It needs rules for who clears, for what counts as the owner's own work in the worker and for a clear that is not confirmed.
3. The dispatcher session clears a worker before each dispatch, and a dispatch to one not cleared is refused. The dispatcher session has to remember it.
4. `/clear` at the dispatch, in the same process, which takes 2.9 s in the median against 8.0 s for a new session in Terminal. Settings changed in the session and programs in its background would outlive the task.
5. The new session takes the worker settings of the moment. It would override a model that the dispatcher session chose for the worker.
6. A worker takes no new task until the programs its last task left have ended by themselves. Until then the worker cannot be used.
7. The dispatch closes the worker's Terminal window and opens another. Each new task would move the window and take the keyboard focus for a moment, and opening a window has not been measured on a locked screen.
8. A worker that has reported a task takes no other until that task is accepted, sent back or settled. It would stand idle for as long as the task waits for the owner, and a correction does not need it to wait, as the conversation can be resumed.

## Decision

We adopt option 1, as [task-conversation](../specs/task-conversation.md) states.

## Consequences

- Positive: a task meets nothing of an earlier one: no conversation, no changed settings, no program Claude Code ran in the background.
- Positive: every task's conversation is kept and recorded, so that it can be resumed for a correction and shown beside the task.
- Positive: a worker whose session is replaced runs the installed versions of Claude Code and the plugin from then on.
- Negative: each new task waits for a session to start, about 5 s more in Terminal than a clear took.
- Negative: what was said to a worker before the dispatch, and permissions granted for its session alone, do not reach the task; nothing reports it.
- Negative: what a worker left running for the acceptance of its task, as a development server, ends when the worker is given another task before the acceptance; the dispatcher session is told to choose a worker that holds no task, and nothing makes it.
- Negative: a program that a worker's command detached from the session runs on unnoticed, as Claude Code does not list it.
- Negative: relies on Claude Code ending its background commands at the termination signal (measured on 2.1.354, not documented), and on tmux starting a new program in a pane whose program has ended (measured on 3.8). In Terminal it relies on a program of the plugin that stays in the window from one session of the slot to the next.
- Negative: a process of the same user that writes a start order chooses the arguments with which the window's next Claude Code session starts, as it could by typing into Terminal; nothing checks who wrote it.
- Neutral: `clear` stays for work that is given without the task board.

## Sources

- The owner's choices of 2026-12-11, 2026-12-29 and 2026-12-30, each made among options put with their costs.
- `~/research/local-multi-agent-projects/`, the document of 2026-12-23, section 9.3: the medians of a restart and of a clear in Terminal.
