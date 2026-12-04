/** What `read` returns once it returns something, checked every 100 ms for up to 10 seconds; fails with `what` after that. */
export async function eventually<T>(read: () => T | undefined, what: string): Promise<T> {
  return eventuallyAsync(() => Promise.resolve(read()), what);
}

/** As `eventually`, for a check that is itself asynchronous. */
export async function eventuallyAsync<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}
