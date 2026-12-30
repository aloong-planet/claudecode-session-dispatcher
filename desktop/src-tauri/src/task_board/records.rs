use rusqlite::Connection;
use std::collections::HashSet;
use std::error::Error;

const MAX_SAFE: i64 = (1 << 53) - 1;

// The board writer uses JavaScript String.trim(). Its whitespace set includes BOM
// and excludes NEXT LINE, unlike Rust's char::is_whitespace.
pub(super) fn has_text(s: &str) -> bool {
    s.contains(|c: char| c != '\u{feff}' && (!c.is_whitespace() || c == '\u{85}'))
}

fn timestamp(s: &str) -> bool {
    let Some(local) = s.strip_suffix('Z').or_else(|| s.strip_suffix("+00:00")) else {
        return false;
    };
    let (whole, fraction) = local
        .split_once('.')
        .map_or((local, None), |(w, f)| (w, Some(f)));
    if fraction.is_some_and(|f| f.is_empty() || !f.bytes().all(|b| b.is_ascii_digit())) {
        return false;
    }
    let pattern = b"0000-00-00T00:00:00";
    if whole.len() != pattern.len()
        || !whole.bytes().zip(pattern).all(|(b, &p)| {
            if p == b'0' {
                b.is_ascii_digit()
            } else {
                b == p
            }
        })
    {
        return false;
    }
    let year: u16 = whole[..4].parse().unwrap();
    let days = match &whole[5..7] {
        "01" | "03" | "05" | "07" | "08" | "10" | "12" => "31",
        "04" | "06" | "09" | "11" => "30",
        "02" if year.is_multiple_of(400)
            || (year.is_multiple_of(4) && !year.is_multiple_of(100)) =>
        {
            "29"
        }
        "02" => "28",
        _ => return false,
    };
    ("01"..=days).contains(&&whole[8..10])
        && &whole[11..13] < "24"
        && &whole[14..16] < "60"
        && &whole[17..19] < "60"
}

/// The moment `s` names, a text `timestamp` takes, as a value that orders as time does: its whole seconds, and its
/// fraction without the zeros at its end.
pub(super) fn moment(s: &str) -> (&str, &str) {
    let local = s
        .strip_suffix('Z')
        .or_else(|| s.strip_suffix("+00:00"))
        .unwrap_or(s);
    let (whole, fraction) = local.split_once('.').unwrap_or((local, ""));
    (whole, fraction.trim_end_matches('0'))
}

