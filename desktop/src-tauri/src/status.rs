//! What Claude Code reports about its running sessions.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionState {
    Idle,
    Busy,
    Waiting,
}

/// A session Claude Code lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedSession {
    pub state: SessionState,
    /// What it waits for, in Claude Code's words, where Claude Code says so (docs/specs/session-workspace.md,
    /// "Session state").
    pub waiting_for: Option<String>,
    /// Names the current conversation's transcript.
    pub session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    pid: Option<u32>,
    /// A background session has one, which stays while it goes from one conversation to the next. Like `waiting_for` of any
    /// form: one that is no text says nothing, and leaves the listing readable.
    id: Option<Value>,
    session_id: Option<String>,
    status: Option<String>,
    waiting_for: Option<Value>,
    name: Option<String>,
    cwd: Option<String>,
}

/// What Claude Code notes of each session's process while that runs, in a file `<pid>.json`. It does not document these
/// files.
pub struct Registry {
    /// The folder that holds them, `~/.claude/sessions`.
    root: PathBuf,
}

impl Registry {
    pub fn new(root: PathBuf) -> Registry {
        Registry { root }
    }

    /// The background session to which Claude Code moved the session of the process `pid`, which goes on to show it: the ID
    /// under which Claude Code lists that one. None while the session runs in the process itself
    /// (docs/specs/session-workspace.md, "A session moved to the background").
    pub fn moved_to(&self, pid: u32) -> Option<String> {
        let text = std::fs::read_to_string(self.root.join(format!("{pid}.json"))).ok()?;
        let process: Value = serde_json::from_str(&text).ok()?;
        let id = process.get("parkedJobId")?.as_str()?;
        (!id.is_empty()).then(|| id.to_string())
    }
}

/// The sessions `claude agents --json` lists; by default none, as while Claude Code is not found.
#[derive(Default)]
pub struct Agents {
    entries: Vec<Entry>,
    /// What `claude agents --json` printed, which the plugin's command reads as the pool reads it.
    text: String,
}

impl Agents {
    pub fn read(claude: &Path) -> Result<Agents, String> {
        let output = Command::new(claude)
            .args(["agents", "--json"])
            .stdin(Stdio::null())
            .output()
            .map_err(|error| format!("claude could not run: {error}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        Agents::parse(&String::from_utf8_lossy(&output.stdout))
    }

    pub fn parse(json: &str) -> Result<Agents, String> {
        serde_json::from_str(json)
            .map(|entries| Agents {
                entries,
                text: json.to_string(),
            })
            .map_err(|error| format!("claude agents --json: {error}"))
    }

    /// What `claude agents --json` printed; `[]` while Claude Code is not found.
    pub fn text(&self) -> &str {
        if self.text.is_empty() {
            "[]"
        } else {
            &self.text
        }
    }

    /// Whether a live session, of whatever kind, holds conversation `session_id`.
    pub fn holds(&self, session_id: &str) -> bool {
        self.entries
            .iter()
            .any(|entry| entry.pid.is_some() && entry.session_id.as_deref() == Some(session_id))
    }

    /// The live session, of whatever kind and folder, that answers to `name`: its process id and its folder.
    pub fn live_named(&self, name: &str) -> Option<(u32, String)> {
        self.entries
            .iter()
            .find_map(|entry| match (entry.pid, entry.name.as_deref()) {
                (Some(pid), Some(named)) if named == name => {
                    Some((pid, entry.cwd.clone().unwrap_or_default()))
                }
                _ => None,
            })
    }

    /// The conversation of the session whose process is `pid`, whatever its state.
    pub fn conversation(&self, pid: u32) -> Option<&str> {
        let entry = self.entries.iter().find(|entry| entry.pid == Some(pid))?;
        entry.session_id.as_deref()
    }

    /// The conversation of the live background session that Claude Code lists under the ID `id`. One whose process has ended
    /// can still be listed, in the conversation it began with, and has none here.
    pub fn in_background(&self, id: &str) -> Option<&str> {
        let entry = self.entries.iter().find(|entry| {
            entry.pid.is_some() && entry.id.as_ref().and_then(Value::as_str) == Some(id)
        })?;
        entry.session_id.as_deref()
    }

    /// The interactive session whose process is `pid`, unless its state is one this app does not know.
    pub fn by_pid(&self, pid: u32) -> Option<ListedSession> {
        let entry = self.entries.iter().find(|entry| entry.pid == Some(pid))?;
        let state = match entry.status.as_deref()? {
            "idle" => SessionState::Idle,
            "busy" => SessionState::Busy,
            "waiting" => SessionState::Waiting,
            _ => return None,
        };
        let waiting_for = entry.waiting_for.as_ref().and_then(Value::as_str);
        Some(ListedSession {
            state,
            waiting_for: waiting_for.map(str::to_string),
            session_id: entry.session_id.clone()?,
        })
    }
}
