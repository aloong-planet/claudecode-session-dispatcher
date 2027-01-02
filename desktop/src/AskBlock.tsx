// 等你处理, the block above the sidebar's projects (session-workspace-waiting::US-007).

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { allDone, nextAsk, placeIn, type Ask, type Place, type ShownSession } from "./asks.ts";

/** How many items show until the owner asks for all of them (session-workspace-waiting::US-007/AC-03). */
const FEW = 3;

/** Gives the keyboard focus to the button that was chosen: the app's web view gives a button none on a click. */
const takeFocus = (event: MouseEvent<HTMLButtonElement>) => event.currentTarget.focus({ preventScroll: true });

/**
 * `asks`, each with its question, under a heading that goes from the one of the session that is `shown`, undefined while
 * the terminal area shows none, to the next; nothing while there are none. `onFocusGone` is called when the block goes
 * with the keyboard focus in it.
 */
export function AskBlock({ asks, shown, onChoose, onFocusGone }: { asks: readonly Ask[]; shown: ShownSession | undefined; onChoose: (ask: Ask) => void; onFocusGone: () => void }) {
  const [all, setAll] = useState(false);
  const more = asks.length - FEW;
  if (all && more <= 0) setAll(false);

  const place = useRef<Place | null>(null);
  useEffect(() => {
    place.current = placeIn(asks, shown, place.current);
  });

  // The button of the block that has the focus, also while the window has not. Once it is no longer drawn, its focus goes
  // to the heading, or out of the block when there is none (session-workspace-waiting::US-007/AC-04).
  const heading = useRef<HTMLButtonElement>(null);
  const focused = useRef<Element | null>(null);
  const moveFocus = useEffectEvent(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (document.activeElement !== document.body) return;
    if (heading.current) heading.current.focus({ preventScroll: true });
    else onFocusGone();
  });
  useLayoutEffect(() => moveFocus());

  const first = asks[0];
  if (!first) return null;
  return (
    <section
      className="swdesk-asks"
      aria-label="等你处理"
      data-done={allDone(asks)}
      onFocus={(event) => (focused.current = event.target)}
      onBlur={(event) => {
        if (document.activeElement !== event.target) focused.current = null;
      }}
    >
      <button
        ref={heading}
        type="button"
        className="swdesk-askhead"
        title="跳到下一件"
        onClick={(event) => {
          takeFocus(event);
          onChoose(nextAsk(asks, shown ? place.current : null) ?? first);
        }}
      >
        {/* In the colour of what comes first. */}
        <span className="swdesk-dot" data-s={first.stopped ? undefined : "waiting"} data-work={first.stopped ?? undefined} />
        <span>等你处理</span>
        <span className="swdesk-askcount">{asks.length}</span>
      </button>
      <div className="swdesk-asklist" data-all={all}>
        {asks.slice(0, all ? undefined : FEW).map((ask) => (
          <button
            key={ask.key}
            type="button"
            className="swdesk-ask"
            title={ask.hint}
            onClick={(event) => {
              takeFocus(event);
              onChoose(ask);
            }}
          >
            <span className="swdesk-asktext">{ask.question}</span>
            <span className="swdesk-askline">
              <span className="swdesk-askwhere">{ask.where}</span>
              <span className="swdesk-askkind" data-work={ask.stopped ?? undefined}>
                {ask.kind}
              </span>
            </span>
          </button>
        ))}
        {more > 0 && (
          <button
            type="button"
            className="swdesk-asksmore"
            onClick={(event) => {
              takeFocus(event);
              setAll(!all);
            }}
          >
            {all ? "收起" : `还有 ${more} 件${allDone(asks.slice(FEW)) ? "做完的" : ""}`}
          </button>
        )}
      </div>
    </section>
  );
}
