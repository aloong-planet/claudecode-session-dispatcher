// The sidebar's list of projects as something that scrolls: it leaves its rows where the owner sees them while what stands
// above it changes, and brings the row of a session that was selected into view.

import { useCallback, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";

/** What moves in the window as the list does. A project's strip does not: it stays at the list's top. */
const MOVING = ".swdesk-project, .swdesk-row";

/**
 * The list of projects, under 等你处理. While it is scrolled, its rows stay where they are in the window when that block
 * comes, goes or changes its height, which moves the list's top (session-workspace-waiting::US-007/AC-06). Each time `reveal`
 * changes, the row of the session with the id `selected` is brought into view, whether it shows as selected or not
 * (session-workspace::US-002/AC-16, session-workspace-waiting::US-007/AC-04).
 */
export function ProjectList({ selected, reveal, children }: { selected: string | undefined; reveal: unknown; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  // Where the list's top was in the window and, unless the list was at its own top, where each thing was that stood
  // below the strip at its top.
  const stood = useRef<{ top: number; below: { element: Element; at: number }[] }>({ top: 0, below: [] });

  // Called each time the list has been drawn, scrolled or resized. When its top has moved since the last time, it scrolls
  // by as much as the first thing that was in view then, and is still in the list, has moved with it.
  const keepRows = useCallback(() => {
    const box = list.current;
    if (!box) return;
    const { top } = box.getBoundingClientRect();
    if (top !== stood.current.top) {
      for (const { element, at } of stood.current.below) {
        const now = element.getClientRects()[0];
        if (!now) continue;
        // Rounded, as the app's web view would cut a fraction of a pixel off.
        box.scrollTop += Math.round(now.top - at);
        break;
      }
    }
    const moving = box.scrollTop === 0 ? [] : [...box.querySelectorAll(MOVING)];
    const inView = top + (box.querySelector<HTMLElement>(".swdesk-strip")?.offsetHeight ?? 0);
    stood.current = { top, below: moving.map((element) => ({ element, at: element.getBoundingClientRect().top })).filter(({ at }) => at >= inView) };
  }, []);

  const showSelected = useEffectEvent(() => {
    if (selected === undefined) return;
    list.current?.querySelector(`[data-session="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: "nearest" });
    keepRows();
  });

  useLayoutEffect(() => keepRows());
  useLayoutEffect(() => showSelected(), [reveal]);
  useLayoutEffect(() => {
    const resized = new ResizeObserver(keepRows);
    if (list.current) resized.observe(list.current);
    return () => resized.disconnect();
  }, [keepRows]);

  return (
    <div ref={list} className="swdesk-projects" onScroll={keepRows}>
      {children}
    </div>
  );
}
