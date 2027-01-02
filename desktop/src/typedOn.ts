// What is still typed for a command line that has ended (session-workspace-command-line::REQ-001/AC-09).

/** Longer than between two keys of one who types on, and than it takes to see that the command line has gone. */
const PAUSE_MS = 500;

const nothingHasFocus = () => document.activeElement === null || document.activeElement === document.body;

/** Ends the wait that began last, if it is on still. */
let endLast = () => {};

/**
 * Has `focus` give the keyboard focus to what stands in the place of a command line that has ended, once no key has been
 * pressed for a moment. What is typed until then reaches nothing: it was meant for the command line, and could answer a
 * question of Claude Code's in the session under it, end the next command line or press a button. The app's shortcuts with
 * ⌘ work, and the moment begins anew with them too: the Return that runs what was pasted comes after ⌘V. The focus stays
 * where it is when something else in the window has it or gets it meanwhile. There is one wait at a time, this one in the
 * place of an earlier one. Returns what ends it.
 */
export function focusOnceTypingStops(focus: () => void): () => void {
  endLast();
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      end();
      if (nothingHasFocus()) focus();
    }, PAUSE_MS);
  };
  const onKey = (event: KeyboardEvent) => {
    if (!nothingHasFocus()) {
      end();
      return;
    }
    if (!event.metaKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    wait();
  };
  const end = () => {
    clearTimeout(timer);
    window.removeEventListener("keydown", onKey, true);
  };
  endLast = end;
  window.addEventListener("keydown", onKey, true);
  wait();
  return end;
}
