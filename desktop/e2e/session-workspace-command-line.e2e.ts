// The owner's own command lines (docs/specs/session-workspace-command-line.md) in the running app, driven over WebDriver with
// its window hidden: opened and left with the button and with ⌃`, typed into, going on while the drawer or the app is closed,
// ended, and not opened. What the window does with the keyboard, the focus and the other things the drawer shows is
// covered by desktop/tests/session-workspace.test.tsx, and what tmux and the shell do by
// desktop/src-tauri/tests/command_line.rs. The screenshots are saved in e2e/output/.
//
// Gaps:
// - A hidden window gets no keys from the Mac: what is pressed, typed and pasted here are events dispatched in the page.
// - `tmux` typed here only ever asks which server it reaches: no case types one that ends anything.
// - A Mac without Git is not driven, as the system's own `git` stays on a run's PATH.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OUTPUT } from "./support/paths.ts";
import { converse } from "./support/pool.ts";
import { Run } from "./support/run.ts";
import { waitUntil } from "./support/wait.ts";
import { pasteAtFocus, pressAtFocus, ROW_LABELS, startDispatcher, typeAtFocus } from "./support/window.ts";

/** ⌃`, as the page gets it. */
const KEY = { key: "`", code: "Backquote", keyCode: 192, ctrlKey: true };
/** ⌃ with the letter `letter`. */
const ctrl = (letter: string) => ({ key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), ctrlKey: true });
const button = (project: string) => `button.swdesk-projectcli[aria-label="命令行 · ${project}"]`;
const row = (path: string) => `button.swdesk-row[aria-label^="${path} · "]`;

/**
 * What the drawer shows: its name, its header, the text of its terminal and what stands in the terminal's place; and which
 * of the two terminals has the keyboard focus.
 */
const SHOWN = `const drawer = document.querySelector('aside.swdesk-drawer');
const text = (selector) => drawer?.querySelector(selector)?.innerText.replaceAll('\\u00a0', ' ') ?? null;
return {
  name: drawer?.getAttribute('aria-label') ?? null,
  folder: text('.swdesk-linefolder'),
  tooltip: drawer?.querySelector('.swdesk-linefolder')?.title ?? null,
  terminal: text('.xterm-rows'),
  failure: text('.swdesk-notopened'),
  focus: document.activeElement?.closest('.xterm') ? (drawer?.contains(document.activeElement) ? 'command line' : 'session') : document.activeElement?.getAttribute('aria-label') ?? null,
};`;
type Shown = { name: string | null; folder: string | null; tooltip: string | null; terminal: string | null; failure: string | null; focus: string | null };

