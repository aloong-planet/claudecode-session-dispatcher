# Dispatchers started outside their folder

Spec: [session-workspace-creation](../specs/session-workspace-creation.md), session-workspace-creation::US-001/AC-01, and [session-workspace](../specs/session-workspace.md), session-workspace::REQ-001/AC-01.

## What happened

- Two dispatchers started from the creation card ran Claude Code in a project of the owner's that neither was started from.
- The app had recorded the right folder for each.
- The owner's own dispatcher, started earlier on the same server, was in its folder.

## Causal chain

1. The app's tmux server starts in whatever folder the app runs in, and keeps that folder as its own working directory. It outlives the app.
2. During development the app runs from a worktree. That worktree was removed after its branch merged, while the server went on running.
3. Under tmux 3.8, a server whose working directory is gone starts every new session in that missing folder. It ignores the folder given with `new-session -c`, even an absolute one.
4. The owner's login shell therefore started without a working directory. grml's zsh configuration then changed to the first directory of its saved directory stack, the last one the owner had visited. Its step back to the previous directory failed, since that directory was missing.
5. The shell replaced itself with Claude Code, which ran in that last-visited directory.

## Why the checks did not catch it

- Every dispatcher test starts a new tmux server from the test's own working directory, which exists for the whole test. No test removes the folder a server was started in.
- The first desktop delivery took its screenshots before the worktree was removed. The folder the server had been started in still existed then.

## Defences now in place

- Every tmux command the app runs to start, list or switch sessions, including the one that starts the server, now starts in `/`. The attach that connects the window's terminal to a session is left as it was.
- A test starts a dispatcher, removes the folder the server was started in, and starts a second dispatcher. It checks that the second runs in its own folder. It fails without the fix (the stand-in found no working directory) and runs in its own test binary, since it changes the process's working directory.
