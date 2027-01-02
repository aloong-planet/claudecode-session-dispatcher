// A part of the window that fails (session-workspace-part-failures::REQ-005): each part draws within a `Part`, which replaces it alone
// with its failure box when it throws while it is drawn, the whole window draws within the `Part` named `window`, whose
// box takes the window's place (session-workspace-part-failures::REQ-005/AC-06), and every error of the window's code goes to the
// front-end error log (docs/specs/session-workspace-part-failures.md, "The front-end error log").
//
// A part is a class component because React catches an error thrown while a tree is drawn only in a class component's
// `getDerivedStateFromError`; there is no hook for it. An error thrown in an event handler, a timer or a promise is not
// caught by any part: React and the web view report it to the window, whose listeners only log it.

import { Button } from "@aloong-planet/ui";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { logFrontendError } from "./backend.ts";
import { ThrowProbe, throwIfAimed, useThrowProbe } from "./throwSwitch.ts";

/** The window's parts, and the window around them, as the log names them. */
export type PartName = "sidebar" | "sidebar foot" | "session" | "creation card" | "task board" | "topology" | "command line" | "settings" | "window";

/**
 * The test build's switch: it makes a part throw, the window's own code (`useTestThrow`) or a computation
 * (`testThrow`). Absent from the release build (`vite build --mode e2e`).
 */
const Probe = import.meta.env.MODE === "e2e" ? ThrowProbe : null;
export const useTestThrow = import.meta.env.MODE === "e2e" ? useThrowProbe : () => undefined;
export const testThrow = import.meta.env.MODE === "e2e" ? throwIfAimed : null;

/**
 * What a computation several parts need gives, computed once while the window is drawn. Each part that needs it takes
 * it with `get`, which throws the computation's error within that part, so that the parts that need it show their
 * boxes and the others are drawn (session-workspace-part-failures::REQ-005).
 */
export type Shared<T> = { failed: false; value: T; get: () => T } | { failed: true; value: undefined; get: () => T };

export function shared<T>(compute: () => T): Shared<T> {
  try {
    const value = compute();
    return { failed: false, value, get: () => value };
  } catch (thrown) {
    return {
      failed: true,
      value: undefined,
      get: () => {
        throw thrown;
      },
    };
  }
}

/** What is known of a thrown value: an Error's name, message and stack, or the text of any other value. */
function described(thrown: unknown): { name: string; message: string; stack: string } {
  if (thrown instanceof Error) return { name: thrown.name, message: thrown.message, stack: thrown.stack ?? "" };
  return { name: "", message: String(thrown), stack: "" };
}

/** The one line a failure box gives of `thrown` (session-workspace-part-failures::REQ-005/AC-02): its name and message. */
export function errorSummary(thrown: unknown): string {
  const { name, message } = described(thrown);
  const line = message.replace(/\s*\n\s*/g, " ").trim();
  if (!name) return line;
  return line ? `${name}: ${line}` : name;
}

/**
 * Writes `thrown` to the front-end error log (session-workspace-part-failures::REQ-005/AC-04). A log that cannot be written changes
 * nothing in the window (session-workspace-part-failures::REQ-005/AC-05): its failure is dropped, and is never itself logged.
 */
function logError(place: PartName, thrown: unknown, components: string | null): void {
  try {
    logFrontendError({ place, ...described(thrown), components }).catch(() => undefined);
  } catch {
    // The window's bridge to the app is missing; there is nowhere to write.
  }
}

/** Logs each error the window's code throws that no part catches, and each promise rejected with no handler. */
export function logUncaughtErrors(): void {
  window.addEventListener("error", (event) => logError("window", event.error ?? event.message, null));
  window.addEventListener("unhandledrejection", (event) => logError("window", event.reason, null));
}

type PartProps = {
  name: PartName;
  /**
   * The part is drawn anew when this changes: a part that stays drawn while it is not shown, as a destination the owner
   * leaves and returns to is (session-workspace-part-failures::REQ-005/AC-03), and a part drawn from the selected session, when the
   * owner selects another (session-workspace-part-failures::REQ-005/AC-07).
   */
  resetKey?: unknown;
  /**
   * Draws the part. A function, so that what it computes for its drawing is computed within the part: an element
   * built where the part is used would be built by the component that uses it, outside the part.
   */
  children: () => ReactNode;
};

type PartState = { failed: { thrown: unknown } | null; resetKey: unknown };

/** One of the window's parts (session-workspace-part-failures::REQ-005): its children, or its failure box once they throw. */
export class Part extends Component<PartProps, PartState> {
  state: PartState = { failed: null, resetKey: this.props.resetKey };

  static getDerivedStateFromProps(props: PartProps, state: PartState): Partial<PartState> | null {
    return props.resetKey === state.resetKey ? null : { failed: null, resetKey: props.resetKey };
  }

  static getDerivedStateFromError(thrown: unknown): Partial<PartState> {
    return { failed: { thrown } };
  }

  componentDidCatch(thrown: unknown, info: ErrorInfo): void {
    logError(this.props.name, thrown, info.componentStack ?? null);
  }

  render(): ReactNode {
    const { failed } = this.state;
    if (failed) {
      const box = <FailureBox thrown={failed.thrown} onRetry={() => this.setState({ failed: null })} />;
      // The window's box stands alone in the window, which keeps its colours (session-workspace-part-failures::REQ-005/AC-06).
      return this.props.name === "window" ? <div className="swdesk-app swdesk-whole">{box}</div> : box;
    }
    return (
      <>
        {/* The window's own code throws for the switch where the app draws itself (`useTestThrow`). */}
        {Probe && this.props.name !== "window" && <Probe part={this.props.name} />}
        <Drawn draw={this.props.children} />
      </>
    );
  }
}

/** What `draw` draws, drawn as a component of its own, so that the part around it catches what it throws. */
function Drawn({ draw }: { draw: () => ReactNode }) {
  return draw();
}

/** A part's failure box (session-workspace-part-failures::REQ-005/AC-02). */
function FailureBox({ thrown, onRetry }: { thrown: unknown; onRetry: () => void }) {
  const summary = errorSummary(thrown);
  return (
    <div className="swdesk-fault" role="alert">
      <strong>这部分界面出错了。</strong>
      <code className="swdesk-faultline" title={summary}>
        {summary}
      </code>
      <Button size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