describe("a command line beside a session", () => {
  let run: Run;
  let atlas: string;
  let fix: string;
  /** The id of the tmux session of atlas's dispatcher. */
  let dispatcher: string;

  const shown = (done: (shown: Shown) => boolean) => run.driver.waitFor<Shown>(SHOWN, done);
  /** What the drawer shows once its terminal has `text`. */
  async function terminalWith(text: string | RegExp): Promise<Shown> {
    const has = ({ terminal }: Shown) => terminal !== null && (typeof text === "string" ? terminal.includes(text) : text.test(terminal));
    const now = await shown(has);
    expect(now.terminal).toMatch(text);
    return now;
  }
  /** The lines of the drawer's terminal that are not empty. */
  const lines = ({ terminal }: Shown) => (terminal ?? "").split("\n").map((line) => line.trimEnd()).filter((line) => line !== "");
  /** Each command line that is open: the id of its tmux session and the folder it was opened in. */
  const open = () =>
    run
      .tmuxCommand("list-sessions", "-f", "#{@sw-command-line}", "-F", "#{session_id} #{@sw-folder}")
      .split("\n")
      .filter((line) => line !== "");
  /** The lines that are not empty of the one pane of the tmux session `id`. */
  const paneOf = (id: string) => run.tmuxCommand("capture-pane", "-p", "-t", id).split("\n").map((line) => line.trimEnd()).filter((line) => line !== "");
  /** What the next shells do as they start, after the run's own profile; nothing for the empty text. */
  const atStart = (script: string) => writeFileSync(join(run.home, "at-start"), script);

  beforeAll(async () => {
    // The session has printed more than a screen, and asks its terminal to bracket what is pasted, as Claude Code does.
    const screen = `\x1b[?2004h${Array.from({ length: 120 }, (_, line) => `line ${line + 1}`).join("\n")}`;
    run = await Run.start({ "atlas.dispatcher": { status: "idle", screen } });
    // A prompt that names neither the owner nor their Mac, as the system's own does.
    for (const [file, prompt] of [[".zshrc", "PROMPT='%1~ %# '"], [".bashrc", "PS1='\\W $ '"]] as const) {
      writeFileSync(join(run.home, file), `${prompt}\n. ~/at-start\n`);
    }
    writeFileSync(join(run.home, ".bash_profile"), `${readFileSync(join(run.home, ".bash_profile"), "utf8")}. ~/.bashrc\n`);
    atStart("");

    // A Git project with a linked worktree, and a session in each.
    atlas = run.folder("atlas");
    fix = join(atlas, "..", "atlas-fix");
    mkdirSync(join(atlas, "src"));
    for (const file of ["README.md", "package.json", "src/search.ts"]) writeFileSync(join(atlas, file), "");
    const git = (...args: string[]) => execFileSync("/usr/bin/git", ["-C", atlas, "-c", "user.name=run", "-c", "user.email=run@example.com", ...args], { env: run.env, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "Start");
    git("worktree", "add", "-q", fix, "-b", "search-fix");
    await startDispatcher(run, atlas, "dispatcher");
    await run.driver.execute("return window.__TAURI_INTERNALS__.invoke('start_standalone', { path: arguments[0], name: 'search-fix', cols: 100, rows: 30 })", fix);
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 2);
    dispatcher = run.tmuxCommand("list-sessions", "-f", "#{@sw-dispatcher}", "-F", "#{session_id}").trim();
    await run.driver.click(row("atlas / dispatcher"));
  });

  afterAll(async () => {
    await run?.finish();
  });

  // session-workspace-command-line::US-001/AC-01, AC-05 to AC-07, session-workspace-command-line::US-002/AC-03
  it("opens with the button in the folder of the session shown, takes what is typed at once, and its header follows the shell", async () => {
    const rows = await run.driver.execute<string[]>(ROW_LABELS);
    await run.driver.click(button("atlas"));
    await typeAtFocus(run, "ls -1\r");

    const first = await terminalWith("README.md");
    expect(first).toMatchObject({ name: "atlas · 命令行", folder: atlas, tooltip: atlas, focus: "command line" });
    expect(open().map((line) => line.split(" ")[1])).toEqual([atlas]);
    await run.driver.screenshot(join(OUTPUT, "command-line-1200.png"));
    const id = open()[0]!.split(" ")[0]!;
    const columns = () => Number(run.tmuxCommand("display-message", "-p", "-t", id, "#{pane_width}"));
    for (const width of [760, 480, 1200]) {
      const before = columns();
      await run.driver.resize(width, 780);
      // The command line has the terminal's width, and the terminal shows it as it is then.
      expect(await waitUntil(() => columns() !== before)).toBe(true);
      expect(lines(await shown((now) => lines(now).join("\n") === paneOf(id).join("\n")))).toEqual(paneOf(id));
      if (width < 1200) await run.driver.screenshot(join(OUTPUT, `command-line-${width}.png`));
    }

    await typeAtFocus(run, "cd src\r");
    expect(await shown(({ folder }) => folder === join(atlas, "src"))).toMatchObject({ folder: join(atlas, "src") });
    await typeAtFocus(run, "cd\r");
    expect(await shown(({ folder }) => folder === "~")).toMatchObject({ folder: "~", tooltip: run.home });
    // It is no session: the sidebar lists what it did.
    expect(await run.driver.execute<string[]>(ROW_LABELS)).toEqual(rows);
    expect(await run.driver.execute<string>("return document.querySelector('.swdesk-online').textContent")).toBe("2 在线");
  });

  // session-workspace-command-line::US-001/AC-03, AC-04 and AC-08, session-workspace-command-line::US-002/AC-01
  it("goes on behind the session that ⌃` shows again, and each of the two gets what is typed while it is shown", async () => {
    await typeAtFocus(run, "cd ~; for i in {1..8}; do echo tick $i; sleep 0.25; done\r");
    await terminalWith("tick 1\n");

    await pressAtFocus(run, KEY);
    await typeAtFocus(run, "for the session");
    expect(await shown(({ name }) => name === null)).toMatchObject({ name: null, focus: "session" });
    expect(await waitUntil(() => paneOf(dispatcher).at(-1)!.includes("for the session"))).toBe(true);
    expect(await waitUntil(() => paneOf(open()[0]!.split(" ")[0]!).includes("tick 8"))).toBe(true);

    await pressAtFocus(run, KEY);
    const again = await terminalWith("tick 8");
    expect(again.focus).toBe("command line");
    expect(again.terminal).not.toContain("for the session");
    expect(paneOf(dispatcher).filter((line) => line.includes("tick"))).toEqual([]);
    expect(open()).toHaveLength(1);
  });

  // session-workspace-command-line::REQ-001/AC-02 and AC-04
  it("gives the shell and its programs every key, Ctrl+Z and Escape too, and pasted lines as a paste", async () => {
    await typeAtFocus(run, "clear; cat -v\r");
    await shown(({ terminal }) => terminal?.trim() === "");
    await pressAtFocus(run, { key: "Escape", code: "Escape", keyCode: 27 });
    await typeAtFocus(run, "after\r");
    await terminalWith("^[after");
    await pressAtFocus(run, ctrl("z"));
    await terminalWith(/suspended|Stopped/);
    await typeAtFocus(run, "kill %1; clear\r");
    await shown((now) => lines(now).length === 1);

    await pasteAtFocus(run, "echo one\necho two");
    const pasted = lines(await terminalWith("echo two"));
    expect(pasted.slice(-2).map((line) => line.replace(/^.*[%$] /, ""))).toEqual(["echo one", "echo two"]);
    await pressAtFocus(run, { key: "Enter", code: "Enter", keyCode: 13 });
    expect(lines(await terminalWith(/\none\s*\ntwo/)).filter((line) => line === "one" || line === "two")).toEqual(["one", "two"]);
  });

  // session-workspace-command-line::REQ-002; that a server of the owner's own is reached, src-tauri/tests/command_line.rs
  it("has nothing of the app's tmux server, which tmux typed in it does not reach", async () => {
    // No server of the run's own runs, which tmux says with the path of the socket on which it looked for one.
    await typeAtFocus(run, "clear; echo \"[$TMUX][$TMUX_PANE]\"; tmux ls\r");
    const said = (await terminalWith("error connecting to")).terminal!.replaceAll("\n", "");
    expect(said).toContain("[][]");
    expect(said).toContain(`error connecting to ${run.ownTmux}/`);
  });

  // session-workspace-command-line::REQ-001/AC-06
  it("opens no menu of tmux's and is divided by nothing that is done with the mouse", async () => {
    await typeAtFocus(run, "clear\r");
    const before = await shown((now) => lines(now).length === 1);

    await run.driver.execute(`const screen = document.querySelector('aside.swdesk-drawer .xterm-screen');
      const { x, y, width, height } = screen.getBoundingClientRect();
      const at = (type, more) => screen.dispatchEvent(new MouseEvent(type, { clientX: x + width / 3, clientY: y + height / 2, bubbles: true, cancelable: true, ...more }));
      for (const button of [0, 1, 2]) for (const keys of [{}, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) for (let detail = 1; detail <= 3; detail++) {
        const press = { button, detail, ...keys };
        at('mousedown', { ...press, buttons: [1, 4, 2][button] });
        at('mousemove', { ...press, buttons: [1, 4, 2][button], clientX: x + width / 2 });
        at('mouseup', press);
        if (button === 2) at('contextmenu', press);
      }`);
    await typeAtFocus(run, "echo still $((40 + 2))\r");

    const after = lines(await terminalWith("still 42"));
    expect(after.slice(0, 1)).toEqual([`${lines(before)[0]} echo still $((40 + 2))`]);
    expect(after).toHaveLength(3);
    expect(run.tmuxCommand("list-panes", "-s", "-t", open()[0]!.split(" ")[0]!, "-F", "#{pane_id}").trim().split("\n")).toHaveLength(1);
    expect(open()).toHaveLength(1);
  });

  // session-workspace-command-line::US-002/AC-01, session-workspace-command-line::US-001/AC-08
  it("goes on while the app is closed, and is there with what it printed meanwhile when the app opens again", async () => {
    await typeAtFocus(run, "clear; echo waiting; while [ ! -e ~/closed ]; do sleep 0.1; done; echo printed while closed; echo done > ~/printed\r");
    await terminalWith("waiting\n");
    await run.closeApp();
    writeFileSync(join(run.home, "closed"), "");
    expect(await waitUntil(() => existsSync(join(run.home, "printed")))).toBe(true);
    expect(open()).toHaveLength(1);

    await run.openApp();
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 2);
    expect((await shown(({ name }) => name === null)).name).toBeNull();
    await run.driver.click(button("atlas"));
    await terminalWith("printed while closed");
    expect(open()).toHaveLength(1);
  });

  // session-workspace::REQ-003/AC-03
  it("leaves the session under it its wheel and its pastes", async () => {
    await pressAtFocus(run, KEY);
    await run.driver.waitFor<string>("return document.querySelector('.swdesk-under .xterm-rows').innerText", (text) => text.includes("line 120"));
    await run.driver.execute(
      "const screen = document.querySelector('.swdesk-under .xterm-screen'); const { x, y, width, height } = screen.getBoundingClientRect(); for (let turn = 0; turn < 3; turn++) screen.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: x + width / 2, clientY: y + height / 2, bubbles: true, cancelable: true }))",
    );
    expect(await waitUntil(() => Number(run.tmuxCommand("display-message", "-p", "-t", dispatcher, "#{scroll_position}")) > 0)).toBe(true);
    run.tmuxCommand("send-keys", "-t", dispatcher, "-X", "cancel");
    await typeAtFocus(run, "\r");

    await pasteAtFocus(run, "pasted after a command line,\ntwo lines");

    const echoed = ["^[[200~pasted after a command line,", "two lines^[[201~"];
    await waitUntil(() => paneOf(dispatcher).at(-1) === echoed[1]);
    expect(paneOf(dispatcher).slice(-2)).toEqual(echoed);
    await typeAtFocus(run, "\r");
  });

  // session-workspace-command-line::US-001/AC-07 and AC-08, session-workspace-command-line::US-004/AC-01 and AC-05
  it("has one for each folder of a project, and when one ends with `exit` the other takes its place, and after the last one the session", async () => {
    await run.driver.click(row("atlas / search-fix"));
    await pressAtFocus(run, KEY);
    expect(await shown(({ folder }) => folder === fix)).toMatchObject({ name: "atlas · 命令行", folder: fix });
    await terminalWith("atlas-fix");
    expect(open().map((line) => line.split(" ")[1])).toEqual([atlas, fix]);

    // What is left running outlives its shell, which asks once before it ends.
    await typeAtFocus(run, "nohup sleep 300 > /dev/null 2>&1 & echo $! > ~/left\r");
    expect(await waitUntil(() => existsSync(join(run.home, "left")) && readFileSync(join(run.home, "left"), "utf8").endsWith("\n"))).toBe(true);
    const left = Number(readFileSync(join(run.home, "left"), "utf8"));
    try {
      await typeAtFocus(run, "exit\r");
      await terminalWith(/running jobs/);
      await typeAtFocus(run, "exit\r");

      // The one before it, as there is none after it; the keyboard focus follows a moment later.
      await terminalWith("printed while closed");
      const next = await shown(({ focus }) => focus === "command line");
      expect(next).toMatchObject({ name: "atlas · 命令行", folder: "~", focus: "command line" });
      expect(open().map((line) => line.split(" ")[1])).toEqual([atlas]);
      expect(() => process.kill(left, 0)).not.toThrow();
    } finally {
      process.kill(left);
    }

    await typeAtFocus(run, "exit\r");
    expect(await shown(({ focus }) => focus === "session")).toMatchObject({ name: null, focus: "session" });
    expect(open()).toEqual([]);
  });

  // session-workspace-command-line::US-001/AC-09 and AC-10
  it("says why none can be opened: the folder is gone, or the shell ends as it starts", async () => {
    renameSync(fix, `${fix}-away`);
    await run.driver.click(row("atlas / search-fix"));
    await run.driver.click(button("atlas"));
    expect(await shown(({ failure }) => failure !== null)).toMatchObject({ folder: fix, terminal: null, failure: `打不开命令行\n文件夹已经不在了：${fix}` });
    await run.driver.screenshot(join(OUTPUT, "command-line-folder-gone.png"));
    expect(open()).toEqual([]);
    renameSync(`${fix}-away`, fix);
    await pressAtFocus(run, KEY);
    expect((await shown(({ name }) => name === null)).name).toBeNull();

    atStart("exit 3\n");
    const shell = run.shell.split("/").at(-1)!;
    await pressAtFocus(run, KEY);
    expect(await shown(({ failure }) => failure !== null)).toMatchObject({ folder: fix, terminal: null, failure: `打不开命令行\n${shell} 一启动就退出了。` });
    await run.driver.screenshot(join(OUTPUT, "command-line-shell-ended.png"));
    await pressAtFocus(run, KEY);

    // With something typed into it, it ends as on `exit`, however soon.
    atStart("echo waits for a key; stty raw; dd bs=1 count=1 2> /dev/null; exit\n");
    await pressAtFocus(run, KEY);
    await terminalWith("waits for a key");
    await typeAtFocus(run, "x");
    expect(await shown(({ focus, failure }) => focus === "session" || failure !== null)).toMatchObject({ name: null, failure: null, focus: "session" });
    atStart("");
    expect(open()).toEqual([]);
  });

  // session-workspace-command-line::US-002/AC-06, session-workspace::US-002/AC-17
  it("has its button beside three others and the project's name on the strip of the narrowest window, where the folder icon is left out", async () => {
    await converse(run, atlas, "atlas.dispatcher", "派两个任务");
    run.tmuxCommand("kill-session", "-t", dispatcher);
    await run.driver.resize(480, 780);

    type Strip = { buttons: [string, boolean][]; name: number; icon: boolean };
    const strip = await run.driver.waitFor<Strip>(
      `const strip = document.querySelector('.swdesk-strip');
      const takesPointer = (element) => { const { x, y, width, height } = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(x + width / 2, y + height / 2)); };
      return {
        buttons: [...strip.querySelectorAll('button:not(.swdesk-projecttoggle)')].map((button) => [button.title, takesPointer(button)]),
        name: strip.querySelector('.swdesk-projectname').clientWidth,
        icon: strip.querySelector('.swdesk-projecttitle > svg').checkVisibility(),
      };`,
      ({ buttons, icon }) => buttons.length === 4 && !icon,
    );
    expect(strip).toMatchObject({ buttons: [["恢复项目", true], ["拓扑", true], ["命令行（⌃`）", true], ["新建会话", true]], icon: false });
    expect(strip.name).toBeGreaterThan(20);
    await run.driver.screenshot(join(OUTPUT, "command-line-strip-480.png"));
  });

  // session-workspace-command-line::REQ-002
  it("needs neither Claude Code nor Node", async () => {
    await run.closeApp();
    run.hideClaude();
    run.hideNode();
    await run.openApp();
    await run.driver.resize(1200, 780);
    await run.driver.waitFor<string[]>(ROW_LABELS, (labels) => labels.length === 2);

    await run.driver.click(button("atlas"));
    await typeAtFocus(run, "echo opened $((40 + 2))\r");

    await terminalWith("opened 42");
    await typeAtFocus(run, "exit\r");
    expect((await shown(({ name }) => name === null)).name).toBeNull();
  });
});
