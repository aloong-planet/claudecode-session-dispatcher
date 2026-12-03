## Question

Can someone find a worker that needs input in a compact multi-project roster and switch to the correct terminal when workers in different groups have the same name? Can they distinguish a live reattach from restoring conversations after a host restart? Can they start the first dispatcher in an empty workspace, see which tools are missing, and add another dispatcher later without losing their place?

## Structure basis

The supplied single-window design uses a 52 px navigation rail, a 272 px desktop roster and a flexible terminal area. The workspace is selected in the rail; Projects, Search and Settings follow the Agent Shed menu and are visual references only. The roster header contains the workspace title, a new-dispatcher button and live counts. Projects group dispatchers and their workers. Each desktop row shows a session name, task and state; idle rows use a hollow dot without a label. Collapsing a project does not change which terminal is open.

The detail header places the ancestor path above the session name and task. A dismissible workspace notice shares the header on desktop and floats over the terminal at widths of 760 px or less. Dismissing the explanation before recovery leaves the restore action available; dismissing a completed recovery summary removes the notice. A waiting session highlights its prompt; an offline session shows the reason in a centred empty state. At 480 px or less the roster hides task subtitles and state labels. Input and history stay with the selected session. No shell, agent or system service is contacted.

Creation happens in place, the direction the owner chose: the header and terminal give way to one card in the terminal area. With no sessions the roster says there are no projects and the card is shown without Cancel. Later, the roster's + button opens the same card; Cancel or choosing a row returns to that terminal. When tmux or Claude Code is missing the card lists both tools with their state, install help for the missing ones and a Recheck action, and offers no Start. With both found the card asks for a folder; after one is chosen it shows the resulting project and a name field prefilled with the first free `dispatcher` name in that project. A name an existing dispatcher of the project has is refused inline. Start adds the dispatcher under its project and opens its terminal.

## Demo scaffolding

The floating bar is not part of the design; do not implement it. Workspace switches between the sample sessions and an empty workspace. Local tools stands for what is installed on the machine; it is detected only on reset, on reopening the app and on Recheck. Chosen folder stands for what the macOS folder picker returns: a worktree of the existing atlas repository, a different repository also named atlas, or a plain folder. Reset restores the sample data. Reopening the app reattaches to live sessions. Restarting the host ends all processes; the in-app restore action targets all projects, bringing back each dispatcher and its saved workers. An empty slot and a missing transcript stay offline with distinct results.

## Uncovered dimensions

Chinese, light theme and desktop view only. Real terminal emulation, the macOS folder picker, streaming, permission execution, durable storage, timing and process recovery are not exercised. The Claude Code install help names no command. Samples include two projects, two dispatchers in one project, duplicate names, a long slot name, an idle empty slot, a permission wait and a missing transcript. The UI uses standalone prototype styling rather than a compiled React dependency.
