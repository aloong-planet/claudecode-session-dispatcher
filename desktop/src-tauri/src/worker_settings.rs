//! The worker settings file, `~/.claude-session-pool/worker-settings.json`: the model, effort and permission mode that
//! worker sessions start with when their dispatcher passes none (docs/specs/claude-session-pool.md, "Worker settings
//! file"). The plugin's server only reads it; the app writes it from the worker settings card
//! (session-workspace::US-004).

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::workspace_file::utc_stamp;

const NAME: &str = "worker-settings.json";
const VERSION: u32 = 1;
const EFFORTS: [&str; 6] = ["auto", "low", "medium", "high", "xhigh", "max"];
const PERMISSION_MODES: [&str; 5] = ["auto", "acceptEdits", "default", "plan", "dontAsk"];

/// What a worker session starts with where its dispatcher passes no value (claude-session-pool::REQ-009).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerSettings {
    pub model: String,
    pub effort: String,
    pub permission_mode: String,
}

/// Why the plugin's server refuses a worker settings file (claude-session-pool::REQ-009/AC-02): the first that applies,
/// in the order the server checks them.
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
    /// The first of `model`, `effort` and `permissionMode` that is missing or not a text.
    NotText {
        key: &'static str,
    },
    /// The first of them whose value claude-session-pool::CON-003 does not allow.
    NotAllowed {
        key: &'static str,
        value: String,
    },
}

/// What the worker settings file holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Read {
    /// There is no file, and the server uses the defaults of claude-session-pool::REQ-009/AC-01.
    Missing,
    Usable {
        values: WorkerSettings,
    },
    /// The server refuses the file.
    Unusable {
        problem: Problem,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Form<'a> {
    version: u32,
    model: &'a str,
    effort: &'a str,
    permission_mode: &'a str,
}

pub struct WorkerSettingsFile {
    path: PathBuf,
}

impl WorkerSettingsFile {
    /// The worker settings file in the state folder `state` (`~/.claude-session-pool`).
    pub fn new(state: &Path) -> WorkerSettingsFile {
        WorkerSettingsFile {
            path: state.join(NAME),
        }
    }

    /// What the file holds, judged as the plugin's server judges it (src/worker-settings.ts), which decodes the file
    /// as UTF-8 with any byte that is not replaced.
    pub fn read(&self) -> Read {
        match std::fs::read(&self.path) {
            Err(error) if error.kind() == ErrorKind::NotFound => Read::Missing,
            Err(error) => Read::Unusable {
                problem: Problem::Unreadable {
                    text: error.to_string(),
                },
            },
            Ok(bytes) => match judge(&String::from_utf8_lossy(&bytes)) {
                Ok(values) => Read::Usable { values },
                Err(problem) => Read::Unusable { problem },
            },
        }
    }

    /// Writes `values` in place of the file, whole, so that the server never reads half of it. A file the server
    /// refuses ends up renamed `worker-settings.json.unreadable-<now>` beside it, and that name is returned. Values
    /// claude-session-pool::CON-003 does not allow are refused, and nothing is written. A save that fails errs with the
    /// error's own text and leaves the file, an unusable one included, with its name and content.
    pub fn save(&self, values: &WorkerSettings, now: SystemTime) -> Result<Option<String>, String> {
        if let Some((key, value)) = not_allowed(values) {
            return Err(format!("{key} 的值 {value} 不是允许的取值"));
        }
        if let Some(folder) = self.path.parent() {
            std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
        }
        let form = Form {
            version: VERSION,
            model: &values.model,
            effort: &values.effort,
            permission_mode: &values.permission_mode,
        };
        let text = serde_json::to_string_pretty(&form).map_err(|error| error.to_string())? + "\n";
        // Written beside it first: a folder that cannot be written fails here, before the file is touched.
        let partial = self
            .path
            .with_file_name(format!("{NAME}.{}.partial", std::process::id()));
        if let Err(error) = std::fs::write(&partial, text) {
            let _ = std::fs::remove_file(&partial);
            return Err(error.to_string());
        }
        // An unusable file gets its new name beside the old one while the old still holds the path: the server reads
        // a path with no file as the defaults of claude-session-pool::REQ-009/AC-01, which would start a worker the
        // owner's file refuses. A folder cannot be given a second name, so it is renamed, and for a moment no file
        // is there. A file already holding the new name fails the save; it is not written over.
        let aside = match self.read() {
            Read::Unusable { .. } => {
                let name = format!("{NAME}.unreadable-{}", utc_stamp(now));
                let to = self.path.with_file_name(&name);
                let linked =
                    !std::fs::symlink_metadata(&self.path).is_ok_and(|found| found.is_dir());
                let named = if linked {
                    std::fs::hard_link(&self.path, &to)
                } else {
                    std::fs::rename(&self.path, &to)
                };
                if let Err(error) = named {
                    let _ = std::fs::remove_file(&partial);
                    return Err(error.to_string());
                }
                Some((name, linked))
            }
            Read::Missing | Read::Usable { .. } => None,
        };
        if let Err(error) = std::fs::rename(&partial, &self.path) {
            let _ = std::fs::remove_file(&partial);
            match &aside {
                Some((name, true)) => {
                    let _ = std::fs::remove_file(self.path.with_file_name(name));
                }
                Some((name, false)) => {
                    let _ = std::fs::rename(self.path.with_file_name(name), &self.path);
                }
                None => {}
            }
            return Err(error.to_string());
        }
        Ok(aside.map(|(name, _)| name))
    }
}

/// The values of a file's text, or why the server refuses it, in the order it checks (src/worker-settings.ts).
fn judge(text: &str) -> Result<WorkerSettings, Problem> {
    let data: Value = serde_json::from_str(text).map_err(|_| Problem::NotJson)?;
    let Value::Object(object) = data else {
        return Err(Problem::NotObject);
    };
    // The server compares JSON numbers, so `1.0` is version 1 too.
    if object.get("version").and_then(Value::as_f64) != Some(f64::from(VERSION)) {
        return Err(Problem::Version);
    }
    let text_of = |key: &'static str| match object.get(key) {
        Some(Value::String(value)) => Ok(value.clone()),
        _ => Err(Problem::NotText { key }),
    };
    let values = WorkerSettings {
        model: text_of("model")?,
        effort: text_of("effort")?,
        permission_mode: text_of("permissionMode")?,
    };
    match not_allowed(&values) {
        Some((key, value)) => Err(Problem::NotAllowed { key, value }),
        None => Ok(values),
    }
}

/// The key and value of the first of the values that claude-session-pool::CON-003 does not allow, checked as the
/// server checks them: AC-02, AC-07, then AC-03.
fn not_allowed(values: &WorkerSettings) -> Option<(&'static str, String)> {
    if !model_allowed(&values.model) {
        return Some(("model", values.model.clone()));
    }
    if !EFFORTS.contains(&values.effort.as_str()) {
        return Some(("effort", values.effort.clone()));
    }
    if !PERMISSION_MODES.contains(&values.permission_mode.as_str()) {
        return Some(("permissionMode", values.permission_mode.clone()));
    }
    None
}

/// `^[A-Za-z0-9._\[\]/:@+-]{1,128}$` (claude-session-pool::CON-003/AC-02).
fn model_allowed(model: &str) -> bool {
    (1..=128).contains(&model.len())
        && model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._[]/:@+-".contains(&byte))
}
