window.PROTOTYPE_APP = { name: 'Session Dispatcher', icon: null };
window.PROTOTYPES = [
  { module: 'session-workspace', type: 'ui', id: 'single-window', name: 'Session workspace', path: 'session-workspace/prototype-single-window.html' },
  { module: 'session-workspace', type: 'ui', id: 'topology', name: 'Project topology', path: 'session-workspace/prototype-topology.html' },
  { module: 'session-workspace', type: 'ui', id: 'command-line', name: 'Command line', path: 'session-workspace/prototype-command-line.html' },
  { module: 'session-workspace', type: 'candidates', id: 'command-line-icon', name: 'Command line: its icon', path: 'session-workspace/candidates-command-line.html' },
  { module: 'task-board', type: 'ui', id: 'board', name: 'Task board', path: 'task-board/prototype-board.html' },
  { module: 'task-board', type: 'logic', id: 'worker-state', name: "A worker's state", path: 'task-board/worker-state/index.html' },
];
