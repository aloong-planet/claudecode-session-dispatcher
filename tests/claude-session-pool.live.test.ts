/**
 * Live checks, run only when CLAUDE_SESSION_POOL_LIVE=1 is set: the Terminal adapter against the real Terminal
 * application, and the pool's tools in the model requests of real Claude Code sessions.
 *
 * The Terminal adapter's checks open real windows, so they need a Mac with Terminal running. A window runs `support/keylogger.ts`, or a
 * program that ends at once, instead of Claude Code, so no session is started.
 *
 * It checks which Terminal window is in front, so it fails if a person switches Terminal windows while it runs.
 * A new window takes the keyboard for a moment: keystrokes a person types just then land in it, and the test
 * then fails on the keys it received. The second test moves the window whose program ended to just behind the
 * front window, which leaves the front window as it was.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/adapters/exec.ts";
import { SystemProcesses } from "../src/adapters/processes.ts";
import { TerminalApp } from "../src/adapters/terminal-app.ts";
import { StartOrders } from "../src/start-orders.ts";
import { eventually, eventuallyAsync } from "./support/eventually.ts";
import { pluginDirectory, repository } from "./support/plugin-processes.ts";
import { cleanUpTemporaryDirectories, temporaryDirectory } from "./support/temporary.ts";

const keylogger = join(dirname(fileURLToPath(import.meta.url)), "support", "keylogger.ts");

const frontWindowId = async () => Number((await run("osascript", ["-e", 'tell application "Terminal" to id of front window'])).trim());
const terminalWithOrdersIn = (home: string) => new TerminalApp(run, new SystemProcesses(run), new StartOrders(join(home, "state"), () => Date.now()));

describe.skipIf(process.env.CLAUDE_SESSION_POOL_LIVE !== "1")("Terminal, live", () => {
  it("opens a window in a directory, keeps the earlier window in front, types a command after an interrupt and a text without one, and closes the window", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "claude-session-pool-")));
    const directory = join(home, `a "live" dir`);
    mkdirSync(directory);
    const log = join(home, "keys.log");
    const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
    const terminal = terminalWithOrdersIn(home);
    const frontBefore = await frontWindowId();
    let windowId: number | undefined;
    try {
      const opened = (await terminal.open({ directory, argv: [process.execPath, keylogger, log], slot: "w1" }))!;
      windowId = opened.windowId;
      expect(await frontWindowId()).toBe(frontBefore);
      expect(windowId).not.toBe(frontBefore);

      const ready = await eventually(() => lines()[0], "the program to start");
      expect(ready).toBe(`ready ${directory}`);

      const tab = await terminal.findTab(opened.tty);
      expect(tab).toEqual({ windowId, tab: 1, tabCount: 1 });

      await terminal.typeCommand(tab!, "/clear");
      expect(await frontWindowId()).toBe(frontBefore);
      const typed = await eventually(() => {
        const received = lines().slice(1).join("");
        return /0[da]$/.test(received) ? received : undefined;
      }, "the typed command");
      expect(typed.slice(0, -2)).toBe(`03${Buffer.from("/clear").toString("hex")}`);

      const chunksBefore = lines().length;
      await terminal.typeText(tab!, "/compact");
      const text = await eventually(() => {
        const received = lines().slice(chunksBefore).join("");
        return /0[da]$/.test(received) ? received : undefined;
      }, "the typed text");
      expect(text.slice(0, -2)).toBe(Buffer.from("/compact").toString("hex"));

      expect(await terminal.lastLines(tab!)).toContain("keylogger ready");

      await terminal.typeCommand(tab!, "quit");
      await eventually(() => (lines().join("").includes(Buffer.from("quit").toString("hex")) ? true : undefined), "the program to end");
      await new Promise((resolve) => setTimeout(resolve, 500));
      await terminal.close(windowId);
      expect(await terminal.findTab(opened.tty)).toBeUndefined();
      windowId = undefined;
    } finally {
      if (windowId !== undefined) await terminal.close(windowId).catch(() => undefined);
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  // task-conversation::REQ-002/AC-01, docs/specs/task-conversation.md, "A worker's window in Terminal"
  it("starts the next program where the last one ran: the window keeps its device, its place and its index, the front window stays, and the window closes after it without a question", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "claude-session-pool-")));
    const log = join(home, "keys.log");
    const starts = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("ready")).length : 0);
    const terminal = terminalWithOrdersIn(home);
    const processes = new SystemProcesses(run);
    const launch = { directory: home, argv: [process.execPath, keylogger, log], slot: "w1" };
    const { windowId, tty } = (await terminal.open(launch))!;
    const facts = async () =>
      (await run("osascript", ["-e", `tell application "Terminal" to {tty of tab 1 of window id ${windowId}, bounds of window id ${windowId}, index of window id ${windowId}, count of windows, id of front window}`])).trim();
    const keyloggerPid = async () => (await processes.onTty(tty)).find((left) => left.command.endsWith("node"))?.pid;
    try {
      await eventually(() => (starts() === 1 ? true : undefined), "the first program to start");
      const first = (await keyloggerPid())!;
      const before = await facts();

      const next = await terminal.prepare({ pid: first, tty }, launch);
      processes.terminate(first);
      await eventually(() => (starts() === 2 ? true : undefined), "the next program to start");

      expect(await facts()).toBe(before);
      expect(await next!.cancel()).toBe(false);
      const second = (await keyloggerPid())!;
      expect(second).not.toBe(first);
      await terminal.typeText((await terminal.findTab(tty))!, "typed");
      await eventually(() => (readFileSync(log, "utf8").includes(Buffer.from("typed").toString("hex")) ? true : undefined), "the text to reach the next program");
      processes.terminate(second);
      await eventuallyAsync(async () => ((await processes.onTty(tty)).length === 0 ? true : undefined), "the window to be empty");
    } finally {
      const left = await keyloggerPid();
      if (left !== undefined) processes.terminate(left);
      await terminal.close(windowId);
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  // docs/specs/claude-session-pool.md, "Which window hosts a session"
  it("passes over a window whose program ended when a later window got its terminal device", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "claude-session-pool-")));
    const log = join(home, "keys.log");
    const lines = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
    const terminal = terminalWithOrdersIn(home);
    const processes = new SystemProcesses(run);
    const opened: { windowId: number; tty: string }[] = [];
    let keyloggerPid: number | undefined;
    try {
      const ended = (await terminal.open({ directory: home, argv: ["/usr/bin/true"], slot: "w1" }))!;
      opened.push(ended);
      await eventuallyAsync(async () => ((await processes.onTty(ended.tty)).length === 0 ? true : undefined), "the first window's program to end");

      const live = (await terminal.open({ directory: home, argv: [process.execPath, keylogger, log], slot: "w2" }))!;
      opened.push(live);
      await eventually(() => lines()[0], "the program to start");
      keyloggerPid = (await processes.onTty(live.tty)).find((left) => left.command !== "login")?.pid;
      expect(live.tty).toBe(ended.tty);
      // The window whose program ended is put ahead of the live one in Terminal's order of windows, behind the front one.
      await run("osascript", ["-e", `tell application "Terminal" to set index of window id ${ended.windowId} to 2`]);
      const order = (await run("osascript", ["-e", 'tell application "Terminal" to id of every window'])).split(", ").map(Number);
      expect(order.indexOf(ended.windowId)).toBeLessThan(order.indexOf(live.windowId));

      expect(await terminal.findTab(live.tty)).toEqual({ windowId: live.windowId, tab: 1, tabCount: 1 });
    } finally {
      if (keyloggerPid !== undefined) processes.terminate(keyloggerPid);
      // The live window first: the other one's device is the same, so it is empty once the live window's is.
      for (const { windowId, tty } of opened.reverse()) {
        await eventuallyAsync(async () => ((await processes.onTty(tty)).length === 0 ? true : undefined), `no process on ${tty}`);
        await terminal.close(windowId);
      }
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});

const POOL = "mcp__plugin_cc-session-pool_pool__";
const START = "Reply OK to begin the ordinary session.";
const ASK = "Call the exact pool status tool once and return its result.";
const EMPTY_ROSTER = "The roster has no slots.";
/** Each tool the server offers a dispatcher session: the arguments its definition names, and those it requires. */
const DEFINITIONS: Record<string, [names: string[], required: string[]]> = {
  adopt: [["name"], ["name"]],
  board: [[], []],
  clear: [["name"], ["name"]],
  close: [["force", "name"], ["name"]],
  compact: [["name", "timeoutMinutes"], ["name"]],
  compact_self: [[], []],
  init: [["effort", "model", "names", "permissionMode"], ["names"]],
  open: [["effort", "model", "name", "permissionMode"], ["name"]],
  recycle: [["effort", "force", "model", "name", "permissionMode"], ["name"]],
  release: [["name"], ["name"]],
  restore: [["effort", "model", "names", "permissionMode"], []],
  status: [[], []],
  gate_answer: [["answer", "task"], ["answer", "task"]],
  gate_put: [["options", "question", "task"], ["question", "task"]],
  task_create: [["dependsOn", "description", "tier", "title"], ["title"]],
  task_dispatch: [["slot", "task"], ["slot", "task"]],
  task_status: [["status", "task"], ["status", "task"]],
  task_update: [["dependsOn", "description", "task", "tier", "title"], ["task"]],
};

