// 等你处理, the block above the sidebar's projects (session-workspace-waiting::US-007).

import { useState, type MouseEvent } from "react";
import type { Ask } from "./asks.ts";

/** How many items show until the owner asks for all of them (session-workspace-waiting::US-007/AC-03). */
const FEW = 3;

/** Does `act`, and leaves the keyboard focus on the button that was chosen: the app's web view gives a button none on a click. */
const keepingFocus = (act: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
  event.currentTarget.focus({ preventScroll: true });
  act();
};

/** `asks`, each with its question, under a heading that goes from one to the next; nothing while there are none. */
export function AskBlock({ asks, onChoose, onNext }: { asks: readonly Ask[]; onChoose: (ask: Ask) => void; onNext: () => void }) {
  const [all, setAll] = useState(false);
  const more = asks.length - FEW;
  if (all && more <= 0) setAll(false);
  if (asks.length === 0) return null;
  return (
    <section className="swdesk-asks" aria-label="等你处理">
      <button type="button" className="swdesk-askhead" title="跳到下一件" onClick={keepingFocus(onNext)}>
        <span className="swdesk-dot" data-s="waiting" />
        <span>等你处理</span>
        <span className="swdesk-askcount">{asks.length}</span>
      </button>
      <div className="swdesk-asklist" data-all={all}>
        {asks.slice(0, all ? undefined : FEW).map((ask) => (
          <button key={ask.key} type="button" className="swdesk-ask" title={ask.hint} onClick={keepingFocus(() => onChoose(ask))}>
            <span className="swdesk-asktext">{ask.question}</span>
            <span className="swdesk-askline">
              <span className="swdesk-askwhere">{ask.where}</span>
              <span>{ask.kind}</span>
            </span>
          </button>
        ))}
        {more > 0 && (
          <button type="button" className="swdesk-asksmore" onClick={keepingFocus(() => setAll(!all))}>
            {all ? "收起" : `还有 ${more} 件`}
          </button>
        )}
      </div>
    </section>
  );
}
