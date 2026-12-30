//! The plugin's command with which the app judges and restores the slots of a dispatcher's pool as the pool's own
//! `restore` does (ADR-0009; docs/specs/session-workspace.md, "Judging and restoring workers"): `src/group-command.ts`
//! beside the app's copy of the plugin, run with Node.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::json;

use crate::offline::Reason;
use crate::restore::Failure;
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
    /// Why `restore` refused a slot it would resume whose conversation's transcript cannot be found; no judgement.
    #[serde(rename = "no transcript")]
    NoTranscript,
    /// One a later plugin gives that this app does not know.
    #[serde(other)]
    Other,
}

impl Verdict {
    /// Why the pool's `restore` does not bring back a slot judged so, whose session name is `session_name`, as the app
    /// words it (session-workspace::US-003/AC-09); none for a slot it would restore and for a verdict this app does
    /// not know.
    pub fn refusal(self, session_name: &str) -> Option<Reason> {
        match self {
            Verdict::NotGone | Verdict::NameTaken => Some(Reason::NameTaken {
                session_name: session_name.to_string(),
            }),
            Verdict::NoEntry | Verdict::NoWork | Verdict::EndedByRecycle => Some(Reason::EmptySlot),
            Verdict::ConversationHeld => Some(Reason::ConversationHeld),
            Verdict::NoLookRecord | Verdict::NoTranscript => Some(Reason::NoTranscript),
            Verdict::Restore | Verdict::Other => None,
        }
    }
}

/// A slot of a dispatcher's roster, as the plugin judges it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotJudgement {
    pub name: String,
    /// The session name the slot's session answers to.
    pub session_name: String,
    pub verdict: Verdict,
    /// The conversation it is of: that of the task the slot holds, or the one the pool's look record names for the slot.
    pub session_id: Option<String>,
    /// For a slot `restore` would resume: whether the transcript of its conversation can be found.
    pub transcript: Option<bool>,
}

/// What the plugin did with a slot it was asked to restore.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SlotRestore {
    pub name: String,
    /// `restored`, `not restored`, or `named` for one it only names.
    pub outcome: String,
    /// What the pool's `restore` says of the slot.
    pub text: String,
    /// Why it was refused, where the pool judged so: a verdict of `restore`, or `no transcript`.
    pub refusal: Option<Verdict>,
}

impl SlotRestore {
    /// The outcome for a restore of the slot of the group whose dispatcher's session name is `session_name`: a refusal
    /// whose reason the app words (session-workspace::US-003/AC-09), and otherwise the pool's own text.
    pub fn outcome(&self, session_name: &str) -> Result<(), Failure> {
        if self.outcome == "restored" {
            return Ok(());
        }
        let session_name = format!("{session_name}.{}", self.name);
        match self
            .refusal
            .and_then(|verdict| verdict.refusal(&session_name))
        {
            Some(reason) => Err(Failure::Refused { reason }),
            None => Err(Failure::Error {
                text: self.text.clone(),
            }),
        }
    }
}

/// The plugin's command while it restores slots, so that it can be stopped when the app ends.
pub type Restoring = Arc<Mutex<Option<Child>>>;

/// Ends the plugin's command held in `restoring`, if one is, so that it brings back no more slots; `restore` then errs.
pub fn stop(restoring: &Restoring) {
    if let Ok(mut held) = restoring.lock()
        && let Some(mut command) = held.take()
    {
        let _ = command.kill();
        let _ = command.wait();
    }
}

/// The plugin's command, run with `node`, the PATH the app's sessions get.
#[derive(Debug, Clone)]
pub struct GroupCommand {
    node: PathBuf,
    script: PathBuf,
    path: OsString,
    /// The app's board socket, which the plugin gives the workers it restores (docs/specs/task-board.md, "Board messages").
    board_socket: Option<PathBuf>,
}

impl GroupCommand {
    /// The command beside the app's copy of the plugin, `plugin_dir`, run with `node` and the PATH `path`.
    pub fn new(node: PathBuf, plugin_dir: &Path, path: OsString) -> GroupCommand {
        let script = plugin_dir
            .parent()
            .unwrap_or(plugin_dir)
            .join("src")
            .join("group-command.ts");
        GroupCommand {
            node,
            script,
            path,
            board_socket: None,
        }
    }

    /// The command, giving the workers it restores the board socket at `path`.
    pub fn with_board_socket(self, path: PathBuf) -> GroupCommand {
        GroupCommand {
            board_socket: Some(path),
            ..self
        }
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

    /// Has the plugin restore the slots `slots` of the group of the dispatcher that runs in `folder` under
    /// `session_name`, in the app's tmux server, run by `tmux` on `socket`, handing `each` what it did with each slot as
    /// soon as it says. The command is held in `restoring` while it runs; errs when it acted on none or was stopped.
    pub fn restore(
        &self,
        (folder, session_name): (&Path, &str),
        (tmux, socket): (&Path, &str),
        slots: &[String],
        restoring: &Restoring,
        mut each: impl FnMut(SlotRestore),
    ) -> Result<(), String> {
        let request = json!({"folder": folder, "dispatcher": session_name, "tmux": tmux, "socket": socket, "names": slots});
        let mut child = self.spawn("restore", &request)?;
        let output = child.stdout.take();
        let mut errors = child.stderr.take();
        *restoring.lock().map_err(|error| error.to_string())? = Some(child);
        if let Some(output) = output {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if let Ok(slot) = serde_json::from_str::<SlotRestore>(&line) {
                    each(slot);
                }
            }
        }
        let held = restoring.lock().map_err(|error| error.to_string())?.take();
        let Some(mut child) = held else {
            return Err("The restore was stopped".to_string());
        };
        let mut said = String::new();
        if let Some(errors) = errors.as_mut() {
            let _ = errors.read_to_string(&mut said);
        }
        let status = child.wait().map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(failure(&said, status.code()))
        }
    }

    /// Starts the command in `mode` with `request` on its standard input.
    fn spawn(&self, mode: &str, request: &serde_json::Value) -> Result<Child, String> {
        let mut command = Command::new(&self.node);
        command.arg(&self.script).arg(mode);
        for name in inherited_by_mistake() {
            command.env_remove(name);
        }
        if let Some(board_socket) = &self.board_socket {
            command.env(crate::board_socket::VARIABLE, board_socket);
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
