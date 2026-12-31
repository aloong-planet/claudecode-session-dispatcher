// Copying a text to the clipboard, and what is said of it on the button that copied it (session-workspace-creation::US-001/AC-02).

import { useEffect, useState } from "react";

const words = { copied: "已复制", failed: "复制失败" };

/** How long, in milliseconds, a button says so in place of its own text. */
const SAID_MS = 1500;

/** What copies `text`, called within the owner's click, and what became of that while the button says so. */
export function useCopy(text: string): { copy: () => void; said: string | null } {
  const [outcome, setOutcome] = useState<keyof typeof words | null>(null);

  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => setOutcome(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [outcome]);

  function copy() {
    // Written within the click, which is what lets the page write to the clipboard.
    let written: Promise<void>;
    try {
      written = navigator.clipboard.writeText(text);
    } catch (error) {
      // A page without the clipboard, as one outside a secure context is.
      written = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    written.then(
      () => setOutcome("copied"),
      () => setOutcome("failed"),
    );
  }

  return { copy, said: outcome && words[outcome] };
}
