## Question

When a dispatcher or a standalone session has ended its turn, does the owner find out without looking for it, also while they are in another app or away from the Mac? Do they get to that session in one step to give it its next instruction, tell it from one that has long been idle, and tell what is finished from what is held up until they answer?

## Structure basis

The window is the app's session workspace window, its sidebar drawn by the shared app shell; the session workspace prototype's notes describe both. The Mac around it, a title bar and the Dock, is context, but for the number on the app's icon and what closing the window does, which are part of the design.

Where a finished session stands follows the direction the owner chose: in 等你处理, with what waits for an answer.

- **The mark.** A dispatcher or a standalone session that has ended its turn is labelled 做完了 in place of 空闲, on a purple ground, in its row and its detail header, its icon and dot purple, until the owner has seen it. One whose turn an error ended, such as a lost connection or a usage limit, is labelled 出错停下 instead, in red. A dispatcher is marked at every end of its turn, also while its workers run; an unanswered gate's label stands before the mark in its row. A worker has no mark: its row says what has become of its task.
- **等你处理.** What waits for an answer comes first, then what an error stopped, then what is done, each in the order of the projects below. A session that has stopped has its name on the first line; under it are the project, for a dispatcher how many of its workers still run, and the latest prompt, and at the line's end 做完了 or 出错停下. A dispatcher with a gate that has also stopped has both items. The heading counts them all, and the last line says 还有 n 件做完的 when nothing else is folded away. While everything in it is done, the block is purple in place of orange.
- **Seen.** A session has been seen once the window in front has shown it for a second and the owner has done something in the window since it stopped: moved the pointer, scrolled, pressed a key, chosen it. Its item then goes and its label is 空闲 again. So stepping quickly through the block, or a double click, takes no mark away. One that stops while it is on the screen keeps the mark until the owner does something, as nobody may be at the Mac. Nothing is seen under a drawer, the settings or the creation card. The focus stays on the item; when that goes it moves to the heading, or to the session's row when the block has gone. The heading goes on with the item that followed.
- **A collapsed project** has on its strip the number of items that wait for an answer, of sessions an error stopped, of done ones and of busy ones, after an orange, a red, a purple and a green dot.
- **The Dock.** The app's icon has the number of 等你处理, and none while there is nothing. Closing the window leaves the app running with its number; choosing the icon opens the window again, with the session it showed.

## Demo scaffolding

The floating bar is not part of the design; do not implement it. The first switch sets what waits for the owner: a prompt, a gate and done sessions; done sessions alone; one that an error stopped beside a done one; nothing. Giving the shown session its next instruction stands for typing into its terminal: the session works for three seconds and is done. While a worker or a session that works is shown, the first idle dispatcher or standalone session is shown and gets it. With the pointer left on the bar meanwhile, the owner is not at the Mac. Another session is done on the second action, as long as one works.

The topology, command-line, task-board, create and settings buttons are still.

## Uncovered dimensions

Chinese, light theme and desktop view only. The terminal is a still picture of a session's screen. The Dock shows no more than the app's icon among others. Quitting the app, hibernation, offline sessions and the number's look above 99 are not exercised.
