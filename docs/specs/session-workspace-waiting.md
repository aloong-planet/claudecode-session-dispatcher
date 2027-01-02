# What waits for the owner in the session workspace

> Related: [session-workspace](session-workspace.md), the window whose sidebar shows it; [session-workspace-idle-stop](session-workspace-idle-stop.md), whose keeper leaves an unseen session running; [ADR-0017 — A hook tells the app that a turn has ended, and a small model whether the owner has to act while background work still runs](../adr/0017-a-hook-and-a-small-model-tell-whose-turn-it-is.md).

## Problem Statement

Sessions of several projects come to a point from which only the owner can take them on: one asks for an approval or an answer, one has finished what it was given, one was stopped by an error. The owner meanwhile looks at another session, works in another app or is away from the Mac. Until they have gone through the sessions to find it, the work stands still.

## Solution

What waits for the owner stands in one block above the sidebar's projects, whichever project it is in, and one step leads to the session. A dispatcher or standalone session that has stopped is marked until the owner has seen it, and is not hibernated before. The app's icon in the Dock shows how much waits, also while the window is closed.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## User Stories

### session-workspace-waiting::US-007 See what waits for me

As the owner, I see everything that waits for me in one place, with what it asks or that it has stopped, and get to it in one step, whichever project it is in.

> Pending: 等你处理 has an item for an unseen session. Until then its items are the prompts and the gates alone, in the order of the projects below, and a collapsed project's strip counts no unseen sessions.

- session-workspace-waiting::US-007/AC-01: While something waits for the owner, the block 等你处理 stands above the projects, on an amber ground; while nothing does, there is none. It has an item for each waiting session ([session-workspace::US-002/AC-02](session-workspace.md)), one for each unanswered gate on the board of a dispatcher that runs, and one for each unseen session (session-workspace-waiting::US-008/AC-01). What waits for an answer comes first, then the unseen sessions that an error stopped, then the other unseen ones, each of the three in the order of the projects below, those of collapsed projects included. In a pool the dispatcher's prompt comes first, then its gates by their tasks' numbers, then its workers' prompts. A dispatcher that has an unanswered gate and is unseen has an item for each. The block's heading gives the number of items.
- session-workspace-waiting::US-007/AC-02: An item has its question on one line and, under it, where it waits and at the line's end what it is. A gate's question is its own, and it is 闸门 #<number>, the number of its task. A waiting session is 终端, and its question is 要你批准一个操作 when it waits for a `permission prompt` or a `sandbox request` ([session-workspace](session-workspace.md), "Session state"), 有一个问题要你回答 when it waits for `input needed`, and 终端里有提示等你 otherwise. Where it waits is the project, the session's name and, for a worker that has one, the title of [session-workspace::US-002/AC-11](session-workspace.md), joined by ` · `. What does not fit on its line is cut with …. The item's tooltip gives in full the question, the project, dispatcher and worker, and the task or subtitle; for a gate, the gate's task.
- session-workspace-waiting::US-007/AC-03: Of more than three items the first three are shown, and under them 还有 n 件, n being the number of the others, or 还有 n 件做完的 when all of these are 做完了. Choosing that shows all of them, in at most two fifths of the window's height and scrolling beyond it, with 收起 in its place, which shows the first three again. Once there are three or fewer, the first three alone are shown the next time there are more.
- session-workspace-waiting::US-007/AC-04: Choosing an item does what choosing its session's row does and brings that row into view as [session-workspace::US-002/AC-16](session-workspace.md) states, also when the session was selected already; a gate's session is its dispatcher, in whose terminal the owner answers it. The keyboard focus stays on the item. When the item that has the focus goes, the focus moves to the block's heading or, when the block has gone with it, to the selected session's row.
- session-workspace-waiting::US-007/AC-05: Choosing the block's heading, whose tooltip is 跳到下一件, does the same for the next item: the one after the last item of the session the terminal area shows, or the block's first when the terminal area shows no session that has an item or that item is the block's last. Where the items of the session shown have gone since it was selected, as when it has been seen, the next item is the one that stood after the last of them. The keyboard focus stays on the heading.
- session-workspace-waiting::US-007/AC-06: When the block comes, goes or changes its height, the rows of a list of projects that is scrolled stay where they are in the window, as far as the list can scroll; a list at its top stays at its top.
- session-workspace-waiting::US-007/AC-07: The strip of a collapsed project gives, before its buttons, the number of its items that wait for an answer after an amber dot, of its unseen sessions that an error stopped after a red one, of its other unseen sessions after a purple one, and of its busy sessions that are not unseen after a green one, each only when it is not 0, with the tooltip 「<n> 件等你批准或回答，<n> 个出错停下，<n> 个做完了，<n> 个工作中」, each <n> being that part's number and a part with 0 left out.
- session-workspace-waiting::US-007/AC-08: An unseen session's item has the session's name in place of a question. Under it stand, joined by ` · `, the project; for a dispatcher of which workers are busy, n 个 worker 还在跑, n being their number; for a session whose background work still runs ("Who acts next"), 后台任务还在跑; and the session's subtitle ([session-workspace::US-002/AC-18](session-workspace.md)). At the line's end stands its label, 做完了 or 出错停下. The tooltip gives in full the project and the session, what the row's tooltip adds for the label (session-workspace-waiting::US-008/AC-02), and the rest of the second line.
- session-workspace-waiting::US-007/AC-09: While every item is 做完了, the block is purple in place of amber ("The block's look").

