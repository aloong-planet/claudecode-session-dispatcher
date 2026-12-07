# ADR-0013: The worker settings card lists models as Claude Code's /model picker does, asking the model gateway itself

- Status: Accepted (2026-12-07)

## Context

The owner chooses a worker session's model from a list, and the models a worker can use depend on the owner's Claude Code settings and, behind a model gateway such as Magpie, on what the gateway routes. Claude Code has no command that prints its `/model` list, and keeps the lists it fetches in cache files it does not document.

## Options

1. **Build the list from the public sources of Claude Code's `/model` picker, and request the model gateway's model list from the app itself, with the environment and credentials a worker session would get.**
2. Read Claude Code's own caches of the gateway's list and of the account's model catalog — rejected: they are undocumented files that may change with any release, and the gateway's list is there only after the owner turns on Claude Code's gateway discovery and a session has run, and holds only Claude models.
3. Request the gateway's list, and read the account's catalog cache only when connected to Anthropic directly — rejected: the direct half keeps the dependency on an undocumented cache.
4. A fixed list of model aliases — rejected: it leaves out the models a gateway routes, which the owner wants to choose from.

## Decision

We adopt option 1. The app uses Claude Code's public model settings and queries the owner's model gateway directly using the login environment and user-level settings. [session-workspace::US-004/AC-09 and session-workspace::US-004/AC-10](../specs/session-workspace.md) define the choices and when the app requests them.

## Consequences

- Positive: the models the owner set up in Claude Code and the models a gateway routes are both offered, without the owner turning on Claude Code's gateway discovery.
- Negative: the app follows the names of Claude Code's model settings; when Claude Code renames or adds one, the card's list differs from `/model` without any error until the app follows.
- Negative: opening the card can run the owner's configured `apiKeyHelper` on each gateway request that needs a credential. A helper failure prevents the gateway's models from appearing ([session-workspace::US-004/AC-10](../specs/session-workspace.md)).
- Negative: connected to Anthropic directly, the card offers the aliases and the settings' rows but not the account's full model catalog, which `/model` takes from an Anthropic endpoint the app cannot call.
- Negative: a project's own Claude Code settings are not read, so a project that sets another gateway sees the models of the user-level gateway in the card.
- Negative: depends on the gateway answering in the Anthropic model-list format ([session-workspace](../specs/session-workspace.md), “The model gateway's models”). Other response formats leave the gateway's models unavailable.
- Negative: not yet verified: that Claude Code lets the `env` of its user settings override the login shell's variables of the same name, as the app does.
- Neutral: models that are not Claude's are offered too; how they behave in Claude Code is up to the gateway and the capabilities it declares to Claude Code.

## Sources

- Claude Code 2.1.327 executable, `/model` picker and gateway discovery. Its gateway request uses `GET /v1/models?limit=1000` with a 3,000 ms timeout. Its own gateway catalog keeps only IDs matching `claude` or `anthropic`.
- https://code.claude.com/docs/en/model-config and https://code.claude.com/docs/en/llm-gateway (read 2026-12-07).
- Magpie 0.1.5751 at `127.0.0.1:3425`, `GET /v1/models` without credentials (2026-12-07): HTTP 200, ids of the form `<route>/<model>`, each with `display_name` and `owned_by`.
