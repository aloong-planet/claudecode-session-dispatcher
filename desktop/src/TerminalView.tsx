import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, type RefObject } from "react";
import {
  onTerminalOutput,
  openLink,
  selectSession,
  terminalInput,
  terminalResize,
  type TerminalSize,
} from "./backend.ts";

/** What the terminal sends for Ctrl+Z. */
const CTRL_Z = "\x1a";

function reportFailure(what: string) {
  return (error: unknown) => console.error(`${what} failed:`, error);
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
 * The terminal of the selected session (session-workspace::US-002/AC-03). One tmux client shows whichever session is
 * selected, so this one terminal stays while the selection changes; what is typed goes to that client, and with it to
 * the selected session only. A terminal drawn anew, as after another view stood in its place, has a number and with it a
 * client of its own (session-workspace::REQ-003/AC-03). `sizeRef` is kept at the terminal's size in cells. `onShown` is told
 * the session whose terminal is drawn, and null once none is.
 */
export function TerminalView({ sessionId, sizeRef, onShown }: { sessionId: string; sizeRef: RefObject<TerminalSize>; onShown: (sessionId: string | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<{ number: number; xterm: Terminal; fit: FitAddon } | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    // Drawn at random, so that a page that is loaded again gives none of the numbers of the page before it.
    const number = crypto.getRandomValues(new Uint32Array(1))[0]!;
    // The terminal's colours are the stylesheet's, read here because xterm takes them as values rather than CSS.
    const colour = (name: string) => getComputedStyle(element).getPropertyValue(name).trim();
    const xterm = new Terminal({
      fontFamily: colour("--mono"),
      fontSize: 13,
      theme: { background: colour("--term"), foreground: colour("--output"), cursor: colour("--output") },
      // Links a program marks in its output take the same way as the web links found in the text.
      linkHandler: { activate: openOnCommandClick },
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.loadAddon(new WebLinksAddon(openOnCommandClick));
    xterm.open(element);
    sendKeyTextWhole(xterm);
    terminal.current = { number, xterm, fit };

    const typed = xterm.onData((data) => {
      // Claude Code would suspend itself, with no shell beneath it to bring it back (session-workspace::REQ-003/AC-05).
      if (data === CTRL_Z) return;
      terminalInput(number, data).catch(reportFailure("Typing into the terminal"));
    });
    let stopListening: (() => void) | null = null;
    let stopped = false;
    onTerminalOutput(number, (bytes) => xterm.write(bytes))
      .then((unlisten) => (stopped ? unlisten() : (stopListening = unlisten)))
      .catch(reportFailure("Listening to the terminal"));

    const resized = new ResizeObserver(() => {
      fit.fit();
      if (xterm.cols === sizeRef.current.cols && xterm.rows === sizeRef.current.rows) return;
      sizeRef.current = { cols: xterm.cols, rows: xterm.rows };
      terminalResize(number, sizeRef.current).catch(reportFailure("Resizing the terminal"));
    });
    resized.observe(element);

    return () => {
      stopped = true;
      stopListening?.();
      resized.disconnect();
      typed.dispose();
      xterm.dispose();
      terminal.current = null;
    };
  }, [sizeRef]);

  useEffect(() => {
    const shown = terminal.current;
    if (!shown) return;
    shown.fit.fit();
    sizeRef.current = { cols: shown.xterm.cols, rows: shown.xterm.rows };
    selectSession(shown.number, sessionId, sizeRef.current).catch(reportFailure("Showing the session"));
  }, [sessionId, sizeRef]);

  useEffect(() => {
    onShown(sessionId);
    return () => onShown(null);
  }, [sessionId, onShown]);

  return (
    <section className="swdesk-terminal" aria-label="终端">
      <div className="swdesk-screen">
        <div className="swdesk-xterm" ref={host} />
      </div>
    </section>
  );
}