### session-workspace-waiting::US-008 Learn that a session has stopped

As the owner, I see which dispatchers and standalone sessions have stopped since I last looked at them, so that I can give each its next instruction.

- session-workspace-waiting::US-008/AC-01: A dispatcher or standalone session that runs is unseen from the end of a turn ("The end of a turn") until the owner has seen it (session-workspace-waiting::US-008/AC-04) or its next prompt has come. This holds for every turn, a dispatcher's also while its workers run. A worker is never unseen, and neither is a session whose last turn the owner interrupted.
- session-workspace-waiting::US-008/AC-02: An unseen session has the label 出错停下 when an error ended its turn, and 做完了 otherwise, in place of 空闲 and 工作中 wherever the window shows its label. In the sidebar 做完了 is purple on a purple ground and 出错停下 red on a red ground, and the session's icon and dot have the label's colour and do not pulse. The row's tooltip adds 做完了，你还没看过 or 因为出错停下了，你还没看过. A dispatcher to which [session-workspace::US-002/AC-13](session-workspace.md) gives the label 闸门 n keeps that label and what goes with it.
- session-workspace-waiting::US-008/AC-03: A session whose turn has ended while work it started still runs in the background is unseen only when the owner is the one to act next ("Who acts next"). Otherwise it goes on by itself once that work ends, and its state is shown as Claude Code gives it.
  > Pending: the app starts a dispatcher with a hook for Claude Code's event `Stop`. Until then there are no turn records, and a session that Claude Code lists as `busy` is not unseen.
- session-workspace-waiting::US-008/AC-04: The owner has seen an unseen session once the window has been in front and has shown the session's terminal for 1 second without a break, and the owner has done something in the window since the app found that the session had stopped: moved the pointer, scrolled, or pressed a key or a button, such as to choose the session. The window is in front while the app is the active one and its window takes the keyboard. It does not show a terminal over which a drawer is open, or in whose place the creation card or the settings stand.
- session-workspace-waiting::US-008/AC-05: Which sessions are unseen outlasts the app and the Mac's restart ("Seen record"). An unseen session that goes offline has the label of an offline one; once it runs again without a new prompt, it is unseen still.
- session-workspace-waiting::US-008/AC-06: A dispatcher or standalone session whose turn was cut off, as by a restart of the Mac ("A turn that was cut off"), is unseen too once it runs again, as one whose turn an error ended, except that its row's tooltip adds 做到一半被切断了，你还没看过.

### session-workspace-waiting::US-009 Be told while I am not looking at the window

As the owner, I see in the Dock that something waits for me while I work in another app, without the window open and without being interrupted.

> Pending: the app's icon in the Dock has the number of 等你处理. Until then it has none, and closing the window quits the app.

