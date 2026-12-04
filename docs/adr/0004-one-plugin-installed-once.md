# ADR-0004: The server, the hooks and the mod are one plugin, installed once at user scope and shipped with the desktop app

- Status: Accepted (2026-12-03)

## Context

Claude Code reads a tool server, a hook and a mod from different places, and the pool's features need all three in a session. The server is wanted in every session, the desktop app's included where the plugin is not installed. A plugin installed at user scope loads in every session of its user and can carry all three, and one listed by a marketplace added from a local directory is read in place.

## Options

1. **One Claude Code plugin, `cc-session-pool`, carries the server `pool`, the hooks and the mod, in the directory `plugin/`. The owner installs it once at user scope from a marketplace in the repository, and `--plugin-dir` loads it where that installation does not reach: the start-up command for the dispatcher session, and the desktop app, which ships the plugin with the files its server needs, for the sessions it starts.**
2. The hook in the user-level `settings.json` and a user-level MCP registration of the server. Rejected: installed separately, a session can have the server without the hook and is not woken, and the owner's settings must be edited.
3. Option 1 with the start-up command still passing the server by `--mcp-config`. Rejected: the same tool then has one name in a dispatcher session and another elsewhere.
4. Option 1 with the start-up command relying on the installed plugin alone. Rejected: without the installation a dispatcher session has no tools, so the command would have to refuse to start.
5. Option 1 installed by a symbolic link in `~/.claude/skills/` instead of a marketplace. Rejected: undocumented and unmeasured, and such a plugin's id `<name>@skills-dir` is treated differently by some management settings.
6. Option 1 with the repository's root as the plugin's directory. Rejected: Claude Code puts a plugin's `bin/` on the `PATH` of every session that has it, handing `claude-dispatcher` to all of them.
7. Option 1 with the app's sessions relying on the installation. Rejected by the owner on 2026-12-03: the app must work where the plugin is not installed.
8. Option 1 with the app shipping its server as one program that needs no Node. Not adopted by the owner on 2026-12-03: more work and a larger app.
9. Option 1 under the name `claude-session-pool`. Rejected by the owner on 2026-11-12: `claude plugin validate` refuses names starting with `claude-`, so it could not check the manifest, and a later Claude Code might refuse the name.

## Decision

We adopt option 1, as [claude-session-pool-plugin::CON-001](../specs/claude-session-pool-plugin.md), [claude-session-pool-startup::REQ-002](../specs/claude-session-pool-startup.md) and [session-workspace::CON-003](../specs/session-workspace.md) state.

## Consequences

- Positive: a session with the tool has the hooks and the mod too, and a tool has the same name in every session.
- Positive: a plugin listed in a marketplace added from a local directory is used in place, so a change in the repository reaches every session started after it.
- Negative: every tool is renamed to `mcp__plugin_cc-session-pool_pool__<tool>`, so permission rules and written procedures that name a tool must follow.
- Negative: the start-up command decides whether to load the plugin itself from the output of `claude plugin list --json`, which Claude Code's documentation does not state as a stable interface (measured on 2.1.322). Output it cannot read makes it load the plugin with `--plugin-dir` and say why, so the dispatcher session keeps its tools.
- Negative: once the plugin is installed, every Claude Code session of the user runs the plugin's hook at each start, clear and compaction.
- Negative: the plugin works only where Claude Code uses it in place, because the programs its declarations run and the server's packages lie outside the plugin's directory; a marketplace from which Claude Code copies the plugin, such as one on a git host, does not work.
- Negative: the desktop app's sessions need Node on the Mac, which the app checks for ([session-workspace::US-001/AC-02](../specs/session-workspace.md)).
- Negative: not yet verified: that a session given the app's copy with `--plugin-dir` on a Mac where the plugin is also installed loads one copy ([session-workspace::CON-003](../specs/session-workspace.md)).
- Neutral: the app's sessions run the copy the app was built with, which can differ from the installed one.
- Neutral: the plugin and its marketplace are not named after the product; the repository, specs, package and `~/.claude-session-pool/` keep the name `claude-session-pool`.
- Neutral: the installation at user scope is the owner's step and writes to their Claude Code settings.

## Sources

- `~/research/claude-code-session-pool/automating-dispatcher-session-pool.md`, sections 3.11 and 3.12, on Claude Code 2.1.322.
- Claude Code documentation on hooks, MCP and plugins under `https://code.claude.com/docs/en/`, read on 2026-11-11.
- The owner's choices of 2026-11-11, 2026-11-12, 2026-11-13 and 2026-12-03, each made among options put with their costs.
