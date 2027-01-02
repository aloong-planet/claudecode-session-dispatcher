## Question

Where does the owner type a command of their own while they work with the app's sessions, without going to Terminal? In the middle of a session a command is needed that Claude Code's own `!` cannot run well, as it has no terminal: an editor, a server that goes on running, something that asks for an answer. Then the owner goes back to the session.

Does a button on the project's strip read as the way to it? Is it clear that closing the drawer ends nothing, which command line is shown, what runs in the others, and how one is ended? Can the owner tell which folder a command line is in when the project's sessions have different ones?

## Structure basis

The window is the app's session workspace window, its sidebar and the area beside it drawn by the shared app shell; the session workspace prototype's notes describe the sidebar. Tabs and buttons on the terminal's dark ground have the look of the owner's UI kit in its dark mode, as those of the app's offline view have.

The owner left two directions open, a row of its own in the sidebar and a drawer over the session. The page draws the drawer, which is the one of the task board and the topology: it covers the area beside the sidebar, comes and goes at once, and the sidebar stays.

### Opening and closing

- A project's strip has a command-line button after its topology button and before its create button. It opens the drawer with the project's command lines, is pressed while they are shown and then closes them, and changes an open drawer to its project.
- ⌃` does the same for the project of the session shown, wherever the focus is, and closes the drawer whichever project it shows. The button of that project names the key in its tooltip.
- The drawer also closes with its close button, and when a session is chosen in the sidebar. Escape, which closes the other drawers, does not close this one: every key but ⌃` is the command line's, Escape for an editor and also Ctrl+Z, which the app keeps from a session.
- The command line has the focus when the drawer opens. Closed with ⌃`, the session's terminal has it; closed with a button, the project's button has it.
- Closing ends nothing. What runs goes on, also after the app is closed. While a command runs in one of a project's command lines, its button has a green dot and its tooltip names the command.

### The folder

A command line opens in the folder of the session shown when that session is of its project, and otherwise in the project's folder. A dispatcher or a standalone session can be in another folder of the project, a linked worktree of the repository. Opened again beside a session of the same folder, the drawer shows the command line it showed last there; the first time it shows one that was opened in that folder, or opens one. The header gives the folder that the command line shown is in now.

Where the folder is gone, as a worktree that was deleted, the drawer says so in place of the terminal and has a button for the project's folder; it opens nothing by itself.

### Several

A project can have several command lines. A strip at the terminal's top has a tab for each in the order they were opened, a + that opens one more in the folder of the one shown, and 结束. A tab says the command that runs in it, after a green dot, or its shell while it waits for one, and then the name of its folder where that is not the project's. The command is the one the system lists for the terminal, without the folders of its files and without an interpreter before a script: `node …/pnpm.cjs dev` is `pnpm dev`. The tabs scroll sideways where they do not fit; the two buttons keep their places.

### Ending

- `exit` or 结束 ends the one shown. The next one is shown then, or the one before; after the last one the drawer closes.
- 结束 ends one that waits for a command at once. While a command runs in it, or one is suspended, it turns into 确认结束, and a note under it, over the terminal, names the command that stops with it. Nothing else moves. A press elsewhere, Escape or Tab takes the question back.
- After a restart of the Mac there are none, and a restore brings none back.

A project stays in the sidebar while one of its command lines is open, also without a session; its card then says 没有会话，命令行还开着.

In a window of 480 px or less a strip leaves out its folder icon, so that the project's name keeps some room beside its four buttons.

## Demo scaffolding

Not part of the design; do not implement:

- The group atlas 的命令行: none opened yet; one that waits; one that runs a server beside one that waits; six, with long commands and two folders; and one that cannot be opened, which chooses the session search-fix, whose folder is gone.
- The group atlas 的会话, which takes all sessions of atlas out of the workspace.
- The group 侧栏宽度: the sidebar's own width, and the narrowest the owner can drag it to.
- The command line is a stand-in that knows `pnpm dev`, `vim`, `git status`, `ls`, `cd`, `pwd`, `clear`, `fg`, `exit`, Ctrl+C, Ctrl+Z, Ctrl+D and Ctrl+L. In the app it is the owner's own shell. Its server writes a line every few seconds, whether it is shown or not.
- In the gallery the command line has the focus only once something on the page was chosen.

## Pending candidates

- The icon of the command-line button. The page has Lucide `square-terminal`, which is recommended; `candidates-command-line.html` shows it beside `terminal`.

## Uncovered dimensions

Chinese, light theme and desktop view only. The page has no command line that fails to open for another reason than its folder, no shell other than zsh, and no project whose folder itself is gone. Selecting and copying text, links in the output and programs that draw the whole screen, but for the editor, are not exercised.