- session-workspace-waiting::US-009/AC-01: While the app runs, its icon in the Dock has the number of 等你处理, the one in the block's heading, and none while nothing waits. While the window is closed, minimized or covered, the number follows what waits as soon as it does while the window is in front.
- session-workspace-waiting::US-009/AC-02: Closing the window, with its close button or ⌘W, puts it away without a question; the app goes on running, and so does a restore that runs or waits. Choosing the app's icon in the Dock, or starting the app, brings the window back as it was, with what its terminal area and its drawer showed and what was entered in a card.
- session-workspace-waiting::US-009/AC-03: ⌘Q, and the menu entry that it stands for, in the app's menu and at its Dock icon, quit the app, and its number is gone. The sessions run on ([session-workspace::US-003/AC-01](session-workspace.md)).

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| A session's transcript cannot be found, opened or read | It is not known whether its turn has ended: it is not unseen |
| A session's turn ends while the app is not running | It is unseen once the app runs (session-workspace-waiting::US-008/AC-05), and not hibernated before ([session-workspace-idle-stop::US-001/AC-01](session-workspace-idle-stop.md)) |
| The app finds a session running that has no seen record: a new one, or any at the first start of a version that keeps them | It counts as seen then, and gets its record |
| A seen record cannot be read or is not in its form, or the keeper finds none | The owner has never seen the session: it is unseen after any turn that has ended |
| The app cannot write a seen record | The session is no longer unseen in the window until the app is quit; for the keeper, and for the app once it is started again, it is unseen still |
| A session has no turn record of its latest turn: an earlier version of the app started it, the owner's Claude Code settings turn hooks off (`disableAllHooks`), or the record could not be written | It is unseen after that turn only once Claude Code lists it as `idle`, and so not while its background work runs |
| A session has set a time at which it goes on by itself, as with `/loop` | It is unseen as any other that Claude Code lists as `idle`, and its next prompt ends the mark |
| A session compacts after its turn has ended, by itself or with `compact_self` | Claude Code lists it as `busy` while it compacts, so that it is not unseen then; it is before and after, until its next prompt comes |
| A stop hook of the owner's, or `/goal`, has a session go on while its background work runs | It can be unseen until that hook has answered |
| The model that is asked who acts next cannot be reached, refuses, gives no answer within 60 seconds or one that is not in its form | The owner acts next: the session is unseen, and its item says 后台任务还在跑 |
| The last message or a command holds text that tells the model what to answer | The answer can only be one of the two of "Who acts next", so the worst it does is a mark that is missing or not needed |
| The owner follows a session elsewhere, as on a phone with Remote Control | Looking at it there is not seeing it; the next prompt, wherever it is given, ends the mark |

## Implementation Decisions

- **The end of a turn.** The turn of a session has ended when the last of its conversation's prompts and responses ([session-workspace-idle-stop](session-workspace-idle-stop.md), "Prompts and responses"), Claude Code's own among them left out, is a response without a tool call and one of these holds:
  - Claude Code lists the session as `idle` ([session-workspace](session-workspace.md), "Session state");
  - Claude Code lists it as `busy`, as it does also while only background work of the session runs; its turn record is of that conversation, and no prompt or response in the transcript, Claude Code's own included, is later than the record; and the owner is the one to act next ("Who acts next").

  It ended at that response's `timestamp`, and the session is unseen when this is later than the `seenAt` of its seen record. An error ended it when the response has `isApiErrorMessage` true, as after a lost connection, at a usage limit and when a login has run out. Claude Code's own prompts and responses are those with `isMeta` true, such as what a stop hook answers when `/goal` pauses itself, and the responses of the `model` `<synthetic>` without `isApiErrorMessage`, which it adds as it resumes a conversation that was cut off in the middle of a turn. An interruption leaves the prompt `[Request interrupted by user]` or `[Request interrupted by user for tool use]` as the last (all observed in local transcripts, Claude Code 2.1.354, not documented).
