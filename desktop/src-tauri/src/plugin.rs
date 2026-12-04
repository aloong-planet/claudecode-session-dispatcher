//! The copy of the cc-session-pool plugin that the app ships, which every session it starts loads
//! (session-workspace::CON-003), with the option values the owner stored for the installed plugin
//! (session-workspace::CON-004).

use std::ffi::OsString;
use std::path::PathBuf;

use serde_json::{Value, json};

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
    /// The arguments that make a Claude Code session load this copy with the stored option values, read now.
    pub fn arguments(&self) -> Vec<OsString> {
        let mut arguments: Vec<OsString> = vec!["--plugin-dir".into(), self.dir.clone().into()];
        let stored = std::fs::read_to_string(&self.user_settings).ok();
        if let Some(settings) = inline_option_settings(stored.as_deref()) {
            arguments.push("--settings".into());
            arguments.push(settings.into());
        }
        arguments
    }
}

/// The value of `--settings` that gives a session loading the app's copy the option values stored for the installed
/// plugin in the owner's user settings `user_settings`, or none when that entry holds none, or the text is missing or
/// no JSON object (docs/specs/session-workspace.md, "Plugin options"). The plugin's server does the same for the worker
/// sessions it opens.
pub fn inline_option_settings(user_settings: Option<&str>) -> Option<String> {
    let data: Value = serde_json::from_str(user_settings?).ok()?;
    let options = data
        .get("pluginConfigs")?
        .get(INSTALLED)?
        .get("options")?
        .as_object()?;
    if options.is_empty() {
        return None;
    }
    Some(json!({ "pluginConfigs": { INLINE: { "options": options } } }).to_string())
}