/** The parts of a Messages API request that the checks read, as Claude Code 2.1.327 sends them. */
type Tool = { name: string; description?: string; defer_loading?: boolean; input_schema?: { type?: string; properties?: Record<string, unknown>; required?: string[] } };
type Block = { type: string; text?: string; tool_use_id?: string; is_error?: boolean; content?: string | Block[] };
type ModelRequest = { stream?: boolean; messages: { role: string; content: string | Block[] }[]; tools?: Tool[] };

/** A definition the model can call at once: a top-level tool with its schema, not deferred behind tool search. */
const isDirect = (tool: Tool) => tool.input_schema?.type === "object" && tool.defer_loading !== true;
const blocksOf = (content: string | Block[] | undefined): Block[] => (typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []));
const textOf = (content: string | Block[] | undefined) => blocksOf(content).map((block) => block.text ?? "").join("");

/**
 * The pool's tools in the model requests of real Claude Code sessions with the plugin loaded from this checkout: an
 * ordinary session, the start-up command resuming its conversation, and the start-up command starting a new one. Each
 * runs `claude -p` under an empty home directory against a Messages endpoint on the loopback interface that stands in
 * for the model, so no request leaves this Mac. The endpoint calls `status`, which reads an empty roster, and no other
 * pool tool, so no worker session is started.
 */
