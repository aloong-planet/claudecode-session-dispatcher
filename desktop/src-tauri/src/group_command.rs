//! The plugin's command with which the app judges and restores the slots of a dispatcher's pool as the pool's own
//! `restore` does (ADR-0009; docs/specs/session-workspace.md, "Judging and restoring workers"): `src/group-command.ts`
//! beside the app's copy of the plugin, run with Node.

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use serde::Deserialize;
use serde_json::json;

use crate::tmux::inherited_by_mistake;

/// How the pool's `restore` would judge a slot now (claude-session-pool::US-008/AC-04).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Verdict {
    #[serde(rename = "restore")]
    Restore,
    #[serde(rename = "not gone")]
    NotGone,
    #[serde(rename = "name taken")]
    NameTaken,
    #[serde(rename = "no look record")]
    NoLookRecord,
    #[serde(rename = "no entry")]
    NoEntry,
    #[serde(rename = "no work")]
    NoWork,
    #[serde(rename = "ended by recycle")]
    EndedByRecycle,
    #[serde(rename = "conversation held")]
    ConversationHeld,
    /// One a later plugin gives that this app does not know.
    #[serde(other)]
    Other,
}

/// A slot of a dispatcher's roster, as the plugin judges it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotJudgement {
    pub name: String,
    /// The session name the slot's session answers to.
    pub session_name: String,
    pub verdict: Verdict,
    /// The conversation the pool's look record names for the slot.
    pub session_id: Option<String>,
    /// For a slot `restore` would resume: whether the transcript of its conversation can be found.
    pub transcript: Option<bool>,
}

/// The plugin's command, run with `node`, the PATH the app's sessions get.
#[derive(Debug, Clone)]
pub struct GroupCommand {
    node: PathBuf,
    script: PathBuf,
    path: OsString,
}

impl GroupCommand {
    /// The command beside the app's copy of the plugin, `plugin_dir`, run with `node` and the PATH `path`.
    pub fn new(node: PathBuf, plugin_dir: &Path, path: OsString) -> GroupCommand {
        let script = plugin_dir
            .parent()
            .unwrap_or(plugin_dir)
            .join("src")
            .join("group-command.ts");
        GroupCommand { node, script, path }
    }

    /// How the plugin judges the slots of each group of `groups`, given by a dispatcher's folder and session name,
    /// against `listing`, what `claude agents --json` printed: for each group in turn, its slots in its roster's
    /// order, or why its roster cannot be read.
    pub fn judge(
        &self,
        listing: &str,
        groups: &[(PathBuf, String)],
    ) -> Result<Vec<Result<Vec<SlotJudgement>, String>>, String> {
        #[derive(Deserialize)]
        struct Judged {
            groups: Vec<Group>,
        }
        #[derive(Deserialize)]
        struct Group {
            slots: Option<Vec<SlotJudgement>>,
            error: Option<String>,
        }
        let request = json!({
            "listing": listing,
            "groups": groups.iter().map(|(folder, dispatcher)| json!({"folder": folder, "dispatcher": dispatcher})).collect::<Vec<_>>(),
        });
        let output = self
            .spawn("judge", &request)?
            .wait_with_output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(failure(
                &String::from_utf8_lossy(&output.stderr),
                output.status.code(),
            ));
        }
        let judged: Judged = serde_json::from_slice(&output.stdout)
            .map_err(|error| format!("the plugin's command printed no judgement: {error}"))?;
        if judged.groups.len() != groups.len() {
            return Err("the plugin's command judged other groups than it was given".to_string());
        }
        Ok(judged
            .groups
            .into_iter()
            .map(|group| match (group.slots, group.error) {
                (Some(slots), _) => Ok(slots),
                (None, error) => Err(error.unwrap_or_default()),
            })
            .collect())
    }

    /// Starts the command in `mode` with `request` on its standard input.
    fn spawn(&self, mode: &str, request: &serde_json::Value) -> Result<Child, String> {
        let mut command = Command::new(&self.node);
        command.arg(&self.script).arg(mode);
        for name in inherited_by_mistake() {
            command.env_remove(name);
        }
        let mut child = command
            .env("PATH", &self.path)
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Node could not run the plugin's command: {error}"))?;
        if let Some(mut input) = child.stdin.take() {
            input
                .write_all(request.to_string().as_bytes())
                .map_err(|error| format!("the plugin's command took no request: {error}"))?;
        }
        Ok(child)
    }
}

/// Why the command failed: what it wrote to standard error, or else its exit status.
fn failure(stderr: &str, code: Option<i32>) -> String {
    let said = stderr.trim();
    if said.is_empty() {
        format!("the plugin's command ended with status {code:?}")
    } else {
        said.to_string()
    }
}
