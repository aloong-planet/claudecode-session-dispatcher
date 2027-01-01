// Waiting in the end-to-end cases for what the app or its tmux server does on its own.

/** Whether `holds` came to hold within `ms`, 10 s by default. */
export async function waitUntil(holds: () => boolean, ms = 10_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!holds()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}
