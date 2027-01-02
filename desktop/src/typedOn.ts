// What is still typed for a command line that has ended (session-workspace-command-line::REQ-001/AC-09).

/** Longer than between two keys of one who types on, and than it takes to see that the command line has gone. */
const PAUSE_MS = 500;

const nothingHasFocus = () => document.activeElement === null || document.activeElement === document.body;

/**
 * Has `focus` give the keyboard focus to what stands in the place of a command line that has ended, once no key has been
 * pressed for a moment. What is typed until then reaches nothing: it was meant for the command line, and could answer a
 * question of Claude Code's in the session under it, end the next command line or press a button. The focus stays where
 * it is when something else in the window has it or gets it meanwhile, and the app's shortcuts with ⌘ work. Returns what
 * ends the wait.
 */
export function focusOnceTypingStops(focus: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stop();
      if (nothingHasFocus()) focus();
    }, PAUSE_MS);
  };
  const onKey = (event: KeyboardEvent) => {
    if (!nothingHasFocus()) {
      stop();
      return;
    }
    if (event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    wait();
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("keydown", onKey, true);
  };
  window.addEventListener("keydown", onKey, true);
  wait();
  return stop;
}
