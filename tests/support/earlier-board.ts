/**
 * A board file as the plugin created it before its tables had the columns `session_id`, `left_at` and `status_set_at`
 * (docs/specs/task-board.md, "Board file"), with a row of every kind. The tables are that version's own definition,
 * kept here as it was: it does not follow src/board.ts.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const TABLES = `
CREATE TABLE board (directory TEXT NOT NULL, dispatcher TEXT, next_number INTEGER NOT NULL);
CREATE TABLE tasks (
  number INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  tier TEXT CHECK (tier IN ('light', 'standard', 'core')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'dispatched', 'awaiting_acceptance', 'gated', 'failed', 'completed')),
  created_at TEXT NOT NULL
);
CREATE TABLE dependencies (
  task INTEGER NOT NULL REFERENCES tasks (number),
  depends_on INTEGER NOT NULL REFERENCES tasks (number),
  PRIMARY KEY (task, depends_on)
);
CREATE TABLE dispatches (
  id TEXT PRIMARY KEY,
  task INTEGER NOT NULL REFERENCES tasks (number),
  slot TEXT NOT NULL,
  dispatched_at TEXT NOT NULL,
  ended_at TEXT,
  ended_by TEXT CHECK (ended_by IN ('report', 'status', 'dispatch', 'clear', 'recycle', 'close', 'release'))
);
CREATE TABLE reports (
  dispatch TEXT PRIMARY KEY REFERENCES dispatches (id),
  outcome TEXT NOT NULL,
  summary TEXT NOT NULL,
  reported_at TEXT NOT NULL
);
CREATE TABLE gates (
  id INTEGER PRIMARY KEY,
  task INTEGER NOT NULL REFERENCES tasks (number),
  question TEXT NOT NULL,
  options TEXT,
  put_at TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT
);
`;

const ROWS = `
INSERT INTO tasks VALUES
  (1, 'Accepted', 'Two lines' || char(10) || 'of it', 'core', 'completed', '2026-12-01T09:00:00.000Z'),
  (2, 'Awaits acceptance', NULL, 'standard', 'awaiting_acceptance', '2026-12-01T09:00:00.000Z'),
  (3, 'Is worked on', NULL, NULL, 'dispatched', '2026-12-01T09:00:00.000Z'),
  (4, 'Gated after its report', NULL, NULL, 'gated', '2026-12-01T09:00:00.000Z'),
  (5, 'Reported failed', NULL, NULL, 'failed', '2026-12-01T09:00:00.000Z'),
  (6, 'Never dispatched', NULL, 'light', 'ready', '2026-12-01T09:00:00.000Z'),
  (7, 'Waits for others', NULL, NULL, 'pending', '2026-12-01T09:00:00.000Z'),
  (8, 'Its gate answered after its report', NULL, NULL, 'ready', '2026-12-01T09:00:00.000Z'),
  (9, 'Reported failed, then set to failed by hand', NULL, NULL, 'failed', '2026-12-01T09:00:00.000Z'),
  (10, 'Taken from every slot it was given', NULL, NULL, 'ready', '2026-12-01T09:00:00.000Z'),
  (11, 'Reported by one slot and then by another', NULL, NULL, 'awaiting_acceptance', '2026-12-01T09:00:00.000Z'),
  (12, 'Reported done, then set to failed by hand', NULL, NULL, 'failed', '2026-12-01T09:00:00.000Z'),
  (13, 'Reported failed, then set to ready by hand', NULL, NULL, 'ready', '2026-12-01T09:00:00.000Z'),
  (14, 'Its gate answered before its report, then set to ready by hand', NULL, NULL, 'ready', '2026-12-01T09:00:00.000Z'),
  (15, 'Its gate answered after its report, and waits for another', NULL, NULL, 'pending', '2026-12-01T09:00:00.000Z');
INSERT INTO dependencies VALUES (7, 3), (7, 6), (15, 3);
INSERT INTO dispatches VALUES
  ('000000000001', 1, 'w1', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('000000000002', 2, 'w2', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('000000000003', 3, 'w3', '2026-12-01T10:00:00.000Z', NULL, NULL),
  ('000000000004', 4, 'w4', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('000000000005', 5, 'w5', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('000000000008', 8, 'w6', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.5Z', 'report'),
  ('000000000009', 9, 'w7', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('00000000000a', 10, 'w8', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'status'),
  ('00000000000b', 10, 'w9', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'dispatch'),
  ('00000000000c', 10, 'w10', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'clear'),
  ('00000000000d', 10, 'w11', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'recycle'),
  ('00000000000e', 10, 'w12', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'close'),
  ('00000000000f', 10, 'w13', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'release'),
  ('0000000000b1', 11, 'w14', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('0000000000b2', 11, 'w15', '2026-12-01T12:00:00+00:00', '2026-12-01T13:00:00+00:00', 'report'),
  ('0000000000b3', 12, 'w16', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('0000000000b4', 13, 'w17', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('0000000000b5', 14, 'w18', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report'),
  ('0000000000b6', 15, 'w19', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', 'report');
INSERT INTO reports VALUES
  ('000000000001', 'succeeded', 'Merged', '2026-12-01T11:00:00.000Z'),
  ('000000000002', 'succeeded', 'Delivered', '2026-12-01T11:00:00.000Z'),
  ('000000000004', 'succeeded', 'Needs a decision', '2026-12-01T11:00:00.000Z'),
  ('000000000005', 'failed', 'Could not finish', '2026-12-01T11:00:00.000Z'),
  ('000000000008', 'failed', 'Needed a decision', '2026-12-01T11:00:00.5Z'),
  ('000000000009', 'failed', 'Could not finish either', '2026-12-01T11:00:00.000Z'),
  ('0000000000b1', 'failed', 'Not mine to finish', '2026-12-01T11:00:00.000Z'),
  ('0000000000b2', 'succeeded', 'Finished it', '2026-12-01T13:00:00+00:00'),
  ('0000000000b3', 'succeeded', 'Done, it said', '2026-12-01T11:00:00.000Z'),
  ('0000000000b4', 'failed', 'Could not start', '2026-12-01T11:00:00.000Z'),
  ('0000000000b5', 'succeeded', 'Done as answered', '2026-12-01T11:00:00.000Z'),
  ('0000000000b6', 'succeeded', 'Needs another decision', '2026-12-01T11:00:00.000Z');
INSERT INTO gates VALUES
  (1, 4, 'Which way?', '["left","right"]', '2026-12-01T12:00:00.000Z', NULL, NULL),
  (2, 8, 'Which version?', NULL, '2026-12-01T11:00:00.5Z', 'The next', '2026-12-01T11:00:00.51Z'),
  (3, 6, 'Now?', '["yes","no"]', '2026-12-01T09:30:00.000Z', 'yes', '2026-12-01T09:40:00.000Z'),
  (4, 1, 'Merge it?', NULL, '2026-12-01T11:10:00.000Z', 'Yes', '2026-12-01T11:20:00.000Z'),
  (5, 14, 'Which form?', NULL, '2026-12-01T09:30:00.000Z', 'The short one', '2026-12-01T09:40:00.000Z'),
  (6, 15, 'Before the other?', NULL, '2026-12-01T11:10:00.000Z', 'No', '2026-12-01T11:20:00.000Z');
`;

/**
 * What each slot of the file holds: the task, and whether it has reported it; null for none. w7's task had left it when
 * `task_status` set the task, which the file does not record, so w7 counts as holding it (docs/specs/task-board.md, "A
 * reported task left its slot under an earlier version of the plugin").
 */
export const EARLIER_HOLDS: Record<string, [task: number, reported: boolean] | null> = {
  w1: null,
  w2: [2, true],
  w3: [3, false],
  w4: [4, true],
  w5: [5, true],
  w6: [8, true],
  w7: [9, true],
  w8: null,
  w9: null,
  w10: null,
  w11: null,
  w12: null,
  w13: null,
  w14: null,
  w15: [11, true],
  w16: null,
  w17: null,
  w18: null,
  w19: [15, true],
};

/** Writes the file at `path`: the board of the pool of `directory`, or of the dispatcher session `dispatcher` that the desktop app started there. */
export function writeEarlierBoard(path: string, directory: string, dispatcher?: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA journal_mode = WAL; BEGIN; ${TABLES} ${ROWS} PRAGMA user_version = 1;`);
    db.prepare("INSERT INTO board VALUES (?, ?, 16)").run(directory, dispatcher ?? null);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
