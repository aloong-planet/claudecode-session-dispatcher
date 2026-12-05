# ADR-0008: The desktop app's end-to-end suite drives a test build of the app over WebDriver, with its window hidden

- Status: Accepted (2026-12-05)

## Context

The owner wants the desktop app driven, checked and photographed by a suite that runs while they work, without the app coming to the front, as agentshed's Electron suite runs. On macOS the app renders with WKWebView, which offers neither the Chrome DevTools Protocol nor a WebDriver tool of its own. The owner's own dispatchers run in the app's tmux server `session-dispatcher` ([ADR-0005](0005-app-managed-sessions-in-the-apps-own-tmux-server.md)) while such a suite runs.

## Options

1. **A test build of the app with WebdriverIO's `tauri-plugin-wdio-webdriver` pinned to `=2.0.0-next.1`, started with its window hidden, no Dock icon and no activation, on a private tmux server with a home and a stand-in `claude` of its own.**
2. `tauri-plugin-wdio-webdriver` 1.5.1 or `tauri-plugin-webdriver` 0.2.4. Rejected: their Linux dependency on webkit2gtk 2 pulls the app's whole lockfile down to Tauri 2.12, and 0.2.4 opens its port in every debug run with no check of who calls it.
3. Tauri's `tauri-driver`, or CrabNebula's driver. Rejected: the first does not support macOS, the second needs a paid key there.
4. The WebDriver plugin, or a tmux socket read from the environment, in the release build. Rejected: an automation port, or a way onto another tmux server, in the app the owner runs.
5. Driving the app in a visible window. Rejected by the owner on 2026-12-05: the app must not come to the front while a suite runs.

## Decision

We adopt option 1: only a build with the cargo feature `e2e` has the WebDriver plugin, takes its tmux socket from the environment and refuses to start without one or with `session-dispatcher`, starts without activation or a Dock icon, and runs animation frames from a timer in a hidden window. The suite builds it and runs every case against it, and a run fails when the app came to the front, the owner's tmux server is not the same process afterwards, or a process of the run still runs after its end.

## Consequences

- Positive: the suite runs while the owner works, and later changes show their interface in screenshots taken the same way; the release build compiles none of it and opens no port.
- Negative: the app depends on a pre-release, the only one that fits Tauri 2.13; it must move to 2.0.0 once released, and each Tauri upgrade waits for a release of the plugin that fits it.
- Negative: a hidden window is not what the owner sees: its document timeline does not advance, frames come only from the test build's timer, and `document.hasFocus()` is false, so behaviour that depends on focus, transitions or frame timing is not shown by the suite.
- Negative: depends on WKWebView taking a snapshot of a window that is not on screen, and on LaunchServices listing the test build under the process the suite started (measured on macOS 26, not documented).
- Negative: what keeps a run off the owner's tmux server are the refusals of the test build and of the harness; the check after a run sees the server process and the run's own leftover processes, so a session of the owner's that a run closed would not fail it.
- Neutral: the suite needs macOS, tmux and the Rust toolchain, and builds the test build before its cases.

## Sources

- `~/research/tauri-background-ui-testing/README.md`, measured on 2026-12-05 on macOS 26 (Darwin 25.0.0): 102 and 112 samples of the frontmost app without the app; WebDriver ready 1.8 s after launch; no `requestAnimationFrame` callback within 1.5 s in a hidden window, with or without the plugin's run-loop pump; no listening socket without `TAURI_WEBDRIVER_PORT`; 403 to a request with an `Origin` header or a foreign `Host`.
- crates.io dependencies of `tauri-plugin-wdio-webdriver`: 1.5.1 needs `tauri ^2.10.0` and `webkit2gtk ^2.0`, 2.0.0-next.1 needs `tauri ^2.13.0` and `webkit2gtk ^3`.
- https://v2.tauri.app/develop/tests/webdriver/: "macOS has no WKWebView driver tool available".
- Measured in the test build on 2026-12-05: a hidden window's `document.timeline.currentTime` stayed at 2198 ms over 1 s.
- The owner's choices of 2026-12-05: the plugin, once it met the requirements, and a test build of the app's own for it.
