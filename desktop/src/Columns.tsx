import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

/** The sidebar's width, in px, until the owner gives it another one, and the widths they can give it. */
const OWN = 324;
const NARROWEST = 220;
const WIDEST = 480;
/** How far an arrow key moves the edge. */
const STEP = 10;
const KEPT_AS = "sidebar-width";

/** The width the owner gave the sidebar; its own when they gave none, or when what is kept is none they can give. */
function keptWidth(): number {
  const width = Number(localStorage.getItem(KEPT_AS));
  return width >= NARROWEST && width <= WIDEST ? width : OWN;
}

/** The widest sidebar the window has room for now: what the style sheet limits it to. */
function widest(): number {
  return window.innerWidth <= 760 ? 260 : Math.min(WIDEST, Math.floor(window.innerWidth / 2));
}

/**
 * The window's two columns, the sidebar and the terminal area, and between them the edge by which the owner sets the
 * sidebar's width (session-workspace::US-002/AC-19). The width is this component's state, so that a drag draws neither
 * column anew.
 */
export function Columns({ sidebar, area }: { sidebar: ReactNode; area: ReactNode }) {
  const [width, setWidth] = useState(keptWidth);
  // Where the pointer took hold of the edge: how far right of it the edge is.
  const hold = useRef(0);

  function give(given: number) {
    setWidth(given);
    localStorage.setItem(KEPT_AS, String(given));
  }
  const moveTo = (at: number) => give(Math.round(Math.max(NARROWEST, Math.min(at, widest()))));
  // The edge is where the sidebar ends, which a narrow window can put further left than `width`.
  const edgeOf = (event: PointerEvent | KeyboardEvent) => event.currentTarget.getBoundingClientRect().left;

  return (
    <div className="swdesk-app" style={{ "--sidebar": `${width}px` } as CSSProperties}>
      {sidebar}
      <div
        className="swdesk-edge"
        role="separator"
        aria-orientation="vertical"
        aria-label="侧边栏宽度"
        aria-valuenow={width}
        aria-valuemin={NARROWEST}
        aria-valuemax={WIDEST}
        title="拖动调整侧边栏宽度，双击恢复默认"
        tabIndex={0}
        // A press leaves the keyboard focus in the terminal, and its drag selects no text.
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          hold.current = edgeOf(event) - event.clientX;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) moveTo(event.clientX + hold.current);
        }}
        onDoubleClick={() => give(OWN)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          moveTo(edgeOf(event) + (event.key === "ArrowLeft" ? -STEP : STEP));
        }}
      />
      {area}
    </div>
  );
}
