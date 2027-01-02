# Command lines in the session workspace

> Related: [session-workspace](session-workspace.md), the window the command lines are part of; [session-workspace-task-board](session-workspace-task-board.md), whose drawer they share; [ADR-0005 — App-managed sessions run in a tmux server of the desktop app's own](../adr/0005-app-managed-sessions-in-the-apps-own-tmux-server.md), whose server they run in.

## Problem Statement

While they work with the app's sessions, the owner needs to run commands of their own in the same folder: one that asks for an answer, an editor, a server that goes on running. What they type after `!` in a session has no terminal, and a Terminal window stands apart from the sessions and has to be brought to the folder first.

## Solution

A drawer over the terminal area holds a project's command lines, each the owner's own shell, opened in the folder of the session they are looking at. They run on while the drawer or the app is closed, the sidebar shows where a command runs, and none in which something may still run is ended without a question.

For the interface text, see [session-workspace::REQ-004](session-workspace.md).

## User Stories

### session-workspace-command-line::US-001 Run a command of my own beside a session

As the owner, I open a command line in the folder of the session I am looking at, and go back to the session, in one step each, so that I need not leave the app to run a command.

- session-workspace-command-line::US-001/AC-01: A project's strip in the sidebar has a command-line button between its topology button and its create button, at every window width and whether the project is open or collapsed, with the icon Lucide `square-terminal` and the tooltip 命令行 or, for the project of the session shown, `` 命令行（⌃`） ``. Here and below, the session shown is the selected one, also while the creation card or the settings stand in its place. The button opens the drawer of [session-workspace-task-board::US-005/AC-01](session-workspace-task-board.md) with the project's command lines. What that criterion states of the area the drawer covers, of what lies under it, of the sidebar's selection, of a project's create menu, of choosing a row and of the sidebar's 设置 and new-dispatcher buttons holds for command lines too. While the drawer shows the project's command lines, the button is marked as pressed and closes the drawer.
- session-workspace-command-line::US-001/AC-02: The drawer shows one thing at a time: a command-line button changes it to its project's command lines from whatever it shows, and a task-board or topology button changes it from command lines to what that button opens.
- session-workspace-command-line::US-001/AC-03: `` ⌃` `` closes the drawer while it shows command lines, whichever project's, and otherwise does what the command-line button of the project of the session shown does. It works wherever the keyboard focus is, and closes an open create menu or drop-down. It is ⌃ with the key that types `` ` `` in the US keyboard layout, whatever the layout in use or an input method makes of that key, and counts once however long it is held down. Without a session in the workspace it opens nothing.
- session-workspace-command-line::US-001/AC-04: The drawer's close button stands where the task board's does and has the tooltip `` 收起命令行（⌃`），里面的继续运行 ``. Escape does not close the drawer while it shows command lines. After its close button or the project's has closed it, the keyboard focus is on the project's button; after `` ⌃` ``, it is in the terminal of the session shown or, where the terminal area shows no terminal, on the project's button.
- session-workspace-command-line::US-001/AC-05: A command line has the keyboard focus as soon as the drawer shows it, but for one that takes the place of one that has ended (session-workspace-command-line::REQ-001/AC-09).
- session-workspace-command-line::US-001/AC-06: The drawer's header shows the project's name above the title 命令行 and, after the title, the path of the folder in which the shell of the command line shown is or, while none is shown, in which one was to be opened, the home folder written `~`, cut with … where it does not fit and in full in its tooltip.
- session-workspace-command-line::US-001/AC-07: The drawer is opened for a folder: that of the session shown when this session is of the project, a worker's being its dispatcher's, and otherwise the project's folder, which is its main checkout or its folder outside Git. A new command line is opened in that folder.
- session-workspace-command-line::US-001/AC-08: The drawer shows the command line that it showed last when it was opened for the same project and folder since the app was started, while that one is open. Otherwise it shows the first one that was opened in that folder, and where there is none it opens a new one.
- session-workspace-command-line::US-001/AC-09: Where the folder in which one is to be opened is gone, none is opened. In place of the terminal stand 打不开命令行, 文件夹已经不在了：`<path>`, written as in session-workspace-command-line::US-001/AC-06, and the button 在项目文件夹里打开, which shows the first command line that was opened in the project's folder and waits for a command or, without one, opens one there. There is no button when it is the project's folder that is gone.
  > Pending: 打不开命令行 has the button 在项目文件夹里打开.
- session-workspace-command-line::US-001/AC-10: Where tmux opens none, or the shell ends within 5 seconds of its start with nothing typed into it, 打不开命令行 stands in place of the terminal and under it tmux's own message or `<shell>` 一启动就退出了。, `<shell>` being the shell's name.

### session-workspace-command-line::US-002 Leave a command running

As the owner, I leave a server or a long command running while I go back to the sessions, and see in the sidebar that it runs.

- session-workspace-command-line::US-002/AC-01: Closing the drawer, showing something else in it, selecting a session and closing the app end no command line and stop nothing that runs in one, and the app asks nothing about it. When the app is opened again, the command lines still open are there in the same order, each with what it has shown in the meantime.
- session-workspace-command-line::US-002/AC-02: While a command runs in one of a project's command lines ("What runs in a command line"), the project's command-line button has a green dot, and its tooltip goes on with ` · <commands> 正在运行`, `<commands>` being the names of those that run, in the order of the command lines and joined by 、.
  > Pending: a project's command-line button has a dot while a command runs.
- session-workspace-command-line::US-002/AC-03: A command line is no session: the sidebar has no row for it, 「n 在线」 does not count it, and hibernating, restoring and removing sessions leave it as it is.
- session-workspace-command-line::US-002/AC-04: A project stays listed while one of its command lines is open, also once its last session has been removed ([session-workspace-removal::US-001/AC-05](session-workspace-removal.md)). Without a session its card has 没有会话，命令行还开着 in place of the rows, and its strip has no topology button ([session-workspace-topology::US-001/AC-01](session-workspace-topology.md)). Once its last command line has ended too, it is listed no more.
  > Pending: a project without a session is listed while one of its command lines is open.
- session-workspace-command-line::US-002/AC-05: After a restart of the Mac there are no command lines, and no restore brings one back.
- session-workspace-command-line::US-002/AC-06: In a sidebar narrower than 260 px, as it is at window widths of 480 px or less ([session-workspace::US-002/AC-17](session-workspace.md)), a strip leaves out its folder icon. A strip with three numbers or more ([session-workspace-waiting::US-007/AC-07](session-workspace-waiting.md)) leaves it out in one narrower than 320 px.

### session-workspace-command-line::US-003 Work with several command lines

As the owner, I have several command lines in one project, such as one for a server and one to type in.

> Pending: the drawer has a tab for each of a project's command lines.

- session-workspace-command-line::US-003/AC-01: Above the terminal the drawer has a strip with a tab for each of the project's command lines, in the order in which they were opened, after them a button with the icon Lucide `plus` and the tooltip 再开一个, and at its right end the button 结束. The tab of the command line shown is marked as chosen. Tabs that do not fit scroll sideways, the chosen one in view, and the two buttons keep their places. While the drawer shows no command line (session-workspace-command-line::US-001/AC-09, session-workspace-command-line::US-001/AC-10), no tab is marked and there is no 结束.
- session-workspace-command-line::US-003/AC-02: A tab has the dot and the name that "What runs in a command line" gives and, where its shell is in another folder than the project's, that folder's name after them. It is at most 240 px wide; what does not fit is cut with …, the command before the folder. Its tooltip is `<commands> 正在运行` with the commands that run in it, or the shell's name while none does, and then ` · ` and the folder's path, written as in session-workspace-command-line::US-001/AC-06.
- session-workspace-command-line::US-003/AC-03: Choosing a tab shows its command line. 再开一个 opens one more, in the folder in which the shell of the one shown is or, while none is shown, in the project's folder, and shows it.

### session-workspace-command-line::US-004 End a command line

As the owner, I end a command line that I am done with, and nothing that still runs is stopped without my saying so.

- session-workspace-command-line::US-004/AC-01: A command line ends when its shell does, as with `exit`. What the shell leaves running then goes on.
- session-workspace-command-line::US-004/AC-02: 结束, with the tooltip 结束这个命令行, ends the command line shown at once when its shell waits for a command at that moment ("What runs in a command line").
  > Pending: the drawer has the button 结束.
- session-workspace-command-line::US-004/AC-03: Otherwise 结束 ends nothing at first. The button reads 确认结束, in the colours of a dangerous action, and has the keyboard focus, and a note under it, over the terminal, says `<commands>` 还没结束，会一起停掉。 with the names of all commands in the command line, suspended ones too, joined by 、, or, where none is found, 不知道里面有没有命令在跑，有的话会一起停掉。 The note follows what runs for as long as it stands. Choosing 确认结束 ends the command line with all that runs in it then ("Ending what runs"). The button keeps its width and nothing else moves.
  > Pending: the drawer has the button 结束.
- session-workspace-command-line::US-004/AC-04: 确认结束 reads 结束 again, and the note goes, on Escape, on Tab, on a press elsewhere in the window and once another command line is shown; after Escape and Tab the command line has the keyboard focus. Of clicks in quick succession only the first counts, on 结束 and on 确认结束 and also when another command line is shown between them, and a key held down counts as one press.
  > Pending: the drawer has the button 结束.
- session-workspace-command-line::US-004/AC-05: When the command line shown has ended, other than session-workspace-command-line::US-001/AC-10 states, the drawer shows the next one or, after the last one, the one before it. Without another one the drawer closes, and the keyboard focus goes where session-workspace-command-line::US-001/AC-04 has it after the close button, when 结束 or 确认结束 ended the command line, and where it has it after `` ⌃` `` otherwise (session-workspace-command-line::REQ-001/AC-09).

## Functional Requirements

### session-workspace-command-line::REQ-001 The terminal of a command line

- session-workspace-command-line::REQ-001/AC-01: [session-workspace::REQ-003/AC-01](session-workspace.md), session-workspace::REQ-003/AC-02 and session-workspace::REQ-003/AC-04 hold for a command line as for a session.
- session-workspace-command-line::REQ-001/AC-02: Every key but `` ⌃` `` and the app's shortcuts with ⌘ goes to the command line that has the keyboard focus, Escape and Ctrl+Z too, which session-workspace::REQ-003/AC-05 keeps from a session.
- session-workspace-command-line::REQ-001/AC-03: The mouse wheel scrolls through the last 50,000 lines that the command line has shown. In a program that fills the terminal and does not take the mouse, as `less`, it does what the arrow keys do. Typing or pasting while the terminal is scrolled back brings its end into view first, and all that is typed or pasted reaches the command line.
  > Pending: the mouse wheel scrolls a command line.
- session-workspace-command-line::REQ-001/AC-04: Pasted text reaches the program that reads it as a paste where the program asks for that, as zsh does, and otherwise as if it were typed.
- session-workspace-command-line::REQ-001/AC-05: Text selected with the mouse, by dragging, a word with a double click or a line with a triple click, is on the clipboard after the button is released. It stays marked, and the terminal stays scrolled as it is, until something is typed or the terminal is pressed again.
  > Pending: text selected in a command line is on the clipboard.
- session-workspace-command-line::REQ-001/AC-06: In a program that takes the mouse, the mouse is the program's. Nothing else done with the mouse in the terminal opens a menu of tmux's, or divides, adds to or ends a command line.
- session-workspace-command-line::REQ-001/AC-07: While a command prints faster than the window can draw, the window goes on answering, ⌃C reaches the command, and the terminal shows the end of the output as soon as the command stops; what was not drawn is there when the owner scrolls back.
  > Pending: the app takes the output of a command line no faster than the window draws it.
- session-workspace-command-line::REQ-001/AC-08: A key that is held down while the keyboard focus comes to a terminal, the session's or a command line's, types nothing there until it is pressed anew, and one that is held down while it comes to a project's command-line button does not press that button.
- session-workspace-command-line::REQ-001/AC-09: When the command line shown has ended, other than by 结束 or 确认结束 and other than session-workspace-command-line::US-001/AC-10 states, the keyboard focus goes to the one that takes its place or, without one, where session-workspace-command-line::US-004/AC-05 has it, but only after half a second in which no key is pressed. What is typed or pasted until then reaches nothing in the window, neither a terminal nor a button; `` ⌃` `` and the app's shortcuts with ⌘ work. The focus stays where it is while something else in the window has it, such as a project's create menu, or gets it meanwhile, and what is typed then goes there.

### session-workspace-command-line::REQ-002 The shell of a command line (direct acceptance)

A command line is the owner's login shell, run as [session-workspace](session-workspace.md), "Session environment", states for a session, without the variables by which a program finds the tmux server it runs in (`TMUX`, `TMUX_PANE`), so that `tmux` typed in it reaches the owner's own server. Claude Code started in it is given nothing of the app's: neither its plugin nor options. Of the tools of [session-workspace-creation::US-001/AC-02](session-workspace-creation.md) a command line needs tmux alone.

## Failure modes and boundaries

| Situation | Governing condition |
|---|---|
| The folder in which a command line would be opened is gone | session-workspace-command-line::US-001/AC-09 |
| tmux opens no command line, or the shell ends as it starts | session-workspace-command-line::US-001/AC-10 |
| It cannot be told whether something runs in the command line to be ended | session-workspace-command-line::US-004/AC-03 |
| The command line to be ended has ended already, also when the app's tmux server was started anew since and uses its ID for something else | Nothing is ended, and the drawer follows session-workspace-command-line::US-004/AC-05 |
| A command was started to outlive its terminal, as with `nohup` or `disown` | It counts as any other while it is on the terminal: 结束 asks about it and 确认结束 stops it, whereas `exit` leaves it running (session-workspace-command-line::US-004/AC-01) |
| A program has left the terminal, as a daemon does | It is no command of the command line any more, and goes on when that ends |
| A command runs as another user, as with `sudo` | In front it gets the hangup with which its terminal ends, and no more ("Ending what runs"). In the background the app cannot stop it, and the note of session-workspace-command-line::US-004/AC-03 says `<commands>` 停不掉，会继续运行。 of it, after what it says of the others |
| A command's name holds line breaks or markup | It is shown as plain text on one line; nothing in it can be opened or run |
| The output holds a sequence that asks the terminal for more than drawing, such as to set the clipboard or a window's title | It is ignored; for links, session-workspace-command-line::REQ-001/AC-01 |
| The workspace has command lines and no session | The sidebar lists their projects and does not say that there are no projects yet; the terminal area has the creation card without **Cancel**, as without a session ([session-workspace-creation::US-001/AC-05](session-workspace-creation.md)) |
| The app's tmux server is stopped | The command lines are gone with the sessions ([ADR-0005](../adr/0005-app-managed-sessions-in-the-apps-own-tmux-server.md)) |

> Pending: the drawer has the button 结束.

> Pending: the drawer has a tab for each of a project's command lines.

> Pending: a project without a session is listed while one of its command lines is open.

## Implementation Decisions

- **A command line's tmux session.** Each command line runs in a tmux session of its own in the app's tmux server, which has the tmux user options `@sw-command-line`, set to `1`; `@sw-project` and `@sw-project-key`, the project's name and key as in the workspace file ([session-workspace](session-workspace.md), "The workspace file"); and `@sw-folder`, the folder in which it was opened. It has none of the options by which a session of the workspace, a worker's or the keeper's tmux session is known. The app finds the command lines by these options and keeps nothing of them in a file. Two paths are one folder when they are the same once symbolic links are resolved.
- **A project kept by its command lines.** The project of an open command line is in `projects` of the workspace file: the app adds it when it finds the command line and the file does not hold it, as it does for a session, and takes it out once neither a session of it is in the file nor one of its command lines is open. So it keeps its name and its place.
  > Pending: a project without a session is listed while one of its command lines is open.
- **What runs in a command line.** The commands of a command line are the process groups on its terminal other than that of its shell, which is the process that its tmux session was started with. A command is in front while it has the terminal, is suspended while all its processes are stopped, and is in the background otherwise; it runs unless it is suspended. The shell waits for a command while it is in front, no other process group is on its terminal and it edits a line, for which a shell such as zsh or bash turns off the terminal's line mode (`ICANON`) and turns it on again while it works (measured with zsh 5.9, bash 3.2 and bash 5.2). The window shows what the latest refresh of the sidebar found; 结束 looks anew.
  > Pending: a project's command-line button has a dot while a command runs.

  | What is found | Dot | Name in the tab | 结束 |
  |---|---|---|---|
  | The shell waits for a command | none | the shell's | ends the command line |
  | A command in front | green | the command's | asks |
  | The shell in front and a command that runs in the background | green | the shell's | asks |
  | The shell in front and only suspended commands | none | the shell's | asks |
  | The shell in front and no command, while the shell edits no line, as in a loop of its own, or never does, as `dash` | none | the shell's | asks, as no command is found |
  | The processes or the terminal cannot be read | as before | as before | asks, as no command is found |

- **A command's name.** It is taken from the arguments of the process that leads the process group or, once that has ended, of the oldest one in it. A word that is an absolute path stands with its last part alone. An interpreter that was given a script by its absolute path, as the system starts one that was found by its name, is left out, and so is the script's extension: `node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs dev` is `pnpm dev`, and `node server.js` stays. The interpreters are `node`, `bun`, `deno`, `python`, `ruby`, `perl`, `php`, `sh`, `bash`, `dash`, `zsh` and `fish`, in any letter case and with or without a version number at the end. Where that process is a copy the shell has made of itself, as zsh makes one to go on with a function that was suspended, the name is taken from the next process of the group; a group of such copies alone is named only while there is no other command, with the shell's name. The shell's name is that of its program, such as `zsh`.
  > Pending: a project's command-line button has a dot while a command runs.
- **Ending what runs.** Each process group on the terminal but the shell's gets a hangup (`SIGHUP`), for which a suspended one is continued. What is still on the terminal 1 second later is asked to end (`SIGTERM`), and what is there 5 seconds after that is killed. Then the tmux session is ended, with which the system sends a hangup to the shell and to what is in front. Before each step the terminal's processes are read anew, and no other process gets a signal. The command line is not shown any more from the press that ends it; one that turns out not to have ended is shown again.
  > Pending: the drawer has the button 结束.
- **The strip's look.** The strip stands on the terminal's ground in the look of the UI kit's dark mode. Its dots are green `#46c17c`, and the dot of a project's button has the green of [session-workspace](session-workspace.md), "The sidebar's look".
  > Pending: the drawer has a tab for each of a project's command lines.

## Out of Scope

- **A command line and a session side by side**: the drawer covers the terminal area, as it does for a task board and a topology.
- **The folders in which a session's commands work**, such as a worktree that a worker goes to: the app knows the folder a session was started in.
- **Listing Claude Code that the owner starts in a command line**: it is a command as any other, and a session of the workspace is started from the creation card.
- **Another shell, font or colours, and names for tabs**: a command line is the login shell in the look of the sessions' terminal, and its tab says what runs in it.
