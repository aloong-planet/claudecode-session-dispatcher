// The test build's switch (desktop/e2e/README.md), with which a run makes a chosen part of the window throw while it is
// drawn, the window's own code throw while it is drawn outside every part (`window`), a computation of the window
// throw where it is computed, and the window's code throw from a timer and reject a promise (session-workspace-part-failures::REQ-005). Only the test build
// installs it and draws its probes (`vite build --mode e2e`); in the release build `import.meta.env.MODE` is
// "production", so nothing here is referenced and none of it is bundled.

import { useSyncExternalStore } from "react";

/** The part made to throw is kept here too, so that a part can be made to throw at its first draw after a reload. */
const KEY = "session-workspace-e2e-throw";

let target: string | null = null;
/** How many errors the probes threw, which each error's message gives, so that a throw again shows a new error. */
let thrown = 0;
const listeners = new Set<() => void>();

declare global {
  interface Window {
    sessionWorkspaceTestSwitch?: {
      /**
       * Makes `part` throw at its next draw and at each draw after, until `stopThrowing`; draws it now. `part` is a part,
       * `window`, or a computation the window names where it is computed.
       */
      throwIn(part: string): void;
      stopThrowing(): void;
      /** Throws an Error with `message` from a timer. */
      throwFromTimer(message: string): void;
      /** Rejects a promise with an Error with `message`, with no handler. */
      rejectPromise(message: string): void;
    };
  }
}

function aim(part: string | null): void {
  target = part;
  try {
    if (part === null) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, part);
  } catch {
    // Without the page's storage the switch still holds until the page is loaded again.
  }
  for (const listener of listeners) listener();
}

export function installThrowSwitch(): void {
  try {
    target = sessionStorage.getItem(KEY);
  } catch {
    target = null;
  }
  window.sessionWorkspaceTestSwitch = {
    throwIn: (part) => aim(part),
    stopThrowing: () => aim(null),
    throwFromTimer: (message) => {
      setTimeout(() => {
        throw new Error(message);
      }, 0);
    },
    rejectPromise: (message) => {
      void Promise.reject(new Error(message));
    },
  };
}

function counted(): number {
  thrown += 1;
  return thrown;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function thrownIn(place: string): Error {
  return new Error(`The test build made ${place} throw (${counted()})`);
}

/** Throws while the switch names `place`; the component calling it is drawn again each time the switch changes. */
export function useThrowProbe(place: string): void {
  const aimed = useSyncExternalStore(subscribe, () => target);
  if (aimed === place) throw thrownIn(place);
}

/** Drawn first in each part of the test build: throws while the switch names the part. */
export function ThrowProbe({ part }: { part: string }): null {
  useThrowProbe(part);
  return null;
}

/** Called where a computation of the window starts: throws while the switch names the computation. */
export function throwIfAimed(computation: string): void {
  if (target === computation) throw thrownIn(computation);
}
