// Before the suite: builds the test app, so that every case drives the app of the code checked out.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { DESKTOP, OUTPUT, TARGET } from "./paths.ts";

/**
 * The test build's identifier, one of this checkout's own. The app lets one instance run for each identifier, so the
 * test builds of two checkouts never end one another's app, and neither meets the owner's installed app.
 */
export function testIdentifier(desktop: string): string {
  const checkout = createHash("sha256").update(realpathSync(desktop)).digest("hex").slice(0, 8);
  return `io.github.aloong-planet.session-dispatcher.e2e-${checkout}`;
}

export default function build(): void {
  rmSync(OUTPUT, { recursive: true, force: true });
  mkdirSync(OUTPUT, { recursive: true });
  const built = spawnSync(
    "pnpm",
    [
      "tauri", "build", "--debug", "--no-bundle", "--features", "e2e",
      // Later configurations override earlier ones.
      "--config", "src-tauri/tauri.e2e.conf.json", "--config", JSON.stringify({ identifier: testIdentifier(DESKTOP) }),
    ],
    { cwd: DESKTOP, env: { ...process.env, CARGO_TARGET_DIR: TARGET }, stdio: "inherit" },
  );
  if (built.status !== 0) throw new Error(`The test build failed (${built.error?.message ?? `exit ${built.status}`}).`);
}
