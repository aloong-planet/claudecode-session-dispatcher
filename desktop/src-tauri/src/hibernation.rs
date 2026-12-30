//! The hibernation marks the keeper writes (docs/specs/session-workspace-idle-stop.md, "Hibernation mark"): the app
//! reads them to show which sessions are hibernated, and removes a session's mark before it starts the session
//! (session-workspace-idle-stop::US-001/AC-05). A mark is read in the form the plugin's `parseHibernationMark`
//! (plugin/hooks/pool-rule.ts) reads it, so that the window, the keeper and the plugin's server agree on which session is
//! hibernated; tests/fixtures/hibernation-marks.json holds the texts both are tested against.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::group::group_key;

/// The timeouts in hours a mark may give (docs/specs/session-workspace-idle-stop.md, "Hibernation settings file").
const HOURS: [u32; 4] = [1, 2, 4, 8];

/// A session's hibernation mark, as far as the app uses it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mark {
    /// The moment of hibernation, as the mark gives it.
    pub hibernated_at: String,
    /// The hibernation timeout in hours under which the keeper hibernated the session.
    pub after_hours: u32,
}

/// The mark file of the session named `session_name` in `folder`, its symbolic links resolved, under the state folder
/// `state` (`~/.claude-session-pool`): keyed as a dispatcher's roster is, a worker's folder being its dispatcher's.
pub fn mark_path(state: &Path, folder: &Path, session_name: &str) -> PathBuf {
    state
        .join("hibernated")
        .join(format!("{}.json", group_key(folder, session_name)))
}

/// The mark of the session named `session_name` in `folder`, its symbolic links resolved: none without the file, and
/// none when it cannot be read or is not in its form, as the failure-mode row "A hibernation mark cannot be read or is
/// not in its form" says.
pub fn read_mark(state: &Path, folder: &Path, session_name: &str) -> Option<Mark> {
    let text = std::fs::read_to_string(mark_path(state, folder, session_name)).ok()?;
    parse_mark(&text, folder.to_str()?, session_name)
}

/// The mark that `text`, the text of the mark file of the session named `session_name` in `folder`, holds; none when it
/// is not in its form, a mark whose `name` or `folder` differs from what its key names among them.
pub fn parse_mark(text: &str, folder: &str, session_name: &str) -> Option<Mark> {
    let fields: Value = serde_json::from_str(text).ok()?;
    let fields = fields.as_object()?;
    if fields.get("version")?.as_f64()? != 1.0
        || fields.get("name")?.as_str()? != session_name
        || fields.get("folder")?.as_str()? != folder
    {
        return None;
    }
    let hibernated_at = fields.get("hibernatedAt")?.as_str()?;
    if !is_moment(hibernated_at) {
        return None;
    }
    let hours = fields.get("afterHours")?.as_f64()?;
    let after_hours = HOURS
        .into_iter()
        .find(|allowed| f64::from(*allowed) == hours)?;
    Some(Mark {
        hibernated_at: hibernated_at.to_string(),
        after_hours,
    })
}

/// Removes the mark of the session named `session_name` in `folder`, whose symbolic links are resolved here. Errs when
/// it is there and cannot be removed.
pub fn remove_mark(state: &Path, folder: &Path, session_name: &str) -> Result<(), String> {
    let folder = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    let path = mark_path(state, &folder, session_name);
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("无法删除休眠标记 {}：{error}", path.display()))
        }
        _ => Ok(()),
    }
}

/// Whether `text` is a moment the plugin takes: `YYYY-MM-DDTHH:MM:SS`, up to three digits of fraction and `Z`, and a
/// time JavaScript's `Date.parse` reads, which takes any day up to 31 in any month and 24:00:00 with no fraction.
pub(crate) fn is_moment(text: &str) -> bool {
    let Some(text) = text.strip_suffix('Z') else {
        return false;
    };
    let (seconds, fraction) = match text.split_once('.') {
        Some((seconds, fraction)) => (seconds, Some(fraction)),
        None => (text, None),
    };
    if fraction.is_some_and(|fraction| {
        fraction.is_empty() || fraction.len() > 3 || !fraction.bytes().all(|b| b.is_ascii_digit())
    }) {
        return false;
    }
    let bytes = seconds.as_bytes();
    let shape = "dddd-dd-ddTdd:dd:dd".as_bytes();
    if bytes.len() != shape.len()
        || !bytes.iter().zip(shape).all(|(byte, want)| match want {
            b'd' => byte.is_ascii_digit(),
            other => byte == other,
        })
    {
        return false;
    }
    let number = |at: usize| u32::from(bytes[at] - b'0') * 10 + u32::from(bytes[at + 1] - b'0');
    let (month, day, hour, minute, second) =
        (number(5), number(8), number(11), number(14), number(17));
    let no_fraction = fraction.is_none_or(|fraction| fraction.bytes().all(|b| b == b'0'));
    (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && minute <= 59
        && second <= 59
        && (hour <= 23 || (hour == 24 && minute == 0 && second == 0 && no_fraction))
}
