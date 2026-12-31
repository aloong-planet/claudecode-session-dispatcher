# claudecode-session-dispatcher

`cc-session-pool` is a Claude Code plugin with four jobs:

- **Every session gets the tool `compact_self`.** A session uses it to compact its own conversation, and is woken afterwards so that it carries on, without anyone typing `/compact` or telling it to go on.
- **Every session in which the plugin's mod runs gets the tool `context_usage`.** A session uses it to learn the size of its own context, as Claude Code's status line has it. Where Claude Code refuses the mod's tool, as it does in a session started with `--tools ""`, the session goes without it, and the reason is in Claude Code's debug log (`claude --debug`).
- **Every interactive session in which the plugin's mod runs is told of a stuck subagent.** Once a minute the mod looks at the session's subagents, without a model request. When neither the transcript nor the token count of one has changed for 11 minutes, the mod starts a turn in the session with a report that names it. It ends no subagent, and a report waits while a turn of the session is running.
- **A dispatcher session gets seventeen tools for managing a run.** Ten manage a pool of worker sessions that run in Terminal windows, or, for a dispatcher session the desktop app started, in the app's tmux server. It can open them, reset or compact their conversations, read their state, close or replace them, and bring back the unfinished conversations of those whose sessions have ended. The seven task board tools keep the run's tasks on the pool's [task board](#task-board) and dispatch work. A worker uses `task_report` to settle its dispatch. Once a minute the plugin's mod in the dispatcher session also looks at every slot, without a model request, and starts a turn there with a report when one stops, stalls, waits on a prompt, disappears or no longer runs the conversation of the task it is on. A worker that the desktop app ended for staying idle too long (hibernated) is not reported. It also starts a turn there with a report of the task reports given in the pool, 30 seconds after it finds the first one it has not reported. It acts on no worker session, and a report waits while a turn of the dispatcher session is running.

What the plugin does, in full, is in the specs, listed in [docs/specs/README.md](docs/specs/README.md).

## Requirements