describe.skipIf(process.env.CLAUDE_SESSION_POOL_LIVE !== "1")("the pool's tools in the model's requests, live", () => {
  afterEach(cleanUpTemporaryDirectories);

  it.each(["codex/gpt-6.2-astra", "claude-opus-5-5"])(
    "reach a dispatcher session with model %s as definitions the model calls at once, also when it resumes an ordinary session",
    async (model) => {
      const cwd = temporaryDirectory();
      const home = temporaryDirectory();
      mkdirSync(join(home, ".claude"));
      const requests: { stage: string; tools: Tool[]; blocks: Block[] }[] = [];
      let stage = "ordinary";

      async function answer(req: IncomingMessage, res: ServerResponse) {
        if (req.url?.includes("count_tokens")) {
          res.writeHead(200, { "Content-Type": "application/json" }).end('{"input_tokens":200}');
          return;
        }
        if (req.method !== "POST" || !req.url?.includes("/messages")) {
          res.writeHead(404).end();
          return;
        }
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) body += String(chunk);
        const request = JSON.parse(body) as ModelRequest;
        const user = request.messages.filter((message) => message.role === "user");
        requests.push({ stage, tools: request.tools ?? [], blocks: user.flatMap(({ content }) => blocksOf(content)) });
        const last = blocksOf(user.at(-1)?.content);
        const stale = stage === "resumed" && last.some(b => b.type === "tool_result" && b.tool_use_id === "toolu_resumed");
        const call = stale || stage !== "ordinary" && textOf(user.at(-1)?.content).includes(ASK);
        const block = stale ? { type: "tool_use", id: "toolu_stale", name: `${POOL}task_report`, input: { dispatch: "123456abcdef", outcome: "succeeded", summary: "finished" } } : call ? { type: "tool_use", id: `toolu_${stage}`, name: `${POOL}status`, input: {} } : { type: "text", text: "OK" };
        const stop = call ? "tool_use" : "end_turn";
        const usage = { input_tokens: 200, output_tokens: 5 };
        const message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model, content: [block], stop_reason: stop, stop_sequence: null, usage };
        if (!request.stream) {
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(message));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const send = (type: string, fields: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
        send("message_start", { message: { ...message, stop_reason: null, content: [] } });
        send("content_block_start", { index: 0, content_block: block });
        send("content_block_stop", { index: 0 });
        send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage });
        send("message_stop", {});
        res.end();
      }
      const endpoint = createServer((req, res) => void answer(req, res).catch(() => res.destroy()));
      await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
      try {
        const address = endpoint.address();
        if (address === null || typeof address === "string") throw new Error("the endpoint has no port");
        const env = {
          PATH: process.env.PATH,
          HOME: home,
          CLAUDE_CONFIG_DIR: join(home, ".claude"),
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
          ANTHROPIC_API_KEY: "loopback-only",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        };
        const options = ["-p", "--model", model, "--permission-mode", "default", "--setting-sources", "", "--allowedTools", `${POOL}status,${POOL}task_report`];
        const runs: [string, string, string[]][] = [
          ["ordinary", "claude", ["--plugin-dir", pluginDirectory, "--session-id", randomUUID(), START]],
          ["resumed", join(repository, "bin", "claude-dispatcher"), []],
          ["started", join(repository, "bin", "claude-dispatcher"), ["--session-id", randomUUID(), ASK]],
        ];
        runs[1]![2].push("--resume", runs[0]![2][3]!, ASK);
        for (const [name, command, args] of runs) {
          stage = name;
          if (stage === "resumed") expect(existsSync(join(home, ".claude-session-pool", "pool-boards"))).toBe(false);
          await promisify(execFile)(command, [...args, ...options], { cwd, env, timeout: 55_000 });
          if (stage === "resumed") expect(existsSync(join(home, ".claude-session-pool", "pool-boards"))).toBe(false);
        }
      } finally {
        await new Promise<void>((resolve) => endpoint.close(() => resolve()));
      }

      const pool = (tools: Tool[]) => tools.filter((tool) => tool.name.startsWith(POOL));
      const ordinary = requests.filter((request) => request.stage === "ordinary");
      expect(ordinary.length).toBeGreaterThan(0);
      expect(ordinary.map(({ tools }) => pool(tools).map((tool) => [tool.name, isDirect(tool)]))).toEqual(ordinary.map(() => [[`${POOL}compact_self`, true], [`${POOL}task_report`, true]]));

      for (const name of ["resumed", "started"]) {
        const seen = requests.filter((request) => request.stage === name);
        expect(seen.length, name).toBeGreaterThan(1);
        const offered = pool(seen[0]!.tools);
        const expected = name === "resumed" ? { ...DEFINITIONS, task_report: [["dispatch", "outcome", "summary"], ["dispatch", "outcome", "summary"]] } : DEFINITIONS;
        if (name === "resumed") {
          const staleResults = seen.flatMap(r => r.blocks.filter(b => b.type === "tool_result" && b.tool_use_id === "toolu_stale"));
          expect(staleResults.length).toBeGreaterThan(0);
          for (const result of staleResults) {
            expect(result.is_error).toBe(true);
            expect(textOf(result.content)).toContain("does not offer this tool here");
          }
        }
        expect(offered.filter(isDirect).map((tool) => tool.name.slice(POOL.length)).sort(), name).toEqual(Object.keys(expected).sort());
        for (const tool of offered) {
          expect(tool.description?.trim(), tool.name).not.toBe("");
          expect([Object.keys(tool.input_schema?.properties ?? {}).sort(), [...(tool.input_schema?.required ?? [])].sort()], tool.name).toEqual((expected as typeof DEFINITIONS)[tool.name.slice(POOL.length)]);
        }
        // Every later request of the session carries the same tools, so placing them does not change the prompt's prefix.
        for (const later of seen.slice(1)) expect(JSON.stringify(later.tools), name).toBe(JSON.stringify(seen[0]!.tools));
        const results = seen.flatMap(({ blocks }) => blocks.filter((block) => block.type === "tool_result" && block.tool_use_id === `toolu_${name}`));
        expect(results.length, name).toBeGreaterThan(0);
        for (const result of results) expect([result.is_error === true, textOf(result.content)], name).toEqual([false, EMPTY_ROSTER]);
      }
    },
    180_000,
  );
});
