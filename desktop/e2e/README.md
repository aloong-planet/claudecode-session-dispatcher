# The desktop app's end-to-end suite

```sh
pnpm --filter ./desktop test:e2e    # from the repository root; `pnpm test:e2e` in desktop/
```

It builds the app's test build, then runs each case against it with the window hidden: the app never comes to the front and shows no Dock icon, so the Mac stays usable while it runs. It saves screenshots, the app's log and what each run watched in `desktop/e2e/output/`, and exits non-zero when the build, a case or a run's checks fail. It needs macOS, tmux on the PATH and the Rust toolchain.

Whichever way a run ends, at its end, on a failed start or when the suite is interrupted (Ctrl-C), it ends the app and its private tmux server and removes its folder; only a suite killed with SIGKILL leaves them running.

## Never the owner's tmux server

A run must never use the tmux socket `session-dispatcher`: the owner's own dispatchers run on it, and closing its sessions or restarting its server ends their work. Every run has a private tmux server, a home folder and a temporary folder (`TMPDIR`) of its own, so that the app's board socket is never the owner's app's. The suite checks this on three levels:

- The test build refuses to start without a socket name in `SESSION_WORKSPACE_E2E_SOCKET`, or with `session-dispatcher` (`src-tauri/src/e2e.rs`).
- The harness refuses such a name for any tmux command it runs (`support/guards.ts`).
- At the end of a run, the owner's tmux server must be the same process as before, found in the process table without a command sent to it, and no process of the run may still run, such as a session the run opened on that server. The app must also never have been the frontmost app in the samples taken every 100 ms. Any of these fails the run.

In a command line `tmux` is the owner's own by design ([session-workspace-command-line::REQ-002](../../docs/specs/session-workspace-command-line.md)), so the app gives those of a run a folder of the run's own for tmux's sockets, which `SESSION_WORKSPACE_E2E_TMUX_FOLDER` names; without it the test build opens none. No case types a tmux command that ends anything into a command line, such as `kill-server`, even so.

## No real Claude Code

The app runs `claude` from the PATH its owner's login shell sets up, so a run starts the app with a PATH of its own whose `claude` is a stand-in (`support/stand-in-claude.ts`). The stand-in prints a scripted screen for each session, keeps the conversation a session resumes with `--resume`, gives a new one the session ID that `--session-id` names, and lists the sessions in scripted states, as `claude agents --json` does. The PATH also holds a link to the suite's own `node` program alone, with which the app runs the plugin's command. A login shell puts the system's directories first, where another `node` may be (on the owner's Mac `/usr/local/bin/node` leads to an old Node of nvm's), so the run's home has profiles that put the run's own directory first again. Before the app starts, the run checks that the `claude` the app would find is the stand-in and the `node` its own link. Keep the owner's directories, such as Homebrew's or nvm's, out of a run's PATH.

## The test build

