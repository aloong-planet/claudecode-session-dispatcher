// What the end-to-end cases of more than one feature read from the app's window and ask of it.

import type { Run } from "./run.ts";

/** The labels of the sidebar's rows, top to bottom. */
export const ROW_LABELS = "return [...document.querySelectorAll('button.swdesk-row')].map((row) => row.getAttribute('aria-label'))";

/** Starts a dispatcher through the app's own command, as its creation card does. */
export async function startDispatcher(run: Run, folder: string, name: string): Promise<void> {
  await run.driver.execute(
    "return window.__TAURI_INTERNALS__.invoke('start_dispatcher', { path: arguments[0], name: arguments[1], cols: 100, rows: 30 })",
    folder,
    name,
  );
}
