//! Which task each slot holds, read from a board's records (docs/specs/task-board.md, "Task status and records"): the
//! one its latest dispatch gave it, from that dispatch until the task leaves the slot (task-board::REQ-007).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use rusqlite::Connection;
use serde::Serialize;

use super::records::{added, moment};

/// What a board says of a slot it has dispatched a task to.
#[derive(Debug, Serialize)]
pub struct Slot {
    slot: String,
    /// The numbers of the tasks dispatched to it, whatever became of them.
    dispatched: BTreeSet<i64>,
    holds: Option<Held>,
}

/// The task a slot holds.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Held {
    task: i64,
    /// Whether a task report has ended its dispatch. The slot is on the task until then, and has reported it afterwards.
    reported: bool,
    dispatched_at: String,
}

/// A dispatch, with the status its task has now, the outcome and time of the report that ended it, if one did, and
/// whether the task is recorded to have left the slot since.
struct Dispatch {
    rowid: i64,
    task: i64,
    status: String,
    dispatched_at: String,
    in_force: bool,
    report: Option<(String, String)>,
    left: bool,
}

/// Each slot of the dispatches in `db`, whose records are known to be in their form, by its name.
pub(super) fn slots(db: &Connection) -> rusqlite::Result<Vec<Slot>> {
    // The latest dispatch of a slot, and of a task, is the last one written: the one with the greatest rowid.
    let mut latest_of_task = HashMap::new();
    let mut slots: BTreeMap<String, (BTreeSet<i64>, Dispatch)> = BTreeMap::new();
    let mut stmt = db.prepare(&format!(
        "SELECT dispatches.rowid, slot, task, status, dispatched_at, ended_at, outcome, reported_at, {}
         FROM dispatches JOIN tasks ON tasks.number = task LEFT JOIN reports ON reports.dispatch = dispatches.id
         ORDER BY dispatches.rowid",
        added(db, "dispatches", "left_at")?
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let slot: String = row.get(1)?;
        let dispatch = Dispatch {
            rowid: row.get(0)?,
            task: row.get(2)?,
            status: row.get(3)?,
            dispatched_at: row.get(4)?,
            in_force: row.get::<_, Option<String>>(5)?.is_none(),
            report: row.get::<_, Option<String>>(6)?.zip(row.get(7)?),
            left: row.get::<_, Option<String>>(8)?.is_some(),
        };
        latest_of_task.insert(dispatch.task, dispatch.rowid);
        let mut dispatched = slots.remove(&slot).map_or_else(BTreeSet::new, |(d, _)| d);
        dispatched.insert(dispatch.task);
        slots.insert(slot, (dispatched, dispatch));
    }
    let answered = db
        .prepare("SELECT task, answered_at FROM gates WHERE answered_at IS NOT NULL")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
    Ok(slots
        .into_iter()
        .map(|(slot, (dispatched, latest))| {
            let holds = latest.in_force
                || (latest_of_task[&latest.task] == latest.rowid
                    && still_reported(&latest, &answered));
            Slot {
                slot,
                dispatched,
                holds: holds.then_some(Held {
                    task: latest.task,
                    reported: !latest.in_force,
                    dispatched_at: latest.dispatched_at,
                }),
            }
        })
        .collect())
}

/// Whether the task of `dispatch`, the latest of its slot and of its task, has not left the slot and still is as the
/// report that ended the dispatch, or a gate put on it since, left it. `answered` holds the task and the time of each
/// gate's answer.
fn still_reported(dispatch: &Dispatch, answered: &[(i64, String)]) -> bool {
    let Some((outcome, reported_at)) = &dispatch.report else {
        return false;
    };
    if dispatch.left {
        return false;
    }
    match dispatch.status.as_str() {
        "awaiting_acceptance" | "gated" => true,
        "failed" => outcome == "failed",
        "ready" | "pending" => answered
            .iter()
            .any(|(task, at)| *task == dispatch.task && moment(at) > moment(reported_at)),
        _ => false,
    }
}
