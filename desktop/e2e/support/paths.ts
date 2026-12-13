// Where the end-to-end suite builds the test app and saves what a run shows.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const desktop = join(import.meta.dirname, "..", "..");

export const DESKTOP = desktop;
/** Cargo's target directory for the test build, apart from the one `tauri dev` builds into. */
export const TARGET = join(desktop, "src-tauri", "target", "e2e");
/** The test build of the app (`--features e2e`). */
export const APP = join(TARGET, "debug", "session-workspace");
/** The screenshots, the app's log and each run's record of what it watched; emptied when a run of the suite starts. */
export const OUTPUT = join(desktop, "e2e", "output");
/** The app's version, the first part of the identity the keeper it starts holds in its tmux session's `@sw-keeper`. */
export const APP_VERSION = /^version = "([^"]+)"/m.exec(readFileSync(join(desktop, "src-tauri", "Cargo.toml"), "utf8"))![1]!;
/** The form of the identity of the keeper the app starts: its version and a fingerprint of the keeper's files. */
export const KEEPER_IDENTITY = new RegExp(`^${APP_VERSION.replaceAll(".", "\\.")}\\+[0-9a-f]{16}$`);
