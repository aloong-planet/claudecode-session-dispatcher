//! The copy of the cc-session-pool plugin that the app ships, which every dispatcher it starts loads
//! (session-workspace::CON-003), with the option values the owner stored for the installed plugin
//! (session-workspace::CON-004), and the settings every session it starts is given.

use std::ffi::OsString;
use std::path::PathBuf;

use serde_json::{Map, Value, json};

/// The entry under which Claude Code keeps the option values of the installed plugin.
const INSTALLED: &str = "cc-session-pool@cc-session-pool";
/// The entry from which Claude Code gives a plugin loaded with `--plugin-dir` its option values.
const INLINE: &str = "cc-session-pool@inline";

/// Where the app's copy of the plugin is, and the owner's user settings that hold the option values.
#[derive(Debug, Clone)]
pub struct PluginCopy {
    pub dir: PathBuf,
    /// `~/.claude/settings.json`.
    pub user_settings: PathBuf,
}

impl PluginCopy {
    /// The arguments that make a dispatcher load this copy, with the settings of [`session_settings`]: the stored option
    /// values are read now.
    pub fn arguments(&self) -> Vec<OsString> {
        let stored = std::fs::read_to_string(&self.user_settings).ok();
        vec![
            "--plugin-dir".into(),
            self.dir.clone().into(),
            "--settings".into(),
            session_settings(stored.as_deref()).into(),
        ]
    }
}

/// The value of `--settings` for a session the app starts. It turns off Claude Code's agent view
/// (session-workspace-creation::US-001/AC-13), and gives the app's copy of the plugin the option values stored for the
/// installed plugin in the owner's user settings `user_settings`, unless that entry holds none, or the text is missing
/// or no JSON object (docs/specs/session-workspace.md, "Plugin options"). The plugin's server does the same for the
/// worker sessions it opens.
pub fn session_settings(user_settings: Option<&str>) -> String {
    let mut settings = json!({ "disableAgentView": true });
    if let Some(options) = user_settings.and_then(stored_options) {
        settings["pluginConfigs"] = json!({ INLINE: { "options": options } });
    }
    settings.to_string()
}

fn stored_options(user_settings: &str) -> Option<Map<String, Value>> {
    let data: Value = serde_json::from_str(user_settings).ok()?;
    let options = data
        .get("pluginConfigs")?
        .get(INSTALLED)?
        .get("options")?
        .as_object()?;
    (!options.is_empty()).then(|| options.clone())
}
