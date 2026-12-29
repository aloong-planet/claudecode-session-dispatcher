## Question

Can someone find a worker that needs input in a compact multi-project sidebar and switch to the correct terminal when workers in different groups have the same name? After a host restart, can they bring back one project, one pool or one standalone session, and see what is coming back, what waits its turn and what stays offline? Can they start the first dispatcher in an empty workspace, see which tools are missing, and add another dispatcher later without losing their place?

Is the sidebar clear when it puts the tasks first? What waits for the owner stands at its top with its question; each project is a card with its name on a strip; a worker with something to do is its task over its own name, and the free ones share a line. Can the owner tell projects, dispatchers and workers apart at a glance, the selected row from the one under the pointer, and what each worker is on? Does one step from 等你处理 bring them to the right session? Do the settings, the count of online sessions and the app's mark find their place in the sidebar, without a rail beside it?

These parts are readings drawn for the owner to confirm, not decisions taken with the owner:

- The words of a prompt that waits, from what Claude Code says of it: 要你批准一个操作, 有一个问题要你回答, and otherwise 终端里有提示等你.
- Choosing a gate in 等你处理 shows its dispatcher's session, where the owner answers.
- 等你处理 lists three and folds the rest, in the order of the list below it.
- 设置, chosen again while the settings are shown, leaves them, as nothing else in the sidebar's header or foot leads back to the session.
- 启动中 for a worker that is starting without a task, and 任务板读不出来 for one that runs no turn while its dispatcher's board cannot be read.
- What a window of 480 px or less leaves out, below.

Where does the owner set the model, effort and permission mode with which worker sessions start when their dispatcher passes none, and can they tell what is saved, what an unusable settings file means and what saving changes?

When the owner starts a dispatcher, can they choose one of the projects that Claude Code and Codex list instead of choosing a folder each time, find one among a hundred, tell a project of the workspace from the list's projects, and still choose another folder?

Can the owner start a standalone session in a project, a session of the same level as a dispatcher and without workers, tell it from a dispatcher in the sidebar and on the creation card, and restore it on its own?

## Structure basis

The window is the app's session workspace window: a sidebar and a flexible detail area; the detail header with the ancestor path, the session name, what the session is about and its state; the offline view in place of the terminal; the creation card in the terminal area, and in its place the missing-tools card while a tool is missing. Buttons, text fields, the segmented control, the dropdown and the alert are in the flat look of the owner's UI kit, which is the app's; the sidebar and the window's ground are in the kit's glass look. The sidebar is drawn by the shared app shell, which the task board and the topology prototypes draw too. The terminal is a still picture of a session's screen: in the app the owner types into the terminal itself.

### The sidebar

It follows the direction the owner chose on the design canvas, 任务优先, with a flat glass card per project and without a rail beside it. It has no pane of its own: its cards stand on the window's ground, which is light grey with a purple light at the window's left. It is 324 px wide, 260 px in a window of 760 px or less and 166 px in one of 480 px or less. From top to bottom:

