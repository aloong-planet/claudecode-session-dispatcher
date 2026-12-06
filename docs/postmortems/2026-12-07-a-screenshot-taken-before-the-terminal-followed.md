# A screenshot taken before the terminal followed

Spec: [session-workspace](../specs/session-workspace.md), session-workspace::US-002/AC-03.

## What happened

- A screenshot of the end-to-end suite showed beacon's dispatcher selected at 1200 px, with only `ext task` in the terminal. `ext task` is the end of atlas's dispatcher-qa line, `atlas.dispatcher-qa is waiting for the next task`: it is that line's last row at 20 columns, the terminal's width at 410 px.
- The screenshot was taken for a fault in how the app's terminal follows a resize of the window, and a ticket was opened to find it. The app had no such fault.

## Causal chain

1. The case narrowed the window to 410 px with atlas's dispatcher-qa selected.
2. It then widened the window to 1200 px, selected beacon's dispatcher and took the screenshot at once.
3. The terminal follows a resize of the window and a selection only after a moment. In the test build, its text equalled the selected session's tmux pane only after up to about 0.3 s.
4. The screenshot therefore showed the terminal as it was at 410 px: atlas's dispatcher-qa at 20 columns. At that width tmux holds only the end of the line on the pane's screen, and the rest in the pane's history.
5. Read as a picture of beacon at 1200 px, it looked like a terminal that kept only the end of a line after the window widened.

## Why the checks did not catch it

- After the selection, the case asserted the roster and the detail header, not the terminal's text. Its comment said the screenshots show a session selected in the window with its own terminal, but nothing waited for the terminal to show it.
- A screenshot is evidence for a person to look at: the suite asserts nothing about what it shows.

## Defences now in place

- Before that screenshot, the case now waits until the terminal shows beacon's own screen.
- A new case narrows the window to 410 px and widens it to 1200 px in three orders of resizing and selecting. At each width it waits until the terminal's text equals the selected session's tmux pane. It fails if the app does not pass the window's size to tmux, or does not switch the terminal to the selected session.
- The suite's README tells a case to wait for the terminal's text after a resize or a selection, before reading it or taking a screenshot.
