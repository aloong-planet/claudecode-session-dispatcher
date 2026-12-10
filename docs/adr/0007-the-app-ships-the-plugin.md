# ADR-0007: The desktop app ships the plugin, and its dispatchers and their workers start with that copy and the owner's option values

- Status: Accepted (2026-12-10)

## Context

The desktop app's dispatchers and their workers need the pool's server, hooks and mod also on a Mac where the plugin is not installed ([session-workspace::CON-003](../specs/session-workspace.md)). Where it is installed, a session must not load it twice, and the owner sets the plugin's options for the installed plugin, which Claude Code does not hand to a copy loaded with `--plugin-dir`. The plugin's server runs on Node from packages beside the plugin's directory ([ADR-0004](0004-one-plugin-installed-once.md)).

## Options

1. **The app ships the plugin with the files its server needs; its dispatchers and their workers start with `--plugin-dir` on that copy and, through `--settings`, with the option values the owner stored for the installed plugin. A standalone session starts without the plugin.**
2. The app's dispatchers and workers relying on the installation. Rejected by the owner on 2026-12-03: the app must work where the plugin is not installed.
3. The app shipping its server as one program that needs no Node. Not adopted by the owner on 2026-12-03: more work and a larger app.
4. Option 1 with the app's copy reading only the option values stored for that copy. Rejected by the owner on 2026-12-04: the owner would set each option in two places.

## Decision

We adopt option 1, as [session-workspace::CON-003](../specs/session-workspace.md) and [session-workspace::CON-004](../specs/session-workspace.md) state.

## Consequences

- Positive: the app's dispatchers and workers have the pool's tools, hooks and mod whether or not the plugin is installed, under the same tool names.
- Positive: the owner sets an option once, for the installed plugin, and it holds in the app's dispatchers and workers too.
- Negative: the app's dispatchers and workers need Node on the Mac, which the app checks for ([session-workspace-creation::US-001/AC-02](../specs/session-workspace-creation.md)); a standalone session needs none ([session-workspace-creation::US-006/AC-05](../specs/session-workspace-creation.md)).
- Negative: the app relies on two behaviours of `--plugin-dir` that Claude Code's documentation does not state: where the plugin is also installed, the session loads the app's copy alone, and it reads that copy's option values from the entry `cc-session-pool@inline` (measured on 2.1.327).
- Negative: the app passes the values stored in the owner's user settings only; a value set for the plugin in another settings file does not reach the app's dispatchers and workers.
- Neutral: the app's dispatchers and workers run the copy the app was built with, which can differ from the installed one.

## Sources

- The owner's choices of 2026-12-03 and 2026-12-04, each made among options put with their costs.
- Measured on a private tmux server with Claude Code 2.1.327, the plugin installed: a session given a copy with `--plugin-dir` listed the server once and ran the copy's; values passed with `--settings` under `cc-session-pool@inline` reached the copy's server, those under `cc-session-pool@cc-session-pool` did not.
