// A session's dot and label, drawn alike in the sidebar's rows, in headers and on a task's card.

import { LoaderIcon } from "./icons.tsx";
import type { Shown } from "./shown.ts";

/** What styles.css colours a dot, a label or an icon by. */
export function marked({ state, work }: Shown): { "data-s"?: string; "data-work"?: string } {
  return { "data-s": state ?? undefined, "data-work": work ?? undefined };
}

/** A session's dot, or while it is starting a turning loader in the dot's place (session-workspace::US-002/AC-02). */
export function StateDot({ shown }: { shown: Shown }) {
  return shown.state === "starting" ? (
    <span className="swdesk-starting" aria-hidden="true">
      <LoaderIcon size={10} />
    </span>
  ) : (
    <span className="swdesk-dot" {...marked(shown)} />
  );
}

/**
 * A session's label, if it has one: in a header after its dot, on a ground of its colour; otherwise as text of that
 * colour, where only what waits for the owner has a ground (session-workspace::US-002/AC-15).
 */
export function StateLabel({ shown, header = false }: { shown: Shown; header?: boolean }) {
  if (shown.label === null) return null;
  return (
    <span className={header ? "swdesk-pill" : "swdesk-pill swdesk-small"} {...marked(shown)}>
      {header && <StateDot shown={shown} />}
      {shown.label}
    </span>
  );
}