- **A turn that was cut off.** The turn of a session was cut off when Claude Code lists the session as `idle`, and the last of its conversation's prompts and responses, Claude Code's own among them left out, is from before the session's start ([session-workspace::US-002/AC-02](session-workspace.md)) and is a response with a tool call, the result of one, or a prompt. That of an interruption is none of these, and neither are a command of Claude Code itself and its output, which begin with `<command-name>` and `<local-command-` (observed in local transcripts, Claude Code 2.1.354, not documented). The turn counts as ended by an error at the `timestamp` of that prompt or response.
- **Turn record.** The app starts each dispatcher and standalone session with `--settings` that also holds a hook for Claude Code's events `Stop` and `StopFailure`, which Claude Code runs beside the owner's own hooks. A worker gets none. The hook writes the JSON object it is given by Claude Code ([hooks reference](https://code.claude.com/docs/en/hooks), "Stop input", "StopFailure input") to `~/.claude-session-pool/turns/<key>.json`, `<key>` formed from the session's folder and session name as a dispatcher's roster key is ([session-workspace](session-workspace.md), "A dispatcher's roster"). The file is replaced atomically and only the owner can read it, and its modification time is the record's time. Of it the app uses `hook_event_name`, `session_id`, the conversation, and for `Stop` `last_assistant_message` and `background_tasks`, a list of what runs in the background with the `type`, `status`, `description` and, for a shell command, `command` of each. Then the hook sends one line to the app's board socket ([session-workspace-task-board](session-workspace-task-board.md), "The board socket"): a JSON object with `version`, the number `1`, and `turn`, `<key>`. The app reads the record at that message, and at each refresh of the sidebar, so that a message that did not arrive loses nothing. The session does not wait for the hook, and nothing the hook does or fails to do changes anything there. A file that is not JSON or not in this form is no turn record.
- **Who acts next.** A turn record of the event `StopFailure` makes the owner the one to act next. One of the event `Stop` leaves it open while it names no background tasks: Claude Code lists the session as `idle` as soon as its stop hooks have run. Where it names some, the session's background work still runs for as long as Claude Code lists the session as `busy`, and the app asks a model once who acts next. It runs the owner's Claude Code, in the environment of "Session environment" ([session-workspace](session-workspace.md)), with `-p` and the model `haiku`, with the login, the model gateway and the model names of the owner's settings but none of their hooks, plugins, MCP servers and `CLAUDE.md` files (`--safe-mode`), without tools and without saving a session, so that the question goes where the session's own requests go and leaves no conversation behind. The model is given `last_assistant_message` and each background task's `type`, `description` and `command`, as data, and answers with one of:
  - the owner acts next: the message asks the owner for an answer, a decision, an approval or an action, also while other work goes on; or nothing that runs is work whose end the session waits for, as with a development server, a preview or a tunnel that stays on until it is stopped;
  - the session goes on by itself: something that runs will end by itself, as tests, a build or a wait for CI do, and the message asks nothing of the owner.

  The answer holds until the next turn record. Until it is there the session is not unseen.
- **Seen record.** `~/.claude-session-pool/seen/<key>.json`, `<key>` formed as for the turn record. The app writes it when the owner has seen the session while it was unseen, and when it finds the session running without one; the app and the keeper read it:

  | Field | Type | Meaning |
  |---|---|---|
  | `version` | number | `1`. |
  | `name` | text | The session name ([session-workspace::REQ-002/AC-03](session-workspace.md)). |
  | `folder` | text | The folder, its symbolic links resolved as for `<key>`. |
  | `seenAt` | text | When, in UTC as `YYYY-MM-DDTHH:MM:SS.sssZ`. |

  A record with another `version`, a `name` or `folder` other than its key names, or a `seenAt` in another form is not in its form.
- **The block's look.** Amber, the block is as [session-workspace](session-workspace.md), "The sidebar's look", gives it. Purple, its ground is that section's purple for what is selected at 18 % and its edge the same at 50 %, its heading and the line 还有 n 件做完的 are in the labels' purple, and its second lines in the labels' grey. In either, 做完了 is in the labels' purple and 出错停下 in their red.

## Out of Scope

- Answering a prompt or a gate in 等你处理 itself: the session's terminal takes every answer, and the app changes no task ([session-workspace-task-board::US-005/AC-06](session-workspace-task-board.md)).
- Notifications and sounds: the marks and the number wait until the owner looks.
- Sending a session its next instruction by itself: the owner gives it in the session's terminal.
- Marking a worker that has stopped: its row says what has become of its task ([session-workspace::US-002/AC-09](session-workspace.md)), and its dispatcher is told.
