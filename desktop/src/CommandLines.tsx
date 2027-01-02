// A project's command lines in the drawer (docs/specs/session-workspace-command-line.md): which one and in which folder, and
// its terminal, or why there is none.

import { useState } from "react";
import type { CommandLine, NotOpened } from "./backend.ts";
import { CommandLineTerminal } from "./TerminalView.tsx";

/**
 * Whether `event` is ⌃`, which opens and closes the drawer with command lines (session-workspace-command-line::US-001/AC-03):
 * by the key's place, as a layout or an input method can make another character of it.
 */
export function isCommandLineKey(event: KeyboardEvent): boolean {
  return event.code === "Backquote" && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
}

/** `path` with the folder `home` written `~`. */
export function shortened(path: string, home: string): string {
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * The command lines of the project with the key `projectKey`, one shown at a time: first the one that belongs to `folder`,
 * for which the drawer was opened (session-workspace-command-line::US-001/AC-08), and when one has ended the one after it
 * (session-workspace-command-line::US-004/AC-05).
 */
export function CommandLines({
  projectKey,
  project,
  folder,
  open,
  home,
  onNone,
}: {
  projectKey: string;
  /** The project's name. */
  project: string;
  folder: string;
  /** The command lines that are open, as they were listed last. */
  open: readonly CommandLine[];
  home: string;
  /** The last one has ended by itself. */
  onNone: () => void;
}) {
  // The id of the one wanted, and how many were wanted before it, as each is given a terminal of its own.
  const [wanted, setWanted] = useState<{ id: string | null; serial: number }>({ id: null, serial: 0 });
  const [shown, setShown] = useState<CommandLine | null>(null);
  const [notOpened, setNotOpened] = useState<NotOpened | null>(null);

  function fail(why: NotOpened) {
    setShown(null);
    setNotOpened(why);
  }

  // Its shell may have gone to another folder since it was shown.
  const at = shown ? (open.find((line) => line.id === shown.id) ?? shown).folder : folder;
  return (
    <>
      <header>
        <div className="swdesk-kicker">{project}</div>
        <div className="swdesk-titleline">
          <h2>命令行</h2>
          <span className="swdesk-linefolder" title={at}>
            {shortened(at, home)}
          </span>
        </div>
      </header>
      <section className="swdesk-terminal" aria-label="命令行">
        {notOpened ? (
          <NotOpenedView why={notOpened} folder={folder} home={home} />
        ) : (
          <CommandLineTerminal
            key={wanted.serial}
            wanted={{ key: projectKey, project, folder, id: wanted.id }}
            replaces={wanted.serial > 0}
            onShown={(line) => (line ? setShown(line) : onNone())}
            onNotOpened={fail}
            onEnded={({ atStart, next }) => {
              if (atStart !== null) fail({ kind: "shellEnded", shell: atStart });
              else if (next !== null) setWanted((was) => ({ id: next, serial: was.serial + 1 }));
              else onNone();
            }}
          />
        )}
      </section>
    </>
  );
}

/** Why there is no command line for `folder` (session-workspace-command-line::US-001/AC-09, AC-10), in the place of the terminal. */
function NotOpenedView({ why, folder, home }: { why: NotOpened; folder: string; home: string }) {
  return (
    <div className="swdesk-notopened" role="alert">
      <strong>打不开命令行</strong>
      {why.kind === "folderGone" ? (
        <span>
          文件夹已经不在了：<code title={folder}>{shortened(folder, home)}</code>
        </span>
      ) : (
        <span>{why.kind === "refused" ? why.text : `${why.shell} 一启动就退出了。`}</span>
      )}
    </div>
  );
}
