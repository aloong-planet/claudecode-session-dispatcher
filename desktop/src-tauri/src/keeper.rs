//! The keeper (ADR-0015; docs/specs/session-workspace-idle-stop.md, "The keeper"): `src/keeper-command.ts` beside the
//! app's copy of the plugin, run with Node in a tmux session of the app's server. That session has the user option
//! `@sw-keeper` holding the app's version, and none of the options by which the sidebar lists a session
//! (session-workspace-idle-stop::REQ-004/AC-02). The app keeps one running (session-workspace-idle-stop::REQ-004/AC-01).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::tmux::Tmux;

/// The tmux user option that marks the keeper's session, holding the version of the app that started it.
pub const OPTION: &str = "@sw-keeper";

/// The version of this app, which the keeper's session it starts holds.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// A keeper's tmux session, as the app's server lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    pub id: String,
    /// The version of the app that started it.
    pub version: String,
}

/// What the app does to have one keeper of its own version.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Launch {
    /// The keepers' sessions to end, in the order listed.
    pub end: Vec<String>,
    /// Whether to start a keeper once they have ended.
    pub start: bool,
}

/// What the app does with the keepers `running` so that one keeper of `version` runs: the first of that version is
/// kept, and every other one ended; with none of that version, one is started.
pub fn launch(running: &[Running], version: &str) -> Launch {
    let kept = running.iter().position(|keeper| keeper.version == version);
    Launch {
        end: running
            .iter()
            .enumerate()
            .filter(|(at, _)| Some(*at) != kept)
            .map(|(_, keeper)| keeper.id.clone())
            .collect(),
        start: kept.is_none(),
    }
}

/// The keepers' sessions in the app's server `tmux`; without a server there are none.
pub fn running(tmux: &Tmux) -> Result<Vec<Running>, String> {
    let rows = tmux.list_sessions(&["#{session_id}", &format!("#{{{OPTION}}}")])?;
    Ok(rows
        .into_iter()
        .filter_map(|row| match row.as_slice() {
            [id, version] if !version.is_empty() => Some(Running {
                id: id.clone(),
                version: version.clone(),
            }),
            _ => None,
        })
        .collect())
}

/// The keeper's command: the plugin's `keeper-command.ts` run with Node.
#[derive(Debug, Clone)]
pub struct KeeperCommand {
    node: PathBuf,
    script: PathBuf,
}

impl KeeperCommand {
    /// The command beside the app's copy of the plugin, `plugin_dir`, run with `node`.
    pub fn new(node: PathBuf, plugin_dir: &Path) -> KeeperCommand {
        let script = plugin_dir
            .parent()
            .unwrap_or(plugin_dir)
            .join("src")
            .join("keeper-command.ts");
        KeeperCommand { node, script }
    }

    /// Has one keeper of this app's `version` run in the app's server `tmux`: ends every keeper of another version and
    /// every keeper beyond one, and starts one when none of `version` runs. Starts the server when none runs.
    pub fn keep_one(&self, tmux: &Tmux, version: &str) -> Result<(), String> {
        let launch = launch(&running(tmux)?, version);
        for id in &launch.end {
            tmux.kill_session(id)?;
        }
        if launch.start {
            let command: Vec<OsString> = vec![
                self.node.clone().into(),
                self.script.clone().into(),
                "--tmux".into(),
                tmux.bin().into(),
                "--socket".into(),
                tmux.socket().into(),
            ];
            tmux.new_session(Path::new("/"), &[], &[(OPTION, version)], &command)?;
        }
        Ok(())
    }
}
