# ADR-0017: A hook tells the app that a turn has ended, and a small model whether the owner has to act while background work still runs

- Status: Accepted (2027-01-02)

## Context

The desktop app marks a session that has ended its turn until the owner has seen it ([session-workspace-waiting](../specs/session-workspace-waiting.md)). Sessions often end a turn while a command they started still runs: some go on by themselves once it ends, others wait for the owner, and Claude Code lists both as `busy`. The owner wants the app told at once, and the mark to be right.

## Options

1. **The app gives the dispatchers and standalone sessions it starts a hook that writes down how each turn ended and tells the app over its local socket; where background work still runs, the app has the owner's Claude Code ask the model `haiku` who acts next.**
2. Mark every end of a turn at once, whatever still runs. Rejected: of the turns that ended so, about four in five went on by themselves, and each would have been a false mark.
3. Mark a session only once Claude Code lists it as `idle`. Rejected: a session that waits for the owner beside a development server is never listed so, and would never be marked.
4. Mark a session that has stayed `busy` without a new response for 10 minutes. Rejected: the mark comes late, and is false for every test run or wait for CI that takes longer.
5. Claude Code's notification `idle_prompt` or the status it reports to the terminal. Rejected: the one comes a minute late and for both kinds alike, the other shows both as working.
6. Tell the kinds apart by rules on the command's name or the message's words. Rejected by the owner's standing rule that a judgement of meaning is a model's: no list of words covers what a message can ask.

## Decision

We adopt option 1. The model is asked only when a turn has ended with background work still running; a turn without it, and one that an error ended, need no model. When the model gives no answer, the session is marked and the window says that its background work still runs.

## Consequences

- Positive: the app learns of the end of a turn at the moment, without polling for it or watching files, as [ADR-0014](0014-the-app-learns-of-board-changes-through-a-queue-of-its-own.md) has it for the task boards.
- Positive: a lost message loses nothing, since the app also reads the written-down ends when it refreshes its sidebar.
- Negative: the model can be wrong: a wrong mark costs the owner a look, and a missing one leaves the session unmarked until its background work ends. Nothing is done in a session on the model's answer.
- Negative: each question takes about 3 seconds and some of the owner's Claude usage, and sends the session's last message and its running commands once more to the service the session itself uses.
- Negative: a standalone session, which loads no plugin, starts with a hook of the app's. The hook only writes the record and sends the message.
- Negative: sessions that an earlier version of the app started have no such hook until they are started again, and neither have any while the owner's settings turn hooks off; they are marked only once listed as `idle`.
- Negative: relies on Claude Code listing a session as `busy` while its background command runs, and on hooks given with `--settings` running beside the owner's (measured on 2.1.354, not documented); were the first to change, such sessions would be marked without the model being asked.
- Negative: not yet verified: how well the model judges turns that end with subagents running in the background.
- Neutral: worker sessions get no such hook, since a worker that stops is neither marked nor counted.

## Sources

- The owner's choice of 2027-01-02 among options put with their costs.
- Claude Code documentation, [Hooks reference](https://code.claude.com/docs/en/hooks), "Stop input": `background_tasks` and `session_crons` "let hooks distinguish "session is done" from "session is paused waiting for background work to wake it back up"".
- Transcripts of 30 days on the owner's Mac: about 1,830 turns ended with a shell command and no subagent running; 1,424 went on by themselves, 387 when the owner wrote.
- Measured 2027-01-02, Claude Code 2.1.354: `haiku` agreed with a person's reading in 106 of 107 such ends of a turn, in a median of 2.9 s and at most 8.8 s, for about $0.0004 each.
