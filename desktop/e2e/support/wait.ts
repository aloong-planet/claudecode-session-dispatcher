// Waiting in the end-to-end cases for what the app or its tmux server does on its own.

/** Whether `holds` came to hold within 10 s. */
export async function waitUntil(holds: () => boolean): Promise<boolean> {
  const deadline = Date.now() + 10_000;
  while (!holds()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}