`pnpm tauri build --debug --no-bundle --features e2e --config src-tauri/tauri.e2e.conf.json`, into `src-tauri/target/e2e/`. Only the `e2e` feature adds the WebDriver plugin (`tauri-plugin-wdio-webdriver`), the socket from the environment, the folder from the environment for the sockets of `tmux` typed in a command line, the folders the creation card's list of known projects leaves out in place of macOS's temporary folders (a run's own folders are in one), the quiet start and animation frames from a timer: a hidden window's web view runs no `requestAnimationFrame` callbacks, on which the terminal draws. Its window is built with `vite build --mode e2e` (`src-tauri/tauri.e2e.conf.json`), which adds the switch `window.sessionWorkspaceTestSwitch` (`src/throwSwitch.ts`): a case makes a part of the window, the window's own code outside the parts or one of the computations it names throw while the window is drawn, or the window's code throw from a timer and reject a promise. The release build has none of them. The guard against a second start of the app goes by the app's identifier, so the suite builds with a second `--config` that gives the test build an identifier of its checkout's own (`support/build.ts`): runs from two checkouts at once never end one another's app, and none meets the owner's installed app. In the test build the guard writes a line to the app's log instead of bringing the hidden window to the front. The WebDriver server listens only when the app is started with `TAURI_WEBDRIVER_PORT`, only on 127.0.0.1, and refuses requests with an `Origin` header or a foreign `Host`.

## Writing a case

- Start dispatchers through the app's own command, from the page: `window.__TAURI_INTERNALS__.invoke('start_dispatcher', …)`, and standalone sessions likewise with `start_standalone`. The tmux server then has the server options the app gives its own. Either command shows the session it started in the app's terminal without the window selecting it: select a session in the window before reading the detail area or the terminal.
- Type into the session the window shows with `typeInTerminal()` (`support/window.ts`). `typeAtFocus()`, `pressAtFocus()` and `pasteAtFocus()` go to whatever has the keyboard focus, such as the command line in the drawer.
- A command line runs the owner's login shell on the profiles in the run's home. Give these a prompt of their own before a case opens one: the system's names the owner and their Mac, which would be on the screenshots.
- The terminal follows a resize of the window or a selection only after a moment, up to about 0.3 s in the test build. Wait until it shows the screen the case expects before asserting on it or taking a screenshot.
- Once the window has refreshed, the run's tmux server also holds the app's keeper: a tmux session with `@sw-keeper` set, running the plugin's keeper under the run's `node`. A case that lists or counts the server's sessions or panes leaves it out with `-f '#{==:#{@sw-keeper},}'`; `keeperOptions()` lists each session's `@sw-keeper`.
- Open workers as the plugin's pool does with `openWorkers()` (`support/pool.ts`).
- Script each session's screen and state, and what a waiting one waits for, in the scenario given to `Run.start`, or make `claude agents --json` fail with `listingFails`. `setStatus()` puts a session in another state while the run goes on, as when its turn starts or ends, and `conversation()` gives the ID of its conversation, which names its activity record. `goTo()` takes a session to another conversation, as `/resume` does, and `moveToBackground()` to one in the background, as ← does. The stand-in writes no transcript, and the app records no conversation without one: `converse()` (`support/pool.ts`) writes it and has the app record it, and `addToTranscript()` adds what is said from then on, with the prompts and responses of `said`.
- Give a dispatcher a task board with `TaskBoard` from the repository's `src/`, as the plugin's server does: `liveBoard()` gives it the run's board socket, so that the app hears of each change, and `temporaryBoard()` does not.
- Start a run with `tmuxHidden` for an app that finds no tmux; `revealTmux()` puts tmux on its PATH. `hideClaude()` takes the stand-in `claude` off the app's PATH, and stops the run if the app would then find another `claude`. `hideNode()` does the same with the run's own `node`, as on a Mac without Node. `closeApp()` closes the app's window, as its close button does, and waits for the app to quit on its own; `openApp()` opens it again on the run's tmux server; `restartApp()` does both. The run's check of the frontmost app covers each start. `sessionsStarted()` lists each session the stand-in `claude` was started for, ended or not.

What the hidden window changes:

- Its document timeline does not advance, so CSS transitions and animations stay where they started. `WebDriver.screenshot` finishes those that end before it takes the picture; a looping one shows its first frame. Smooth scrolling does go on.
- Its timers stand still while other programs keep the processors busy, until a script runs in the page (up to 27 s beside 20 busy processes on 10 processors), and with them its refreshes. Wait for what a refresh brings with `driver.waitFor`, whose script runs in the page each time, or ask for the look, as `recordedConversation()` does (`support/pool.ts`), not with `waitUntil` on a file.
- Its animation frames, which come from the test build's timer, soon come only once a second. A case that follows a movement from frame to frame takes them into its own hand: `holdFrames()`, `window.__frames.next()` and `releaseFrames()` in `session-workspace.e2e.ts`.
- A closed drop-down's list stays in the page, its leaving animation never ending: read the newest list (`NEWEST_OPTIONS` in `support/window.ts`).
- A screenshot is the whole web view, which is taller than the page by the window's title bar: the strip below the page is the web view's background, not the app.
- Its page does not have the focus (`document.hasFocus()` is false). `standInFront()` (`support/window.ts`) tells the page that it has, for what the window does only while it is in front; that WebKit tells it so then is not what a case can show.
- A case cannot show a flash to the front shorter than the 100 ms sampling.
