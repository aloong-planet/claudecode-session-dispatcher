Project facts that apply across skills are in `capabilities.toml` at the repository root.

## Agent skills

### Issue tracker

Tickets are local files under `docs/.workings/<slug>/issues/`. See `docs/agents/issue-tracker.md`.

### Documentation layout

Single context: one `docs/CONTEXT.md`, decisions in `docs/adr/`. See `docs/agents/docs-layout.md`.

## Desktop app

Before changing the desktop app's interface, read `desktop/e2e/README.md`: its end-to-end suite shows the change with the window hidden, and a run never uses the tmux socket `session-dispatcher`, on which the owner's dispatchers run.