- **macOS with the Terminal app.** Worker sessions run in Terminal windows, except those of a dispatcher session the desktop app started (see [Tools](#tools)). When a session's call to `compact_self` is handled by the plugin's server rather than its mod, or the dispatcher session's `clear` is typed instead of left as an order (see [Tools](#tools)), the session must run in a Terminal window too. The plugin opens and types into Terminal windows through Terminal's scripting interface; when macOS refuses that automation request, the tool returns the error.
- **Claude Code 2.1.287 or later**, the version from which plugin mods are on by default. Tested on Claude Code 2.1.322; the live checks of `context_usage` also ran on 2.1.325. `clear` through the mod was measured on 2.1.327 only, with the screen unlocked and with it locked for up to five minutes; it has not been measured on earlier versions or with a longer lock. What the subagent watch, the look record and the pool monitor's reports rest on was measured on 2.1.327 only, except how the mod learns of compactions and of its session's state: on 2.1.354 only. What `restore` and `task_dispatch` rest on was measured on 2.1.354, for a session ended by the termination signal; a restart of the Mac has not been measured. Before 2.1.333, a session in which something else starts a turn as its compaction ends, such as a background command that finished meanwhile, is told of the compaction only after that turn.
- **Node.js 22.18 or later**, found on the `PATH` of the sessions that load the plugin. The server and the hooks run on it directly, with no build step.
- **pnpm**, to install the packages the server needs.

Windows is not supported.

## Install

The plugin works only from a clone of this repository on the same Mac. Its server and hooks run programs that lie in the repository outside the plugin's directory, `plugin/`.

```sh
git clone https://github.com/aloong-planet/claudecode-session-dispatcher.git
cd claudecode-session-dispatcher
pnpm install
claude plugin marketplace add "$PWD"
claude plugin install cc-session-pool@cc-session-pool
```

- **Where it applies.** Installed this way, every Claude Code session of your user loads the plugin, in every directory, unless a setting disables it there.
- **Updates.** Claude Code uses the plugin in place, so a change in the clone reaches every session started after it.
- **Not from GitHub.** Adding the marketplace from GitHub instead of from the clone does not work: Claude Code then copies only the plugin's directory.

To remove it:

```sh
claude plugin uninstall cc-session-pool@cc-session-pool
claude plugin marketplace remove cc-session-pool
```

## Use it

Claude Code loads plugins when a session starts. A session that was already running when you installed the plugin does not have it: exit it and resume it.

```sh
claude --resume <session-id>   # a session by ID or name; without a value, a picker
claude --continue              # the most recent session in the current directory
```

- **A session that is not a dispatcher session.** A resumed session, or one started by plain `claude`, gets from the plugin's server `compact_self` and `task_report`, and `context_usage` from the plugin's mod where the mod runs and Claude Code accepts its tool (see [Tools](#tools)). The session compacts itself with `compact_self` at the points its instructions name: see [When a session compacts](#when-a-session-compacts), which also tells this apart from Claude Code's own automatic compaction.
- **A dispatcher session.** A session started through the start-up command is a dispatcher session and gets the tools in [Tools](#tools) that the table offers to it, `context_usage` with the same exception. Use them as needed; see [Start a dispatcher session](#start-a-dispatcher-session).

## Start a dispatcher session

In the directory the pool should work in, run the clone's start-up command, for example `~/src/claudecode-session-dispatcher/bin/claude-dispatcher`. Worker sessions start in that directory. Every argument is passed on to `claude`, for example `bin/claude-dispatcher --resume <session-id>`.

- **Name.** A new session that is given no name gets `<directory name>-dispatcher`. The same name is kept when you resume it, so worker sessions keep reporting to a name that still answers. Pass `-n <name>` to choose another.
- **One in a directory.** Where a dispatcher session that this command started already runs, the command starts nothing and names it: go on in that session, or end it first. A session started with `--worktree` works in its worktree and has a pool of its own there, so it can run beside the directory's.
- **The plugin.** When the plugin is installed and enabled in that directory from this clone, the session gets it from the installation. Otherwise the command loads it for that session alone with `--plugin-dir`, so a dispatcher session works without the installation too.
- **What makes a dispatcher session.** Only a session started through this command, or one the desktop app starts as a dispatcher, is a dispatcher session. Any other session, a worker session included, gets `compact_self` and `task_report`, and `context_usage` where the plugin's mod runs and Claude Code accepts its tool.

## Tools

A session sees each tool as `mcp__plugin_cc-session-pool_pool__<tool>`, except `context_usage`: the plugin's mod offers that one itself, and a session sees it as `mcp__cc-session-pool__context_usage`.

A dispatcher session the desktop app started opens its worker sessions in the app's tmux server, each in a tmux session of its own, which stands wherever this section says Terminal window or tab. Its worker sessions answer to `<project>.<dispatcher>.<slot>` for messages, while the tools name them by slot.

| Tool | Offered to | What it does |
|---|---|---|
| `compact_self` | every session | Requires at least the floor in input tokens in the latest model request: 300,000 unless you set it otherwise (see [When a session compacts](#when-a-session-compacts)). On acceptance, compacts the session's conversation when the turn ends and wakes the session afterwards. |
| `context_usage` | every session in which the plugin's mod runs, interactive or not, unless Claude Code refuses the mod's tool | Reports the size of the session's own context: the input tokens of its latest model request, the context window of its model, and the share of the window they fill. |
| `init`, `open` | the dispatcher session | Open worker sessions in new Terminal windows, in the pool's directory, and add them to the roster. The call can override the model, effort and permission mode. See [Worker settings](#worker-settings) for the defaults and the Terminal permission option. |
| `adopt` | a dispatcher session the start-up command started | Adds a session you opened by hand to the roster. |
| `assign` | a dispatcher session the desktop app started | Records a task name for a slot, which the app shows with the worker while it works on something that is not a task of the [task board](#task-board). Sends the worker session nothing. |
| `status` | the dispatcher session | Lists each slot's state: `idle`, `busy`, `waiting` (and for what), `gone` or `ambiguous`. For a `gone` slot that the plugin's mod saw live at a look, it also gives that look's session ID, state and time, and whether the conversation had work in it. For a worker the desktop app hibernated, it says so and gives the time. It also says which task of the [task board](#task-board) each slot holds: one it is on, one it has reported, or none; and when the slot's session has left that task's conversation for another one. |
| `clear` | the dispatcher session | For work that is not a task of the [task board](#task-board), whose tasks each get a conversation of their own: resets a worker session's conversation and confirms that its session ID changed. Where the plugin's hooks run in the worker session, the plugin's mod runs `/clear` there; otherwise the server types it into the session's Terminal tab. |
| `compact` | the dispatcher session | Types `/compact` into a worker session's Terminal tab and confirms that it took effect. |
| `close`, `recycle` | the dispatcher session | End a worker session, or end it and open a new one under the same name. While the session is busy or waits for an answer, also to a question of Claude Code's at its start, only with `force`. |
| `release` | the dispatcher session | Takes a slot off the roster and leaves its session alone. |
| `restore` | the dispatcher session | After worker sessions have ended, as when the Mac restarts, resumes in a new Terminal window under each slot's name the conversation of the task the slot holds or, when it holds none, the one the plugin's mod last saw for it, when that conversation had work in it. For a slot it names whose session still runs but has left its task's conversation, as after a `/clear` you typed into it, it ends that session and resumes the task's conversation in the same window, or in a new one when no other session can start there, as in a window that you or an earlier version of the plugin opened; while a turn runs in the session, only with `force`. Sends the resumed session nothing. Without names, it leaves alone the workers the desktop app hibernated and names them. |
| `task_create`, `task_update` | the dispatcher session | Put a task on the pool's [task board](#task-board) with a title and optional description, dependencies and risk tier (`light`, `standard` or `core`), or change one. A new task is `pending` while any dependency is unfinished, and `ready` otherwise. Editing dependencies recalculates a `pending` or `ready` task’s status and preserves any other status. |
| `task_dispatch` | the dispatcher session | Hand a task to a registered slot, in a conversation of the task's own (see [Task board](#task-board)). Pass the returned text, including the dispatch ID, in the message to the worker. The tool does not send it. For a worker whose session has ended, or that the desktop app hibernated, it starts one. |
| `task_report` | any non-dispatcher session | Settle the dispatch in force that the session’s slot holds, named by its dispatch ID. Report finished work as `succeeded`, including check findings in the summary; use `failed` when the work could not be finished. Successful work awaits acceptance. |
| `task_status` | the dispatcher session | Sets a task to `completed`, `failed` or `ready` by hand unless it is `gated`. Completing a task makes the `pending` tasks that depend on it and have all their dependencies `completed` `ready`; setting a `completed` task to anything else sends its `ready` dependents back to `pending`. |
| `gate_put`, `gate_answer` | the dispatcher session | Hold a task for a decision with a question and an optional list of at least two options. Record an answer (one of the options, when the gate has them) to return the task to `pending` or `ready` according to its dependencies. |
| `board` | the dispatcher session | Lists every task on the pool's task board in number order, including the slot that holds it and whether that slot is on it or has reported it, its latest task report and each gate with its question, options and answer. |

`compact_self` works one of two ways:

- **With the mod.** In an interactive session in which the plugin's mod runs, the mod answers the call. Nothing is typed, and the session need not run in Terminal.
- **With the server.** Everywhere else the call reaches the plugin's server. The server types `/compact` into the session's Terminal tab, and the plugin's `PostCompact` hook wakes the session.

`clear` also works one of two ways:

- **With the mod.** When a hook record shows that the plugin's hooks run in the worker session, the server leaves a clear order for the session's session ID, a file under `~/.claude-session-pool/clear-orders/`, and types nothing. The plugin's mod in that session has Claude Code watch that directory and runs `/clear` once no turn is running. The result says that the command was delivered as a clear order. If the session ID has not changed 30 seconds after the order was written, `clear` reports that the order was written and not confirmed, removes it, and does not type the command instead. A mod that Claude Code loads again, as it does when a file under a `--plugin-dir` directory is saved, is told of no more changes until the session starts again, so `clear` reports the same for that session.
- **By typing.** With no such hook record, the server types `/clear` into the session's Terminal tab, as `compact` does, and the result says so.

Only `clear` has the first way. `compact`, `init`, `open`, `adopt`, `close`, `recycle`, `restore` and `task_dispatch` still use Terminal's scripting interface, or tmux for a dispatcher session the desktop app started.

## Task board

A pool keeps its tasks in a SQLite database of its own: `~/.claude-session-pool/pool-boards/<key>.sqlite`, or `~/.claude-session-pool/group-boards/<key>.sqlite` for a dispatcher session the desktop app started. Listing a missing board returns an empty list. Creating the first task creates the board, and every task stays on it. Only the plugin's servers write it, each change in one transaction through Node's built-in `node:sqlite`. A change that waits 5 seconds for another writer's lock is refused with an error and changes nothing, and so is every change to a file that is not a board this server reads.

A slot holds the task it was last given: it is on the task, or, after its worker session's `task_report`, has reported it. The task leaves the slot when the dispatcher session sets its status with `task_status`, and, once it is reported, when it is dispatched again or the slot is given another task. `clear`, `recycle`, `close` and `release`, and `open` on a slot whose session has ended, also take the task off the slot: a task the slot was on becomes `ready` or `pending` again, and one it has reported keeps its status.

**Each task has a conversation of its own.** `task_dispatch` gives a task to a worker in a new conversation, unless it sends the task back (below). A session that has just been opened goes on with it, as its conversation is still empty. Any other is ended, with what it still runs in the background, such as a development server, and another starts in the same window under the same name, with the model, effort and permission mode the slot was last opened or restored with. When no other session can start there, as in a window that you opened yourself, it gets a new window. For a worker that you opened yourself and the dispatcher adopted, the pool knows none of the three values, so Claude Code chooses them and the result says so. While a turn or a compaction runs in a session that it would have to end, the tool refuses. The conversation before is kept, and can be resumed for as long as Claude Code keeps its transcript.

When the new session stops at a question of Claude Code's, such as whether to trust the folder, the task is not dispatched and the error shows the question. Answer it in the worker's window and have the task dispatched again: it goes on in that session, and no other is started beside it until then.

When something is to be corrected, dispatch the task again to the worker that reported it. It then goes on in the conversation that reported it, also when that worker was cleared or has taken another task since. Once `task_status` has set the task, or when it goes to another worker, it gets a new one.

## Worker settings

The worker sessions that `init`, `open` and `recycle` open start with a model, an effort and a permission mode: by default `opus`, `auto` and `auto`, where the effort `auto` leaves the effort to Claude Code's own setting. To start them with others, set them in the desktop app (the settings button at the foot of its sidebar), which writes `~/.claude-session-pool/worker-settings.json`, or write that file yourself, for example:

```json
{ "version": 1, "model": "sonnet", "effort": "high", "permissionMode": "acceptEdits" }
```

Each value must be one the tools' `model`, `effort` and `permissionMode` arguments accept; the effort is one of `auto`, `low`, `medium`, `high`, `xhigh` and `max`. While the file cannot be read or holds a value that is not allowed, those three tools refuse with an error that names the file and what is wrong, and open nothing; a call that gives all three values does not read the file. `restore` starts a session with the values the call gives, or else those the roster recorded for its slot, and `task_dispatch` with those the roster recorded.

**Optional: skip tool approval for qualified Terminal workers.** In `/plugin configure cc-session-pool@cc-session-pool`, turn on **Bypass permission prompts for new Terminal workers using provider/model IDs**. It is off by default. With the option on, a new Terminal worker starts with `bypassPermissions` when the call omits `permissionMode`, the worker setting is `auto`, and the resolved model has a `provider/model` name. This includes qualified Claude model names. A session that `task_dispatch` starts for a new conversation goes by the call that opened its slot, or by a later `restore` that gave a `permissionMode`. Pass `permissionMode: "auto"` to keep normal approval for a particular worker. A change takes effect on the next eligible launch, including when the dispatcher is already running. Running workers keep their permission mode. The desktop app and `restore` do not apply this option.

## Running the dispatcher

The plugin gives the dispatcher session its tools, and its instructions to the dispatcher session begin with the dispatcher session's part in a run:

1. **Define the goal.** It makes your goal, scope and acceptance criteria clear, and takes them as they stand where a ticket or spec states them. An ambiguity that would change what is delivered, it decides under your authorization or confirms with you.
2. **Dispatch the implementation.** It hands each implementation task that can be accepted on its own, whole, to one worker session, even when there is only one ticket. That worker session implements, tests, fixes what review finds and delivers.
3. **Handle exceptions.** When a worker session reports a problem, or finds that a premise no longer holds, that the scope must change or that other tickets are affected, it checks the grounds and decides how to continue within its authorization. What needs new authorization is yours to decide.
4. **Accept the result.** It checks the delivered evidence against the acceptance criteria, back to the original sources. For a defect within the ticket it dispatches the task again to the worker that reported it and sends that worker the exact failing condition; when the worker delivers again, it checks the change and the criteria it affects. It merges under the authorization rules already in place.

Three things still come from the instructions you give it:

- how it dispatches: how many worker sessions run, and what a ticket's message carries;
- what it decides for you;
- where it stops.

**Where to put the instructions.** Worker sessions start in the same directory as the dispatcher session, so they read the same `CLAUDE.md`. Keep the dispatcher's instructions in a file of their own, for example `docs/dispatcher.md`. Then add one line to `CLAUDE.md`, such as: `If you have the tool mcp__plugin_cc-session-pool_pool__status, you are the dispatcher session: follow docs/dispatcher.md.` Only a dispatcher session has that tool. With the plugin's mod loaded, `claude-dispatcher --resume <session-id>` makes the ten pool tools and seven task board tools directly callable alongside `compact_self`, including when the conversation began in a session that is not a dispatcher session.

**How the work moves.**

- **Tickets go out by message.** The plugin does not send work to a worker session. The dispatcher session sends each ticket in a Claude Code message between sessions, addressed to the worker's name.
- **Reports come back the same way.** The worker session reports by message to the dispatcher session's name. That name is why the start-up command keeps it the same across restarts. A task handed out with `task_dispatch` ends with the worker session's `task_report`, of which the plugin's mod tells the dispatcher session.

An example `docs/dispatcher.md`, to adapt:

```markdown
# Dispatching

You are the dispatcher session. You hand tickets to worker sessions and check what they hand
back; the work itself is done in the worker sessions.

## The run

1. Open the worker sessions with `init`. Put each ticket on the task board with `task_create`,
   naming the tickets that block it.
2. Give each free worker one ticket whose blockers are done. `task_dispatch` gives the ticket a
   conversation of its own; clear no worker for that. Then send the worker one message with the
   text that `task_dispatch` returned and:
   - the ticket's path;
   - your session name, to report to;
   - what to hand back: the pull request, or why it stopped.
3. When a worker reports, check its result against the ticket's acceptance criteria. When one
   fails, dispatch the ticket to the same worker again, where it goes on in the conversation
   that reported it, and send the failing condition. When the result passes, set the ticket to
   `completed` with `task_status` and give the worker the next one.
4. To read pool status, call only `mcp__plugin_cc-session-pool_pool__status`. If that exact
   function is missing from the callable tools, report that pool status is unavailable and stop
   the lookup. If the lookup identifies a stuck worker, use `recycle` as needed.

## Decide yourself

Write each of these decisions, with its reason, into the pull request's description:

- which worker takes which ticket, and when to recycle a worker;
- what to do with a review finding that a worker leaves for a decision.

## Ask the owner, and wait

- anything that changes what a ticket or the spec asks for;
- merging a pull request;
- permissions, settings, installing software;
- deleting data, publishing anything outside the repository.

## Stay on course

- Hand out only the tickets that exist. Start no new work of your own. A problem outside
  every ticket becomes a note for the owner, not a new task.
- Deliver the tasks the requirements ask for first. A fix that does not affect the core
  function, such as a minor bug, is not a delivery target. List it in the pull request's
  description as an optional fix for after the delivery.
- Run at most <N> worker sessions at a time.
- When a ticket has failed <M> times, stop working on it and ask the owner.
- Stop and report to the owner, instead of working around the problem, when any of these
  happens:
  - every ticket is done;
  - a decision from "Ask the owner" comes up;
  - a worker is stuck again after a `recycle`.
```

## When a session compacts

Both handlers for `compact_self` check the latest model request's input tokens (uncached, cache-written and cache-read combined) against a floor. Below the floor, or when the count is unavailable, the tool refuses the request before scheduling compaction, typing `/compact` or arranging a wake, and its error states the floor. A count equal to the floor passes the size check.

The floor is the plugin's option `compact_self_min_input_tokens`: a whole number from 200,000 to 1,000,000, by default 300,000. Claude Code keeps the value you set in your user settings, `~/.claude/settings.json`, as `options.compact_self_min_input_tokens` of the entry `cc-session-pool@cc-session-pool` in `pluginConfigs`.

To change it in a session:

1. Type `/config`. Its search box has the focus: type `compact_self`, and the list shows the row `compact_self minimum input tokens · cc-session-pool` with the current value.
2. Press Enter to move to the row, and Enter again to open it.
3. Delete the number, type the new one without commas, such as `400000`, and press Enter. Claude Code saves it and goes back to the list, which shows the new value. A number outside the range, or one with commas, is refused with `It takes a number between 200000 and 1000000.`; Esc leaves without saving.

You can also edit and save **compact_self minimum input tokens** in `/plugin configure cc-session-pool@cc-session-pool`. The same range applies. To set the value at installation, run `claude plugin install cc-session-pool@cc-session-pool --config compact_self_min_input_tokens=<value>`; a number outside the range is refused there, and the plugin is installed without a value.

- **After a change.** Where the plugin's mod runs, the next call is checked against the new value. Saving a value loads the mod again at once in the session you saved it in, so a compaction that `compact_self` arranged there and that has not finished can leave that session compacted and not woken; change the value when no such compaction is pending. The description of `compact_self` states the floor the plugin's server was started with, and the server takes a new value only when it starts again, as it does when the session restarts, or when Claude Code reloads the plugin after `/plugin configure` has saved the value. A change in `/config` leaves the server running with the old value. Restart the session after a change. A conversation the restarted session resumes keeps the description it was already sent until it compacts.
- **A value that is not valid.** While the option holds a number that is not whole or lies outside the range, every call is refused with an error that names the option, the value and the valid range; the default is not used instead. `/config` and `--config` do not check that a number is whole. A value outside the range can only be written into the settings by hand, and it also keeps Claude Code from loading the plugin's mod, so `context_usage` and the rest of the mod's work are gone until the value is corrected.
- **No value.** Settings that hold an empty text for the option hold no value, and a server started by something other than the plugin gets none; both hold the default.

Two different things compact a conversation.

- **`compact_self`** runs only when the session's model calls it, and the model calls it when its instructions tell it to. The compaction runs when the current turn ends. Afterwards the session is woken: the model is handed `The compaction this session requested with compact_self has finished. This is not an error. Continue the work that was in progress.`, and it carries on from the summary.
- **Claude Code's own automatic compaction**, when the context window fills up, happens as it always does. The plugin neither starts it nor wakes the session after it.

So the timing belongs in the session's instructions, such as your `CLAUDE.md`. An example rule for a session that works through tickets and pull requests:

```markdown
## Compacting the context

When you have the tool `compact_self`, compact your own context with it at these points:

1. After the work has been split into tickets, before the first ticket starts.
2. After the test cases have been planned, before the first test is written.
3. Before the change is handed to an independent review.
4. Before delivery: pushing the branch and opening the pull request.
5. Before a merge.

At each of these points, first look at the size of your context: the input tokens of your latest
model request, uncached, cache-written and cache-read together (Claude Code's status line
gives this as `context_window.total_input_tokens`).
- When you have the tool `context_usage`, call it: it returns this number.
- Otherwise take it from your transcript, `~/.claude/projects/<project directory>/<session ID>.jsonl`
  (a Bash command sees the session ID as `$CLAUDE_CODE_SESSION_ID`). In its last `assistant`
  record that is not a subagent's, add up `input_tokens`, `cache_creation_input_tokens` and
  `cache_read_input_tokens` of `message.usage`. A record from before the current turn does not
  count.

Below 300,000 tokens, or when the size is unknown, skip compaction and continue.
At each point, take the size and decide before anything else. Until you have
decided, load no skill, read no reference document and do nothing else of that step: what you
read afterwards makes the size out of date, and if you compact, you load it all again when you
are woken.

Before compacting:
- commit everything;
- let no background command or subagent run;
- write down what the next step needs and no file holds yet.

Then call `compact_self` as the last step of the turn and end the turn. When you are woken,
reload the skills you use and carry on.

A subagent never calls `compact_self`: where the call is not refused, it compacts the session,
not the subagent.
```

One user's measurements over 30 days found that a compaction below 200,000 tokens, with 20 to 50 requests still to go, cost more than it saved. This example's threshold and the floor's default sit higher, at 300,000. A floor set above the threshold in your rules refuses the calls they make between the two.

## Development

```sh
pnpm install
pnpm verify    # typecheck, lint and tests, then the same checks for the desktop app, its Rust side included
pnpm --filter ./desktop test:e2e    # the desktop app's end-to-end suite, with its window hidden (desktop/e2e/README.md)
```

Three test files run only with `CLAUDE_SESSION_POOL_LIVE=1` set:

- `tests/claude-session-pool-plugin.live.test.ts` runs Claude Code's plugin validator on the plugin, and needs the `claude` program.
- `tests/claude-session-pool-context-usage.live.test.ts` starts two non-interactive Claude Code sessions that load the plugin from the clone, on the smallest model. One calls `context_usage`. The other is started with `--tools ""`, and the test checks that it has no `context_usage` and that Claude Code's debug log gives the reason. It needs the `claude` program and a login, and makes a few model requests.
- `tests/claude-session-pool.live.test.ts` opens real Terminal windows, and needs Terminal running. It also starts non-interactive Claude Code sessions that load the plugin from the clone, among them the start-up command's, against a stand-in for the model on the loopback interface, so no request leaves the Mac. That part needs the `claude` program, and `-t "the pool's tools in the model's requests"` runs it alone.

## Documentation

- [docs/specs/](docs/specs/README.md): the behaviour of each feature, its boundaries and the facts about Claude Code it rests on.
- [docs/adr/](docs/adr/): the decisions and the options they rejected.
- [docs/CONTEXT.md](docs/CONTEXT.md): the terms used throughout.
