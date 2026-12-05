// Before the suite: builds the test app, so that every case drives the app of the code checked out.

import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { DESKTOP, OUTPUT, TARGET } from "./paths.ts";

export default function build(): void {
  rmSync(OUTPUT, { recursive: true, force: true });
  mkdirSync(OUTPUT, { recursive: true });
  const built = spawnSync(
    "pnpm",
    ["tauri", "build", "--debug", "--no-bundle", "--features", "e2e", "--config", "src-tauri/tauri.e2e.conf.json"],
    { cwd: DESKTOP, env: { ...process.env, CARGO_TARGET_DIR: TARGET }, stdio: "inherit" },
  );
  if (built.status !== 0) throw new Error(`The test build failed (${built.error?.message ?? `exit ${built.status}`}).`);
}
