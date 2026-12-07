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

We adopt option 1. The card lists, in this order, the model aliases (a family shown as the model Claude Code's per-family override names), Claude Code's custom model option, the rows of the `modelPicker` setting, and every model the gateway's `GET /v1/models` returns; Claude Code's `availableModels` setting then filters them. The app reads these, the gateway's address and its credentials from the owner's login shell and from the owner's user-level Claude Code settings, which take precedence, and runs the settings' `apiKeyHelper` for a token as Claude Code does. A base URL on Anthropic's own host counts as no gateway.

## Consequences

- Positive: the models the owner set up in Claude Code and the models a gateway routes are both offered, without the owner turning on Claude Code's gateway discovery.
- Negative: the app follows the names of Claude Code's model settings; when Claude Code renames or adds one, the card's list differs from `/model` without any error until the app follows.
- Negative: without a token in the environment, each opening of the card runs the owner's `apiKeyHelper` once.
- Negative: connected to Anthropic directly, the card offers the aliases and the settings' rows but not the account's full model catalog, which `/model` takes from an Anthropic endpoint the app cannot call.
- Negative: a project's own Claude Code settings are not read, so a project that sets another gateway sees the models of the user-level gateway in the card.
- Negative: depends on the gateway answering in the Anthropic model-list shape, a `data` array of objects with `id` and optional `display_name` (Claude Code's own gateway description, 2.1.327; measured on Magpie 0.1.5751).
- Negative: not yet verified: that Claude Code lets the `env` of its user settings override the login shell's variables of the same name, as the app does.
- Neutral: models that are not Claude's are offered too; how they behave in Claude Code is up to the gateway and the capabilities it declares to Claude Code.

## Sources

- Claude Code 2.1.327, read from its executable: gateway discovery requests `<ANTHROPIC_BASE_URL>/v1/models?limit=1000` with a bearer token from `ANTHROPIC_AUTH_TOKEN` or `apiKeyHelper`, `x-api-key`, `anthropic-version: 2023-06-01` and `ANTHROPIC_CUSTOM_HEADERS`, times out after 3,000 ms, keeps only ids matching `claude` or `anthropic`, and skips a first-party host; the `/model` picker adds the custom model option, the gateway's models, the `modelPicker` rows and the per-family overrides to its built-in rows.
- https://code.claude.com/docs/en/model-config and https://code.claude.com/docs/en/llm-gateway (read 2026-12-07).
- Magpie 0.1.5751 at `127.0.0.1:3425`, `GET /v1/models` without credentials (2026-12-07): HTTP 200, ids of the form `<route>/<model>`, each with `display_name` and `owned_by`.
