import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import {
  commandLineCalls,
  leaveCommandLine,
  onCommandLineEnded,
  onTerminalOutput,
  openLink,
  selectSession,
  sessionCalls,
  showCommandLine,
  typedInCommandLine,
  type CommandLine,
  type CommandLineEnded,
  type NotOpened,
  type TerminalCalls,
  type TerminalSize,
  type WantedCommandLine,
} from "./backend.ts";
import { focusOnceTypingStops } from "./typedOn.ts";

/** What the terminal sends for Ctrl+Z. */
const CTRL_Z = "\x1a";

function reportFailure(what: string) {
  return (error: unknown) => console.error(`${what} failed:`, error);
}

/** Ends what `listening` starts, also when it has not started yet. */
function stopOf(listening: Promise<() => void>): () => void {
  listening.catch(reportFailure("Listening to the terminal"));
  return () => void listening.then((stop) => stop(), () => undefined);
}

/** A link opens on ⌘-click only, so that a plain click still reaches the session (session-workspace::REQ-003/AC-01). */
function openOnCommandClick(event: MouseEvent, url: string) {
  if (event.metaKey) openLink(url).catch(reportFailure("Opening the link"));
}

/**
 * Has `xterm` send the text of a key event whole (session-workspace::REQ-003/AC-04). A program that types for the owner,
 * such as remote control, can put a whole word into one key event. Of that xterm sends the first character alone: it
 * takes it from `keypress`, which names no more, and passes over the `input` events that follow with the text.
 */
function sendKeyTextWhole(xterm: Terminal) {
  // The `key` of the key held down: its text, or the name of a key such as Enter, until its text has been sent.
  let pressed = "";
  xterm.attachCustomKeyEventHandler((event) => {
    // What an input method makes of a key (key code 229) xterm reads from its text field.
    if (event.type !== "keypress") pressed = event.type === "keydown" && event.keyCode !== 229 ? event.key : "";
    // The `keypress` of a key with a name has the code of what the key types, not of the name's first letter.
    return event.type !== "keypress" || event.key.length === 1 || event.key.codePointAt(0) !== event.charCode;
  });
  xterm.textarea?.addEventListener("input", ({ data, inputType }) => {
    // A text of one UTF-16 unit xterm has sent at the key's `keydown` or `keypress`. One with line breaks comes in
    // pieces, of which the first is enough to know it by.
    if (inputType !== "insertText" || !data || pressed.length === 1 || !pressed.startsWith(data)) return;
    const text = pressed;
    pressed = "";
    // Lines are pasted, as a line break that is typed would submit what stands before it.
    if (/[\r\n]/.test(text)) xterm.paste(text);
    else xterm.input(text);
  });
}

/**
 * Keeps the repeats of a key that is held down from the terminal in `element` unless the key was pressed there
 * (session-workspace-command-line::REQ-001/AC-08). The keyboard focus can go from one terminal to another while a key is
 * down: in a session a repeat could answer a question that the owner has not seen.
 */