/// The form of a session ID (docs/specs/claude-session-pool-startup.md, "Session IDs").
fn session_id(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// What a query selects for `column` of `table`: null where the file lacks it, which an earlier version of the plugin
/// created (docs/specs/task-board.md, "Board file").
pub(super) fn added(db: &Connection, table: &str, column: &str) -> rusqlite::Result<String> {
    let present = db
        .prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2")?
        .exists((table, column))?;
    Ok(if present {
        format!("{table}.{column}")
    } else {
        "NULL".to_owned()
    })
}

fn slot(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub(super) fn inspect(db: &Connection) -> Result<(), Box<dyn Error>> {
    match inspect_rows(db)? {
        true => Ok(()),
        false => Err("invalid task board records".into()),
    }
}

fn inspect_rows(db: &Connection) -> rusqlite::Result<bool> {
    let mut tasks = HashSet::new();
    let mut stmt = db.prepare("SELECT number, description, created_at FROM tasks")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let number: i64 = row.get(0)?;
        let _: Option<String> = row.get(1)?;
        if !(1..=MAX_SAFE).contains(&number)
            || !tasks.insert(number)
            || !timestamp(&row.get::<_, String>(2)?)
        {
            return Ok(false);
        }
    }
    let mut pairs = HashSet::new();
    let mut stmt = db.prepare("SELECT task, depends_on FROM dependencies")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let task = row.get::<_, i64>(0)?;
        let parent = row.get::<_, i64>(1)?;
        if !tasks.contains(&task) || !tasks.contains(&parent) || !pairs.insert((task, parent)) {
            return Ok(false);
        }
    }
    let mut ids = HashSet::new();
    let mut reported = HashSet::new();
    let mut stmt = db.prepare(&format!(
        "SELECT id, task, slot, dispatched_at, ended_at, ended_by, {}, {} FROM dispatches",
        added(db, "dispatches", "session_id")?,
        added(db, "dispatches", "left_at")?
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let name: String = row.get(2)?;
        if id.len() != 12
            || !id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || !ids.insert(id.clone())
            || !tasks.contains(&row.get::<_, i64>(1)?)
            || !slot(&name)
            || !timestamp(&row.get::<_, String>(3)?)
            || !row
                .get::<_, Option<String>>(6)?
                .is_none_or(|id| session_id(&id))
        {
            return Ok(false);
        }
        let end: Option<String> = row.get(4)?;
        let reason: Option<String> = row.get(5)?;
        let left: Option<String> = row.get(7)?;
        if left.is_some_and(|time| reason.as_deref() != Some("report") || !timestamp(&time)) {
            return Ok(false);
        }
        match (end, reason.as_deref()) {
            (None, None) => (),
            (
                Some(time),
                Some(
                    why @ ("report" | "status" | "dispatch" | "clear" | "recycle" | "close"
                    | "release"),
                ),
            ) if timestamp(&time) => {
                if why == "report" {
                    reported.insert(id);
                }
            }
            _ => return Ok(false),
        }
    }
    let mut stmt = db.prepare(&format!(
        "SELECT dispatch, outcome, summary, reported_at, {}, {} FROM reports",
        added(db, "reports", "session_id")?,
        added(db, "reports", "status_set_at")?
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let summary: String = row.get(2)?;
        if !reported.remove(&row.get::<_, String>(0)?)
            || !matches!(row.get::<_, String>(1)?.as_str(), "succeeded" | "failed")
            || !has_text(&summary)
            || summary.chars().count() > 2000
            || !timestamp(&row.get::<_, String>(3)?)
            || !row
                .get::<_, Option<String>>(4)?
                .is_none_or(|id| session_id(&id))
            || !row
                .get::<_, Option<String>>(5)?
                .is_none_or(|time| timestamp(&time))
        {
            return Ok(false);
        }
    }

    let mut gates = HashSet::new();
    let mut stmt =
        db.prepare("SELECT id, task, question, options, put_at, answer, answered_at FROM gates")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        if !gates.insert(id)
            || !tasks.contains(&row.get::<_, i64>(1)?)
            || !has_text(&row.get::<_, String>(2)?)
            || !timestamp(&row.get::<_, String>(4)?)
        {
            return Ok(false);
        }
        let options = match row.get::<_, Option<String>>(3)? {
            None => None,
            Some(json) => match serde_json::from_str::<Vec<String>>(&json) {
                Ok(items) if items.len() >= 2 => Some(items),
                _ => return Ok(false),
            },
        };
        match (
            row.get::<_, Option<String>>(5)?,
            row.get::<_, Option<String>>(6)?,
        ) {
            (None, None) => (),
            (Some(answer), Some(time))
                if has_text(&answer)
                    && timestamp(&time)
                    && options.is_none_or(|items| items.contains(&answer)) => {}
            _ => return Ok(false),
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    // docs/specs/task-board.md, "Board file": the forms of a time that a file may hold.
    #[test]
    fn moments_order_as_time_does_in_every_form_a_time_may_have() {
        assert_eq!(
            moment("2026-12-30T09:00:00Z"),
            moment("2026-12-30T09:00:00.000+00:00")
        );
        assert_eq!(
            moment("2026-12-30T09:00:00.5Z"),
            moment("2026-12-30T09:00:00.500Z")
        );
        for (earlier, later) in [
            ("2026-12-30T09:00:00Z", "2026-12-30T09:00:00.001Z"),
            ("2026-12-30T09:00:00.49Z", "2026-12-30T09:00:00.5Z"),
            ("2026-12-30T09:00:00.999+00:00", "2026-12-30T09:00:01Z"),
        ] {
            assert!(moment(earlier) < moment(later), "{earlier} {later}");
        }
    }

    #[test]
    fn inspection_checks_even_closed_dispatches_old_reports_and_answered_gates() {
        let mut db = Connection::open_in_memory().unwrap();
        // An externally supplied file can lack the writer's constraints.
        db.execute_batch(r#"
            CREATE TABLE tasks(number, description, created_at);
            CREATE TABLE dependencies(task, depends_on);
            CREATE TABLE dispatches(id, task, slot, dispatched_at, ended_at, ended_by);
            CREATE TABLE reports(dispatch, outcome, summary, reported_at);
            CREATE TABLE gates(id, task, question, options, put_at, answer, answered_at);
            INSERT INTO tasks VALUES(1,NULL,'2000-02-29T23:59:59.999999+00:00'),(2,'','0000-01-01T00:00:00Z');
            INSERT INTO dependencies VALUES(2,1);
            INSERT INTO dispatches VALUES('012345abcdef',1,'A.1_-','2024-01-01T00:00:00Z','2024-01-02T00:00:00Z','report');
            INSERT INTO dispatches SELECT 'abcdef012345',task,slot,dispatched_at,ended_at,ended_by FROM dispatches;
            INSERT INTO reports SELECT id,'succeeded','done',ended_at FROM dispatches;
            INSERT INTO gates VALUES(1,1,'Ship?', '["yes","no"]','2024-01-01T00:00:00Z','yes','2024-01-02T00:00:00Z');
        "#).unwrap();
        db.execute("UPDATE reports SET summary=?", ["🚀".repeat(2000)])
            .unwrap();
        // The tables of an earlier version, and then with the columns that came later.
        inspect(&db).unwrap();
        db.execute_batch(
            r#"
            ALTER TABLE dispatches ADD COLUMN session_id;
            ALTER TABLE dispatches ADD COLUMN left_at;
            ALTER TABLE reports ADD COLUMN session_id;
            ALTER TABLE reports ADD COLUMN status_set_at;
        "#,
        )
        .unwrap();
        inspect(&db).unwrap();
        db.execute_batch(
            r#"
            UPDATE dispatches SET session_id='0B6F3C1E-5d4a-4e8b-9f2a-7c1d2e3f4a5b', left_at='2024-01-03T00:00:00Z' WHERE rowid=1;
            UPDATE reports SET session_id='78744021-cd3b-490e-b601-5575fbb91cd6', status_set_at='2024-01-03T00:00:00.5+00:00' WHERE rowid=1;
        "#,
        )
        .unwrap();
        inspect(&db).unwrap();
        for change in [
            "UPDATE tasks SET number=9007199254740992 WHERE number=2",
            "UPDATE tasks SET description=x'00'",
            "UPDATE tasks SET created_at='1900-02-29T00:00:00Z'",
            "UPDATE tasks SET created_at='2000-02-29T24:00:00Z'",
            "INSERT INTO dependencies VALUES(2,1)",
            "UPDATE dependencies SET task=9",
            "UPDATE dependencies SET depends_on=9",
            "UPDATE dispatches SET task=9 WHERE rowid=1",
            "UPDATE dispatches SET slot='.bad' WHERE rowid=1",
            "UPDATE dispatches SET id='012345abcdeG' WHERE rowid=1",
            "UPDATE dispatches SET dispatched_at='2000-02-29T00:00:00-01:00' WHERE rowid=1",
            "UPDATE dispatches SET ended_at=NULL WHERE rowid=1",
            "UPDATE dispatches SET ended_by='unknown' WHERE rowid=1",
            "UPDATE reports SET dispatch='other' WHERE rowid=1",
            "UPDATE dispatches SET ended_by='recycle' WHERE rowid=1",
            "UPDATE dispatches SET session_id='s-1' WHERE rowid=1",
            "UPDATE dispatches SET session_id='0b6f3c1e-5d4a-4e8b-9f2a-7c1d2e3f4a5g' WHERE rowid=1",
            "UPDATE dispatches SET left_at='then' WHERE rowid=1",
            "DELETE FROM reports WHERE rowid=1; UPDATE dispatches SET ended_by='recycle' WHERE rowid=1",
            "UPDATE reports SET session_id='s-1' WHERE rowid=1",
            "UPDATE reports SET status_set_at='then' WHERE rowid=1",
            "UPDATE reports SET outcome='unknown' WHERE rowid=1",
            "UPDATE reports SET summary=summary || 'x' WHERE rowid=1",
            "UPDATE reports SET summary=char(65279) WHERE rowid=1",
            "UPDATE reports SET reported_at='2024-01-01T12:00:00.Z' WHERE rowid=1",
            "UPDATE gates SET task=9",
            "UPDATE gates SET question=''",
            "UPDATE gates SET options='[1,2]'",
            "UPDATE gates SET options='[\"yes\"]'",
            "UPDATE gates SET options='{}'",
            "UPDATE gates SET options='broken'",
            "UPDATE gates SET answer='maybe'",
            "UPDATE gates SET answered_at=NULL",
            "UPDATE gates SET answer=NULL",
            "UPDATE gates SET answered_at='yesterday'",
        ] {
            let tx = db.transaction().unwrap();
            tx.execute_batch(change).unwrap();
            assert!(inspect(&tx).is_err(), "accepted {change}");
            tx.rollback().unwrap();
        }
    }
}
