//! The seen records (docs/specs/session-workspace-waiting.md, "Seen record"): when the owner saw each dispatcher and
//! standalone session last, which the app writes, and the keeper reads in src/seen-records.ts.
//! tests/fixtures/seen-record.json holds what both are tested against.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::group::group_key;
use crate::staged_file::stage;
use crate::utc::{is_utc_time, utc_time};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    version: u32,
    name: String,
    folder: PathBuf,
    seen_at: String,
}

/// The seen record of the session named `session_name` in `folder`, its symbolic links resolved, under the state folder
/// `state` (`~/.claude-session-pool`): keyed as a dispatcher's roster is.
pub fn record_path(state: &Path, folder: &Path, session_name: &str) -> PathBuf {
    state
        .join("seen")
        .join(format!("{}.json", group_key(folder, session_name)))
}

/// When the owner saw the sessions whose records could not be written, by the records' paths: the app goes by these until
/// it is quit.
type Unwritten = HashMap<PathBuf, String>;

/// The seen records under the state folder.
pub struct SeenRecords {
    state: PathBuf,
    unwritten: Mutex<Unwritten>,
}

impl SeenRecords {
    pub fn new(state: &Path) -> SeenRecords {
        SeenRecords {
            state: state.to_path_buf(),
            unwritten: Mutex::default(),
        }
    }

    /// When the owner saw last the session named `session_name` that runs in `folder`, its symbolic links resolved, as
    /// `utc_time` gives a time. One without a record counts as seen `now`, and gets its record; none for one whose record
    /// cannot be read or is not in its form, which the owner has never seen.
    pub fn of_running(&self, folder: &Path, session_name: &str, now: SystemTime) -> Option<String> {
        let path = record_path(&self.state, folder, session_name);
        let mut unwritten = self.unwritten();
        if let Some(seen_at) = unwritten.get(&path) {
            return Some(seen_at.clone());
        }
        match std::fs::read_to_string(&path) {
            Ok(text) => seen_at(&text, folder, session_name),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                Some(write(&mut unwritten, path, folder, session_name, now))
            }
            Err(_) => None,
        }
    }

    /// Notes that the owner has seen the session named `session_name` in `folder`, its symbolic links resolved, `now`.
    pub fn saw(&self, folder: &Path, session_name: &str, now: SystemTime) {
        let path = record_path(&self.state, folder, session_name);
        write(&mut self.unwritten(), path, folder, session_name, now);
    }

    /// Held while a record is read or written, so that no two are written at the same time.
    fn unwritten(&self) -> MutexGuard<'_, Unwritten> {
        self.unwritten
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// Writes the record at `path`, of the session named `session_name` in `folder`, and gives its time, `now`. What cannot be
/// written is kept in `unwritten`.
fn write(
    unwritten: &mut Unwritten,
    path: PathBuf,
    folder: &Path,
    session_name: &str,
    now: SystemTime,
) -> String {
    let record = Record {
        version: 1,
        name: session_name.to_string(),
        folder: folder.to_path_buf(),
        seen_at: utc_time(now),
    };
    let written = serde_json::to_string_pretty(&record)
        .map_err(|error| error.to_string())
        .and_then(|text| stage(&path, &(text + "\n")))
        .and_then(|staged| staged.commit(false, now));
    match written {
        Ok(_) => unwritten.remove(&path),
        Err(error) => {
            eprintln!(
                "The seen record {} could not be written: {error}",
                path.display()
            );
            unwritten.insert(path, record.seen_at.clone())
        }
    };
    record.seen_at
}

/// When the owner saw the session named `session_name` in `folder`, as `text`, the text of its seen record, says; none
/// when it is not in its form, as one that names another session.
fn seen_at(text: &str, folder: &Path, session_name: &str) -> Option<String> {
    let record: Record = serde_json::from_str(text).ok()?;
    let is_its_own = record.version == 1 && record.name == session_name && record.folder == folder;
    (is_its_own && is_utc_time(&record.seen_at)).then_some(record.seen_at)
}