- **Header**: the app's mark, 会话工作区, the button that collapses every project while one is open (Lucide `chevrons-down-up`) and expands them all while none is (`chevrons-up-down`), not shown without a project, and the new-dispatcher button, marked while the creation card is open.
- **等你处理**, an orange block that is there while something waits for the owner. Its heading has the count. Each item has its question on one line and, under it, where it is (project, session, and a worker's task) and what it is: 终端 for a prompt in a session's terminal, 闸门 #n for an unanswered gate on the board of a dispatcher that runs, whose question is the gate's own. They stand in the order of the projects below, a dispatcher's prompt before its gates and before its workers. Three are listed; 还有 n 件 lists them all, in at most two fifths of the window's height and scrolling beyond that, and 收起 folds them again. Choosing one shows its session, opens its project when that is collapsed and brings its row into view. The heading goes from the selected session to the next one that waits, and round again. The keyboard focus stays on the item or the heading chosen.
- **Projects**, a list of cards that scrolls and fades out above the foot.
- **Foot**: 设置, marked while the settings are shown, and the count of online sessions.

A project's card is made as a task's card is on the board: a thin edge, hardly a shadow, no light along its top, and white glass that lets the ground through. Its name stands after Lucide `folder` on a light purple strip, with a chevron behind it and at the right the restore button, the topology button (`waypoints`) and the create button (`plus`). The name collapses and expands the project; the strip stays at the list's top while the project's rows pass under it, also when the project is collapsed there. A collapsed project is its strip alone, with how many of its sessions and gates wait for the owner and how many of its sessions work.

In the card, each pool and then each standalone session:

- A dispatcher is one line: Lucide `network` in the colour of its state, its name, its restore button, its task-board button (`square-kanban`) with the completed and all tasks of its board, and its state's label. The button has no numbers while the board has no task or cannot be read, and in a window of 760 px or less. A standalone session is such a line with `message-square` and without a task-board button.
- A worker that holds a task, works or waits for the owner is two lines: its task's title, or the latest prompt of one at work without a task; then its name, its task's number and, where the label does not say it, how its session ended (`worker-04 · #16 · 已休眠`), with the state's label at the end. With neither title nor prompt its name takes the first line.
- The other workers of the pool are free and share a line under one dot: their names after the word of their state, 空闲 first, then 已休眠, 已离线 and the rest. Choosing a name shows that session.
- A thin line runs from the dispatcher's icon through the dots of its workers.

Which label and dot a session has is in the task board prototype's notes. In the sidebar a label is plain text; only 等你处理 and 闸门 have a ground. The selected row has a light purple ground and a thin purple edge, and keeps them under the pointer; any other row under the pointer has a lighter ground alone. A row that is brought into view, by a choice or by the keyboard, stops clear of the strip at the list's top and of the fade at its foot. Once the list is scrolled, its rows stay where they are when 等你处理 takes more or less room; a list at its top stays at its top.

In a window of 480 px or less 等你处理 is its heading alone, a dispatcher's and a standalone session's line leaves its label to the icon's colour, a worker's second line leaves out the number, a collapsed project its counts, and the header the mark, the foot the count. Every button stays at every width.

### Restoring

As the app has it: a project, a pool and a standalone session each have a restore button (`rotate-ccw`), shown while a restore would bring back one of the sessions it covers. One restore runs at a time, bringing back a dispatcher before its workers, and those chosen meanwhile wait in the order chosen. A running one's button is a turning `loader-circle` that cannot be chosen, a waiting one's an `x` that takes it back. The sessions a restore has still to bring back are labelled 恢复中, those of a waiting one 等待恢复; afterwards one that had nothing to bring back is labelled 已跳过 and one that did not come back 恢复失败. An offline session's view has its label, its reason and, while its row's or its pool's button is shown, that button in words.

### Worker settings

This page demonstrates the layout of the worker settings. For the card the app has, see [worker-settings](../../specs/worker-settings.md). 设置 gives the terminal area to a settings card, as the creation card takes it; the sidebar stays and shows no row as selected. Choosing a row or an item of 等你处理, 设置 again or 取消 returns to the session's terminal, and changes not saved are dropped. The model is a monospace text field checked against the model pattern before Save; effort is a row of segments; permission mode is a dropdown, the fallback the owner agreed to for segments that do not fit the card, with the chosen mode's meaning under it. Save writes all three at once and stays on the card. Without a settings file the card says the values are the defaults. An unusable settings file is named with what is wrong, the card shows the defaults, and Save renames the file beside it and writes a new one.

### Known projects

The projects that Claude Code and Codex list follow the structure the owner chose: while there are any, the creation card's folder field is the label 项目, a search box, a list that shows about five and a half rows and scrolls, and under it the button 选择其他文件夹…, which opens the macOS folder picker. A row has the folder's name, the tools that list it (left out at widths of 480 px or less) and its path; the row of the chosen folder has a check mark, whether it was chosen in the list or in the picker. The search box filters by name and path, Up and Down move the row Return chooses, and the cursor is in the search box when the card opens. Once a folder is chosen, the card shows its path, its project of the workspace and the name field, as before. With no project to list the folder field is the picker row alone.

### Standalone sessions

They follow what the owner settled. A project's create button opens a menu of two items, 会话池 and 普通会话, each after its row's icon, and does not collapse the project. Choosing an item opens the creation card for that project with that kind chosen, the project's main checkout as the folder, which the card lets the owner change, and the name prefilled. The creation card and the missing-tools card have a control of two segments under their heading, 类型: 会话池 or 普通会话; the sidebar header's button, 新建会话池, opens the card with 会话池 chosen. What is created is named a 会话池, a dispatcher with the workers it opens; the dispatcher itself stays 主会话 wherever the interface names it. The card's title and hint name the chosen kind, and the prefilled name follows it (`dispatcher`, `session`, each numbered from 2 when taken) until the owner types a name. A project's dispatchers and standalone sessions share its names: a taken name is refused with the kind of the session that has it. A standalone session is listed after the project's dispatchers and their workers. The missing-tools card lists the tools the chosen kind needs: a standalone session does not need Node.

## Demo scaffolding

The floating bar is not part of the design; do not implement it. Workspace switches between the sample sessions and an empty workspace. Local tools stands for what is installed on the machine; it is detected only on reset, on reopening the app and on Recheck. Known projects, shown with the creation card, stands for the projects that the configuration of Claude Code and Codex lists and that are on disk outside temporary folders: many (fifteen, so the list scrolls; one folder name twice, a long name and path, projects listed by one tool or by both), three, or none. Chosen folder, shown with the creation card, stands for what the macOS folder picker returns: a worktree of the existing atlas repository, a different repository also named atlas, or a plain folder. Settings file and Save result, shown with the settings card, stand for the worker settings file (missing, holding saved values, or unusable) and for whether writing it succeeds. Local tools also has a machine without Node, on which a standalone session can be started and restored and a dispatcher cannot, and one without Claude Code, on which no running session has a state.

Reset restores the sample data. Restarting the host ends all processes: every session is offline, and a restore then brings one session back every 0.9 seconds. dotfiles has no restore button, as its only session has no conversation. Reopening the app reattaches to the sessions that run, ends a restore that was under way and forgets what earlier ones said.

The task-board button and the topology button lead to the prototypes that draw those drawers, whichever dispatcher or project they stand on.

## Uncovered dimensions

Chinese, light theme and desktop view only. Real terminal emulation, the macOS folder picker, durable storage, timing and process recovery are not exercised. Reading the two configuration files, a file that cannot be read, and the order by Claude Code's last input time are not exercised: the sample is in that order already. At 410 px the card is 206 px wide, so a row shows the start of its path only. The permission modes' meanings follow Claude Code's documentation of permission modes. Samples include three projects, one of them with a standalone session only, two dispatchers in one project, standalone sessions beside dispatchers, duplicate names, a long slot name, an idle empty slot, a permission wait, an unanswered gate, a task that awaits acceptance and a missing transcript. No sample has a hibernated session, which the task board and the topology prototypes have, nor a session that a restore sets out for and fails to bring back. The page copies the UI kit's look in its own styles rather than using the compiled React components.
