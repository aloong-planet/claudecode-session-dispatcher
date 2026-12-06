// A W3C WebDriver client for the test build's WebDriver server (tauri-plugin-wdio-webdriver), with the few commands
// the suite uses.

import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

export class WebDriver {
  private readonly session: string;
  private readonly base: string;

  private constructor(base: string, session: string) {
    this.base = base;
    this.session = session;
  }

  /** A session with the app listening on `port`, once its server answers; gives up when `gone` holds or after `timeoutMs`. */
  static async connect(port: number, gone: () => boolean, timeoutMs: number): Promise<WebDriver> {
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const { sessionId } = (await command(base, "POST", "/session", { capabilities: {} })) as { sessionId: string };
        return new WebDriver(base, sessionId);
      } catch (error) {
        if (gone()) throw new Error("The app ended before its WebDriver server answered.", { cause: error });
        if (Date.now() > deadline) throw new Error(`The app's WebDriver server did not answer within ${timeoutMs} ms.`, { cause: error });
        await sleep(250);
      }
    }
  }

  /** Runs `script` as the body of a function given `args` in the page, and returns what it returns, a promise awaited. */
  execute<T>(script: string, ...args: unknown[]): Promise<T> {
    return this.command("POST", "/execute/sync", { script, args }) as Promise<T>;
  }

  /** Clicks the element `css` selects, as a pointer would. */
  async click(css: string): Promise<void> {
    const found = (await this.command("POST", "/element", { using: "css selector", value: css })) as Record<string, string>;
    await this.command("POST", `/element/${found[ELEMENT]}/click`, {});
  }

  /** Clears the field `css` selects and types `text` into it, key by key. */
  async type(css: string, text: string): Promise<void> {
    const found = (await this.command("POST", "/element", { using: "css selector", value: css })) as Record<string, string>;
    await this.command("POST", `/element/${found[ELEMENT]}/clear`, {});
    await this.command("POST", `/element/${found[ELEMENT]}/value`, { text });
  }

  /**
   * Saves a PNG of the window's web view at `path`. A hidden window's document timeline does not advance, so a CSS
   * transition would stay at its start: those that end are finished first.
   */
  async screenshot(path: string): Promise<void> {
    await this.execute(
      "for (const animation of document.getAnimations()) if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();",
    );
    writeFileSync(path, Buffer.from((await this.command("GET", "/screenshot")) as string, "base64"));
  }

  /** Gives the window the outer size `width` × `height` in points. */
  async resize(width: number, height: number): Promise<void> {
    await this.command("POST", "/window/rect", { width, height });
  }

  /**
   * What `script` returns once `done` holds for it, polled until `timeoutMs` has passed; then its last value, which the
   * caller's expectation reports.
   */
  async waitFor<T>(script: string, done: (value: T) => boolean, timeoutMs = 20_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await this.execute<T>(script);
      if (done(value) || Date.now() > deadline) return value;
      await sleep(250);
    }
  }

  /** Closes the window as its close button does: the app's handlers of a close request run first. */
  async closeWindow(): Promise<void> {
    await this.command("DELETE", "/window");
  }

  async quit(): Promise<void> {
    await command(this.base, "DELETE", `/session/${this.session}`);
  }

  private command(method: string, path: string, body?: object): Promise<unknown> {
    return command(this.base, method, `/session/${this.session}${path}`, body);
  }
}

async function command(base: string, method: string, path: string, body?: object): Promise<unknown> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = (await response.json()) as { value: unknown };
  if (!response.ok) throw new Error(`WebDriver ${method} ${path} answered ${response.status}: ${JSON.stringify(reply.value)}`);
  return reply.value;
}
