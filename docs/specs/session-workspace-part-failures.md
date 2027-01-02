# A part of the session workspace's window that fails

> Related: [session-workspace](session-workspace.md), the window whose parts these are.

## Problem Statement

When code of the window throws an error, the owner needs the rest of the window to keep working and a record of the error.

## Solution

A part of the window that fails is replaced by a box with the error and a retry while the other parts work on, and the window's errors are written to a log file.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## Functional Requirements

### session-workspace-part-failures::REQ-005 A part of the window that fails

The window's parts are the sidebar above its foot, the sidebar's foot and, in the terminal area, each destination: the selected session (its detail header with its terminal or offline view), the creation card and settings, and what the drawer shows, a task board, a project's topology or its command lines; the drawer's close button is outside that part and stays while the part shows its box. Everything the window draws is drawn within one of these parts, and what a part is drawn from is computed within it; an error in what several parts are drawn from, such as the selected session, is thrown within each part drawn from it. The rest of the window's code is contained by the window's own box (session-workspace-part-failures::REQ-005/AC-06).

> Pending: a project's strip in the sidebar has a command-line button.

- session-workspace-part-failures::REQ-005/AC-01: When a part throws an error while it is drawn, that part alone is replaced by its failure box; the other parts are drawn and work as before, and, unless the sidebar's foot is the part that failed, its 设置 button still changes the destination.
- session-workspace-part-failures::REQ-005/AC-02: A failure box shows 这部分界面出错了。, under it one line with the error's name and message, which can be selected and copied, and the button 重试. 重试 draws the part anew; a part that throws again shows the box again, with that error.
- session-workspace-part-failures::REQ-005/AC-03: A destination that failed is drawn anew when the owner chooses another destination and then returns to it.
- session-workspace-part-failures::REQ-005/AC-07: The selected session's part that failed is drawn anew when the owner selects another session, and a task board, a topology or a project's command lines that failed are drawn anew when the drawer is closed and opened again or shows something else in between.
  > Pending: a project's strip in the sidebar has a command-line button.
- session-workspace-part-failures::REQ-005/AC-04: Each error a part throws while it is drawn, and each error the window's code throws that no part catches, in an event handler, a timer or other asynchronous code, is written to the front-end error log ("The front-end error log"). An error no part catches is only written to the log.
- session-workspace-part-failures::REQ-005/AC-05: When the log cannot be written, the app runs on and the failure box is shown as session-workspace-part-failures::REQ-005/AC-02 states, with nothing else shown.
- session-workspace-part-failures::REQ-005/AC-06: When the window's code throws an error while the window is drawn, outside every part, the whole window is replaced by one failure box as session-workspace-part-failures::REQ-005/AC-02 states, whose 重试 draws the window anew, and the error is written to the front-end error log.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| A part of the window throws an error while it is drawn | session-workspace-part-failures::REQ-005 |
| An error is thrown again on every frame or every refresh | session-workspace-part-failures::REQ-005/AC-04; "The front-end error log" |

## Implementation Decisions

- **The front-end error log.** The app writes the errors of session-workspace-part-failures::REQ-005/AC-04 and session-workspace-part-failures::REQ-005/AC-06 to `~/Library/Logs/io.github.aloong-planet.session-dispatcher/frontend.log`, as UTF-8 text, making the folder when it is missing. Each entry is appended and holds the time in UTC as `YYYY-MM-DDTHH:MM:SS.sssZ`; where the error was thrown, the part (`sidebar`, `sidebar foot`, `session`, `creation card`, `task board`, `topology`, `command line`, `settings`), or `window` for an error of session-workspace-part-failures::REQ-005/AC-06 and an error no part catches; the error's name and message; its stack; and, for an error a part or the window's box caught, the components it was thrown in. When an entry would take the file past 1 MiB (1,048,576 bytes), the file is first renamed to `frontend.log.1`, replacing the file of that name, and a new `frontend.log` is started. An entry larger than 1 MiB is cut to 1 MiB, at the boundary of a character, so that neither file passes it.

## Out of Scope

- Writing the Rust backend's own messages to the front-end error log: the log holds the errors of the window's code only.
