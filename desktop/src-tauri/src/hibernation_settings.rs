//! The hibernation settings file, `~/.claude-session-pool/session-settings.json` (docs/specs/session-workspace-idle-stop.md,
//! "Hibernation settings file"): the keeper reads it at each look; the app writes it from the settings card
//! (session-workspace-idle-stop::US-003). It is judged as the plugin's `readHibernationSettings` (src/hibernation.ts)
//! judges it; tests/fixtures/hibernation-settings.json holds the texts both are tested against.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::settings_file::{Staged, stage};

const NAME: &str = "session-settings.json";
const VERSION: u32 = 1;
/// The timeouts in hours the file may hold besides `null`, 不自动停止.
pub const HOURS: [u32; 4] = [1, 2, 4, 8];

/// Why the keeper cannot use the file (session-workspace-idle-stop::US-003/AC-03): the first that applies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Problem {
    /// The file cannot be read; `text` is the error's own text.
    Unreadable {
        text: String,
    },
    NotJson,
    NotObject,
    /// Its `version` is not the number 1.
    Version,
    /// Its `hibernateAfterHours` is missing or none of 1, 2, 4, 8 and `null`.
    Hours,
}

/// What the hibernation settings file holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Read {
    /// There is no file, and the keeper hibernates after 1 hour.
    Missing,
    /// The timeout in hours; none for 不自动停止.
    Usable {
        hours: Option<u32>,
    },
    Unusable {
        problem: Problem,
    },
}

pub struct HibernationSettingsFile {
    path: PathBuf,
}

impl HibernationSettingsFile {
    /// The hibernation settings file in the state folder `state` (`~/.claude-session-pool`).
    pub fn new(state: &Path) -> HibernationSettingsFile {
        HibernationSettingsFile {
            path: state.join(NAME),
        }
    }

    /// What the file holds, judged as the keeper judges it, which decodes the file as UTF-8 with any byte that is not
    /// replaced.
    pub fn read(&self) -> Read {
        match std::fs::read(&self.path) {
            Err(error) if error.kind() == ErrorKind::NotFound => Read::Missing,
            Err(error) => Read::Unusable {
                problem: Problem::Unreadable {
                    text: error.to_string(),
                },
            },
            Ok(bytes) => match judge(&String::from_utf8_lossy(&bytes)) {
                Ok(hours) => Read::Usable { hours },
                Err(problem) => Read::Unusable { problem },
            },
        }
    }

    /// Writes the timeout `hours` (none: 不自动停止) beside the file, to be put in its place with `Staged::commit`;
    /// refuses a timeout the file may not hold, writing nothing.
    pub fn stage(&self, hours: Option<u32>) -> Result<Staged, String> {
        if hours.is_some_and(|hours| !HOURS.contains(&hours)) {
            return Err(format!("{hours:?} 不是允许的休眠时长"));
        }
        let form = serde_json::json!({ "version": VERSION, "hibernateAfterHours": hours });
        let text = serde_json::to_string_pretty(&form).map_err(|error| error.to_string())? + "\n";
        stage(&self.path, &text)
    }

    /// Whether the keeper cannot use the file now, so that a save renames it aside.
    pub fn unusable(&self) -> bool {
        matches!(self.read(), Read::Unusable { .. })
    }
}

/// The timeout a file's text holds, or why it cannot be used, in the order the plugin checks (src/hibernation.ts).
pub fn judge(text: &str) -> Result<Option<u32>, Problem> {
    let data: Value = serde_json::from_str(text).map_err(|_| Problem::NotJson)?;
    let Value::Object(object) = data else {
        return Err(Problem::NotObject);
    };
    // The plugin compares JSON numbers, so `1.0` is version 1 too, and 2.0 hours are 2.
    if object.get("version").and_then(Value::as_f64) != Some(f64::from(VERSION)) {
        return Err(Problem::Version);
    }
    match object.get("hibernateAfterHours") {
        Some(Value::Null) => Ok(None),
        Some(Value::Number(number)) => number
            .as_f64()
            .and_then(|hours| {
                HOURS
                    .into_iter()
                    .find(|allowed| f64::from(*allowed) == hours)
            })
            .map(Some)
            .ok_or(Problem::Hours),
        _ => Err(Problem::Hours),
    }
}
