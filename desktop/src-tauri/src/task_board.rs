//! Reads the plugin's task board. No SQL or database handle crosses the webview boundary.

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

mod held;
mod records;

/// A dispatcher's board as the window reads it.
#[derive(Debug, Default, Serialize)]
pub struct Board {
    tasks: Vec<Task>,
    /// The slots a task was ever dispatched to, each with the task it holds now.
    slots: Vec<held::Slot>,
}

#[derive(Debug, Serialize)]
struct Task {
    number: i64,
    title: String,
    tier: Option<String>,
    status: String,
    /// The tasks it depends on, whatever their status.
    dependencies: Vec<i64>,
    slot: Option<String>,
    report: Option<Report>,
    gate: Option<Gate>,
}

/// The latest task report of a task.
#[derive(Debug, Serialize)]
struct Report {
    slot: String,
    summary: String,
    /// The session ID of the conversation that gave it; none where the board has none recorded.
    conversation: Option<String>,
}

#[derive(Debug, Serialize)]
struct Gate {
    question: String,
    options: Vec<String>,
}

type Error = Box<dyn std::error::Error>;

fn open(path: &Path) -> rusqlite::Result<Connection> {
    // A plugin writer can commit new WAL frames. Do not mark the file immutable: that disables change detection.
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;
    Ok(db)
}

/// The board file of the pool whose key is `key` ([`crate::group::group_key`]).
fn board_file(state: &Path, key: &str) -> PathBuf {
    state.join("group-boards").join(format!("{key}.sqlite"))
}

pub fn read(state: &Path, folder: &Path, dispatcher: &str) -> Result<Board, String> {
    let folder = fs::canonicalize(folder).unwrap_or_else(|_| folder.to_owned());
    let path = board_file(state, &crate::group::group_key(&folder, dispatcher));
    load(&path, &folder, dispatcher).map_err(|err| format!("{}: {err}", path.display()))
}

/// What differs after each write to the board of the pool whose key is `key`, and not after a read: of its file, and of the
/// log beside it that takes the latest writes, the time of the last change and the length. A log without writes is left
/// out, as reading the board makes one.
pub fn last_written(state: &Path, key: &str) -> [Option<(SystemTime, u64)>; 2] {
    let board = board_file(state, key);
    [board.clone(), board.with_extension("sqlite-wal")].map(|file| {
        let held = fs::metadata(file).ok().filter(|held| held.len() > 0)?;
        Some((held.modified().ok()?, held.len()))
    })
}

fn load(path: &Path, folder: &Path, dispatcher: &str) -> Result<Board, Error> {
    match fs::symlink_metadata(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Board::default()),
        Err(err) => return Err(err.into()),
        Ok(meta) if !meta.is_file() => return Err("not a regular file".into()),
        Ok(_) => (),
    }
    let mut db = open(path)?;
    let tx = db.transaction()?;
    let version: i64 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version != 1 {
        return Err(format!("unsupported user_version {version}").into());
    }
    let mode: String = tx.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if mode != "wal" {
        return Err(format!("expected WAL journal mode, found {mode}").into());
    }
    let valid: bool = tx.query_row("SELECT count(*)=1 AND coalesce(sum(directory=?1 AND dispatcher=?2 AND next_number<=9007199254740991 AND next_number=(SELECT coalesce(max(number),0)+1 FROM tasks)),0)=1 FROM board", (folder.to_str(), dispatcher), |r| r.get(0))?;
    if !valid {
        return Err("invalid board identity or next task number".into());
    }
    if tx.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("a row references a missing record".into());
    }
    records::inspect(&tx)?;
    let mut tasks = Vec::new();
    let mut stmt = tx.prepare("SELECT number,title,tier,status FROM tasks ORDER BY number")?;
    let mut rows = stmt.query([])?;
    let mut deps =
        tx.prepare("SELECT depends_on FROM dependencies WHERE task=? ORDER BY depends_on")?;
    let mut slots = tx.prepare("SELECT slot FROM dispatches WHERE task=? AND ended_at IS NULL")?;
    let mut reports = tx.prepare(&format!(
        "SELECT slot,summary,{} FROM reports JOIN dispatches ON dispatches.id=reports.dispatch WHERE task=? ORDER BY reports.rowid DESC LIMIT 1",
        records::added(&tx, "reports", "session_id")?
    ))?;
    let mut gates =
        tx.prepare("SELECT question,options FROM gates WHERE task=? AND answered_at IS NULL")?;
    while let Some(row) = rows.next()? {
        let number: i64 = row.get(0)?;
        let title: String = row.get(1)?;
        let tier: Option<String> = row.get(2)?;
        let status: String = row.get(3)?;
        if number < 1
            || !records::has_text(&title)
            || !matches!(tier.as_deref(), None | Some("light" | "standard" | "core"))
            || !matches!(
                status.as_str(),
                "pending"
                    | "ready"
                    | "dispatched"
                    | "awaiting_acceptance"
                    | "gated"
                    | "failed"
                    | "completed"
            )
        {
            return Err(format!("invalid task #{number}").into());
        }
        let dependencies = deps
            .query_map([number], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut active = slots.query([number])?;
        let slot = active.next()?.map(|r| r.get(0)).transpose()?;
        if active.next()?.is_some() || (status == "dispatched") != slot.is_some() {
            return Err(format!("task #{number}: status and active dispatch disagree").into());
        }
        let report = reports
            .query([number])?
            .next()?
            .map(|r| {
                Ok::<_, rusqlite::Error>(Report {
                    slot: r.get(0)?,
                    summary: r.get(1)?,
                    conversation: r.get(2)?,
                })
            })
            .transpose()?;
        if status == "awaiting_acceptance" && report.is_none() {
            return Err(format!("task #{number}: missing acceptance report").into());
        }
        let mut open_gates = gates.query([number])?;
        let gate = if let Some(g) = open_gates.next()? {
            let options: Option<String> = g.get(1)?;
            Some(Gate {
                question: g.get(0)?,
                options: options
                    .map(|s| serde_json::from_str(&s))
                    .transpose()?
                    .unwrap_or_default(),
            })
        } else {
            None
        };
        if open_gates.next()?.is_some() || (status == "gated") != gate.is_some() {
            return Err(format!("task #{number}: status and unanswered gate disagree").into());
        }
        tasks.push(Task {
            number,
            title,
            tier,
            status,
            dependencies,
            slot,
            report,
            gate,
        });
    }
    let slots = held::slots(&tx)?;
    Ok(Board { tasks, slots })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_board_connection_refuses_a_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.sqlite");
        Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE tasks(number INTEGER)")
            .unwrap();
        let db = open(&path).unwrap();
        assert_eq!(
            db.execute("INSERT INTO tasks VALUES (1)", [])
                .unwrap_err()
                .sqlite_error_code(),
            Some(rusqlite::ErrorCode::ReadOnly)
        );
    }
}