function takeOwnRepeatsAlone(element: HTMLElement, signal: AbortSignal) {
  // The keys pressed in it since it got the keyboard focus, by their places in the keyboard.
  const pressed = new Set<string>();
  element.addEventListener(
    "keydown",
    (event) => {
      if (!event.repeat) pressed.add(event.code);
      else if (!pressed.has(event.code)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true, signal },
  );
  // Of the window's own loss of the keyboard focus WebKit tells with a `blur`, which does not bubble, and no `focusout`.
  element.addEventListener("blur", () => pressed.clear(), { capture: true, signal });
}

/** A terminal as it is drawn. */
interface Drawn {
  /** What the Rust side knows it by, and with it the tmux client it keeps for it. */
  number: number;
  xterm: Terminal;
  /** Gives it the size of its element, and returns that in character cells. */
  fit: () => TerminalSize;
  close: () => void;
  /** Aborted as it is closed. */
  closed: AbortSignal;
}

/** Draws a terminal in `element`, which sends what it has to say with `calls`. `sizeRef` is kept at its size in cells. */
function drawTerminal(element: HTMLElement, sizeRef: RefObject<TerminalSize>, calls: TerminalCalls): Drawn {
  // Drawn at random, so that a page that is loaded again gives none of the numbers of the page before it.
  const number = crypto.getRandomValues(new Uint32Array(1))[0]!;
  // The terminal's colours are the stylesheet's, read here because xterm takes them as values rather than CSS.
  const colour = (name: string) => getComputedStyle(element).getPropertyValue(name).trim();
  const closing = new AbortController();
  const xterm = new Terminal({
    fontFamily: colour("--mono"),
    fontSize: 13,
    theme: { background: colour("--term"), foreground: colour("--output"), cursor: colour("--output") },
    // Links a program marks in its output take the same way as the web links found in the text.
    linkHandler: { activate: openOnCommandClick },
  });
  const fitting = new FitAddon();
  xterm.loadAddon(fitting);
  xterm.loadAddon(new WebLinksAddon(openOnCommandClick));
  xterm.open(element);
  sendKeyTextWhole(xterm);
  takeOwnRepeatsAlone(element, closing.signal);

  const fit = () => {
    fitting.fit();
    return (sizeRef.current = { cols: xterm.cols, rows: xterm.rows });
  };
  const typed = xterm.onData((data) => void calls.input(number, data).catch(reportFailure("Typing into the terminal")));
  const stopListening = stopOf(onTerminalOutput(number, (bytes) => xterm.write(bytes)));
  const resized = new ResizeObserver(() => {
    const was = sizeRef.current;
    const size = fit();
    if (size.cols === was.cols && size.rows === was.rows) return;
    calls.resize(number, size).catch(reportFailure("Resizing the terminal"));
  });
  resized.observe(element);

  const close = () => {
    closing.abort();
    stopListening();
    resized.disconnect();
    typed.dispose();
    xterm.dispose();
  };
  return { number, xterm, fit, close, closed: closing.signal };
}

/** The ground a terminal is drawn on. */
function Screen({ host }: { host: RefObject<HTMLDivElement | null> }) {
  return (
    <div className="swdesk-screen">
      <div className="swdesk-xterm" ref={host} />
    </div>
  );
}

/** A session's terminal, whose Ctrl+Z would suspend Claude Code, with no shell beneath it to bring it back (session-workspace::REQ-003/AC-05). */
const withoutCtrlZ: TerminalCalls = {
  ...sessionCalls,
  input: (terminal, data) => (data === CTRL_Z ? Promise.resolve() : sessionCalls.input(terminal, data)),
};

/**
 * The terminal of the selected session (session-workspace::US-002/AC-03). One tmux client shows whichever session is
 * selected, so this one terminal stays while the selection changes; what is typed goes to that client, and with it to
 * the selected session only. A terminal drawn anew, as after another view stood in its place, has a number and with it a
 * client of its own (session-workspace::REQ-003/AC-03). `sizeRef` is kept at the terminal's size in cells. `onShown` is told
 * the session whose terminal is drawn, and null once none is.
 */
export function TerminalView({ sessionId, sizeRef, onShown }: { sessionId: string; sizeRef: RefObject<TerminalSize>; onShown: (sessionId: string | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Drawn | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const drawn = (terminal.current = drawTerminal(host.current, sizeRef, withoutCtrlZ));
    return () => {
      drawn.close();
      terminal.current = null;
    };
  }, [sizeRef]);

  useEffect(() => {
    const drawn = terminal.current;
    if (drawn) selectSession(drawn.number, sessionId, drawn.fit()).catch(reportFailure("Showing the session"));
  }, [sessionId, sizeRef]);

  useEffect(() => {
    onShown(sessionId);
    return () => onShown(null);
  }, [sessionId, onShown]);

  return (
    <section className="swdesk-terminal" aria-label="终端">
      <Screen host={host} />
    </section>
  );
}

/** The reason the Rust side rejected with; any other rejection is one of tmux's. */
function asNotOpened(rejection: unknown): NotOpened {
  if (typeof rejection === "object" && rejection !== null && "kind" in rejection) return rejection as NotOpened;
  return { kind: "refused", text: String(rejection) };
}

/**
 * The terminal of the command line `wanted`, and of no other: one that is shown next is given a terminal of its own, so
 * that what is typed for one reaches no other. It has the keyboard focus from the moment it is drawn
 * (session-workspace-command-line::US-001/AC-05), and what is typed before its command line is there waits for it. One that
 * `replaces` another, which has ended, has the focus once what is typed on for that one has come to a stop.
 */
export function CommandLineTerminal({
  wanted,
  replaces,
  onShown,
  onNotOpened,
  onEnded,
}: {
  wanted: WantedCommandLine;
  replaces: boolean;
  /** It shows `line`; null when there is none to show. */
  onShown: (line: CommandLine | null) => void;
  onNotOpened: (why: NotOpened) => void;
  onEnded: (ended: CommandLineEnded) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const size = useRef<TerminalSize>({ cols: 80, rows: 24 });
  const show = useEffectEvent(({ number, fit }: Drawn) => showCommandLine(number, wanted, fit()));
  const takeFocus = useEffectEvent(({ xterm }: Drawn) => {
    const focus = () => xterm.focus();
    if (replaces) return focusOnceTypingStops(focus);
    focus();
  });
  const shown = useEffectEvent(onShown);
  const notOpened = useEffectEvent(onNotOpened);
  const ended = useEffectEvent(onEnded);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const drawn = drawTerminal(element, size, commandLineCalls);
    const { number, xterm, closed: signal } = drawn;
    // Whether it has been left or its command line has ended: what is still said of it then is out of date.
    let over = false;
    const unlessOver = <T,>(say: (what: T) => void) => (what: T) => {
      if (!over) say(what);
    };
    const stopListening = stopOf(
      onCommandLineEnded(
        number,
        unlessOver((what) => {
          over = true;
          ended(what);
        }),
      ),
    );
    show(drawn).then(
      unlessOver((line) => shown(line)),
      unlessOver((why) => notOpened(asNotOpened(why))),
    );

    // What the owner types, pastes or has an input method write is told of once, before it is sent.
    let typed = false;
    const onTyped = () => {
      if (typed) return;
      typed = true;
      typedInCommandLine(number).catch(reportFailure("Typing into the command line"));
    };
    xterm.onKey(onTyped);
    element.addEventListener("paste", onTyped, { capture: true, signal });
    element.addEventListener("input", onTyped, { capture: true, signal });
    const stopWaiting = takeFocus(drawn);

    return () => {
      over = true;
      stopWaiting?.();
      stopListening();
      drawn.close();
      leaveCommandLine(number).catch(reportFailure("Leaving the command line"));
    };
  }, []);

  return <Screen host={host} />;
}
