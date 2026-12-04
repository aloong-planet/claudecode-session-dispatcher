//! What Claude Code reports about its running sessions.

use std::path::Path;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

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
    /// Names the current conversation's transcript.
    pub session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    kind: Option<String>,
    pid: Option<u32>,
    session_id: Option<String>,
    status: Option<String>,
    name: Option<String>,
    cwd: Option<String>,
}

/// The sessions `claude agents --json` lists.
pub struct Agents(Vec<Entry>);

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
            .map(Agents)
            .map_err(|error| format!("claude agents --json: {error}"))
    }

    /// The live session, of whatever kind and folder, that answers to `name`: its process id and its folder.
    pub fn live_named(&self, name: &str) -> Option<(u32, String)> {
        self.0
            .iter()
            .find_map(|entry| match (entry.pid, entry.name.as_deref()) {
                (Some(pid), Some(named)) if named == name => {
                    Some((pid, entry.cwd.clone().unwrap_or_default()))
                }
                _ => None,
            })
    }

    /// The process of the one live interactive session that answers to `name` in `folder`, compared with symbolic
    /// links resolved; none when no session or more than one does.
    pub fn live_pid_in(&self, name: &str, folder: &Path) -> Option<u32> {
        let resolved =
            |path: &Path| std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let folder = resolved(folder);
        let mut matching = self.0.iter().filter_map(|entry| {
            match (
                entry.kind.as_deref(),
                entry.pid,
                entry.name.as_deref(),
                entry.cwd.as_deref(),
            ) {
                (Some("interactive"), Some(pid), Some(named), Some(cwd))
                    if named == name && resolved(Path::new(cwd)) == folder =>
                {
                    Some(pid)
                }
                _ => None,
            }
        });
        let first = matching.next()?;
        matching.next().is_none().then_some(first)
    }

    /// The interactive session whose process is `pid`, unless its state is one this app does not know.
    pub fn by_pid(&self, pid: u32) -> Option<ListedSession> {
        let entry = self.0.iter().find(|entry| entry.pid == Some(pid))?;
        let state = match entry.status.as_deref()? {
            "idle" => SessionState::Idle,
            "busy" => SessionState::Busy,
            "waiting" => SessionState::Waiting,
            _ => return None,
        };
        Some(ListedSession {
            state,
            session_id: entry.session_id.clone()?,
        })
    }
}
