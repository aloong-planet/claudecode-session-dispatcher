// When the owner has seen that a session has stopped (session-workspace-waiting::US-008/AC-04).

import { useEffect, useEffectEvent, useRef } from "react";
import type { Session } from "./backend.ts";

/** How long the window shows a session's terminal before the owner has seen the session. */
const SEEN_AFTER_MS = 1000;

/**
 * Calls `onSeen` with a session of `sessions` that is unseen once the owner has seen it: the window has been in front and
 * has shown the terminal of the session with the id `shownId` for a second without a break, and the owner has done
 * something in the window since the app found that the session had stopped. `shownId` is null while the window shows no
 * terminal, or one under a drawer.
 */
export function useSeen(sessions: readonly Session[], shownId: string | null, onSeen: (session: Session) => void): void {
  // By the id of each unseen session, whether the owner has done something since the app found that it had stopped.
  const acted = useRef(new Map<string, boolean>());
  // Whether the window has been in front and has shown the terminal for long enough.
  const longShown = useRef(false);

  const check = useEffectEvent(() => {
    const session = sessions.find((each) => each.id === shownId);
    if (!session || session.unseen === null || !longShown.current || !acted.current.get(session.id)) return;
    // Told once: should it be listed as unseen after that, it takes another sign of the owner.
    acted.current.delete(session.id);
    onSeen(session);
  });

  useEffect(() => {
    const unseen = sessions.filter((session) => session.unseen !== null);
    acted.current = new Map(unseen.map(({ id }) => [id, acted.current.get(id) ?? false]));
    check();
  }, [sessions]);

  useEffect(() => {
    if (shownId === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      clearTimeout(timer);
      longShown.current = false;
    };
    const arrive = () => {
      leave();
      // True while the app is the active one and its window takes the keyboard. WebKit sends the page a `focus` without that
      // too, as when a window that is not in front gives the page its keys.
      if (!document.hasFocus()) return;
      timer = setTimeout(() => {
        longShown.current = true;
        check();
      }, SEEN_AFTER_MS);
    };
    arrive();
    window.addEventListener("focus", arrive);
    window.addEventListener("blur", leave);
    return () => {
      leave();
      window.removeEventListener("focus", arrive);
      window.removeEventListener("blur", leave);
    };
  }, [shownId]);

  useEffect(() => {
    const act = () => {
      for (const id of acted.current.keys()) acted.current.set(id, true);
      check();
    };
    // WebKit tells of a move also when what is under a pointer at rest has changed, as with each line a session prints.
    let pointer: string | undefined;
    const move = ({ screenX, screenY }: PointerEvent) => {
      const now = `${screenX} ${screenY}`;
      if (pointer !== undefined && pointer !== now) act();
      pointer = now;
    };
    const listened = { capture: true, passive: true };
    window.addEventListener("pointermove", move, listened);
    for (const sign of ["pointerdown", "wheel", "keydown"] as const) window.addEventListener(sign, act, listened);
    return () => {
      window.removeEventListener("pointermove", move, listened);
      for (const sign of ["pointerdown", "wheel", "keydown"] as const) window.removeEventListener(sign, act, listened);
    };
  }, []);
}
