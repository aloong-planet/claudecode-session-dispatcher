//! The keeper (ADR-0015; docs/specs/session-workspace-idle-stop.md, "The keeper"): `src/keeper-command.ts` beside the
//! app's copy of the plugin, run with Node in a tmux session of the app's server. That session has the user option
//! `@sw-keeper` holding the keeper's identity, and none of the options by which the sidebar lists a session
//! (session-workspace-idle-stop::REQ-004/AC-02). The app keeps one running (session-workspace-idle-stop::REQ-004/AC-01).

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::tmux::Tmux;

/// The tmux user option that marks the keeper's session, holding the identity of the keeper it runs.
pub const OPTION: &str = "@sw-keeper";

/// The version of this app, the first part of the identity of the keeper it starts.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The identity of the keeper that the app's copy of the plugin, `plugin_dir`, runs, for an app of `version`:
/// `<version>+<fingerprint>` (session-workspace-idle-stop::REQ-004/AC-01). The fingerprint is the first 16 hexadecimal
/// digits of a SHA-256 over the keeper's files: every `.ts` file under the `src` folder beside the plugin, which holds
/// `keeper-command.ts`, and every file that `keeper-command.ts` imports by a relative path, and those files in turn.
/// Each file adds its path below the folder holding the plugin and `src`, with `/` between its folders, and its
/// content, each preceded by its length; the files are taken in the order of their paths. Fails when `src` or one of
/// these files cannot be read, or an import leads out of that folder.
pub fn identity(plugin_dir: &Path, version: &str) -> Result<String, String> {
    let root = beside(plugin_dir)
        .canonicalize()
        .map_err(|error| format!("{}: {error}", beside(plugin_dir).display()))?;
    let mut files = BTreeMap::new();
    collect(&root, &root.join("src"), &mut files)?;
    let mut queue = vec![root.join("src").join("keeper-command.ts")];
    let mut followed = std::collections::BTreeSet::new();
    while let Some(file) = queue.pop() {
        if !followed.insert(below(&root, &file)) {
            continue;
        }
        let text = String::from_utf8_lossy(&read(&root, &file, &mut files)?).into_owned();
        for imported in relative_imports(&text) {
            let Ok(path) = file.parent().unwrap_or(&root).join(imported).canonicalize() else {
                // A name in a comment, or an import Node would fail on as well.
                continue;
            };
            if !path.starts_with(&root) {
                return Err(format!(
                    "{} imports {imported}, outside {}",
                    file.display(),
                    root.display()
                ));
            }
            queue.push(path);
        }
    }
    let mut digest = Sha256::new();
    for (path, content) in &files {
        digest.update((path.len() as u64).to_le_bytes());
        digest.update(path.as_bytes());
        digest.update((content.len() as u64).to_le_bytes());
        digest.update(content);
    }
    let hex: String = digest
        .finalize()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(format!("{version}+{hex}"))
}

/// The content of `file`, read once into `files` under its path below `root`.
fn read(
    root: &Path,
    file: &Path,
    files: &mut BTreeMap<String, Vec<u8>>,
) -> Result<Vec<u8>, String> {
    let path = below(root, file);
    if let Some(content) = files.get(&path) {
        return Ok(content.clone());
    }
    let content = fs::read(file).map_err(|error| format!("{}: {error}", file.display()))?;
    files.insert(path, content.clone());
    Ok(content)
}

/// The path of `file` below `root`, with `/` between its folders.
fn below(root: &Path, file: &Path) -> String {
    let relative = file.strip_prefix(root).unwrap_or(file);
    relative
        .iter()
        .map(|part| part.to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// Reads every `.ts` file in `folder`, and in the folders below it, into `files`.
fn collect(
    root: &Path,
    folder: &Path,
    files: &mut BTreeMap<String, Vec<u8>>,
) -> Result<(), String> {
    let entries = fs::read_dir(folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("{}: {error}", folder.display()))?;
        let path = entry.path();
        let kind = fs::metadata(&path).map_err(|error| format!("{}: {error}", path.display()))?;
        if kind.is_dir() {
            collect(root, &path, files)?;
        } else if path.extension().is_some_and(|extension| extension == "ts") {
            read(root, &path, files)?;
        }
    }
    Ok(())
}

/// The relative paths a module's text imports from: a string, in any of JavaScript's quotes, after the word `from` or
/// `import`, or after `import(`, with any whitespace between.
fn relative_imports(text: &str) -> Vec<&str> {
    let mut found = Vec::new();
    for keyword in ["from", "import"] {
        for (at, _) in text.match_indices(keyword) {
            let before = text[..at].chars().next_back();
            if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$' || c == '.') {
                continue;
            }
            let after = &text[at + keyword.len()..];
            if after
                .chars()
                .next()
                .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$')
            {
                continue;
            }
            let mut rest = after.trim_start();
            if keyword == "import" && rest.starts_with('(') {
                rest = rest[1..].trim_start();
            }
            let Some(quote) = rest
                .chars()
                .next()
                .filter(|c| matches!(c, '"' | '\'' | '`'))
            else {
                continue;
            };
            let Some(end) = rest[1..].find(quote) else {
                continue;
            };
            let name = &rest[1..1 + end];
            if name.starts_with("./") || name.starts_with("../") {
                found.push(name);
            }
        }
    }
    found
}

/// The folder that holds the app's copy of the plugin, `plugin_dir`, and its `src` folder.
fn beside(plugin_dir: &Path) -> &Path {
    plugin_dir.parent().unwrap_or(plugin_dir)
}

/// A keeper's tmux session, as the app's server lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    pub id: String,
    /// The identity of the keeper it runs.
    pub identity: String,
}

/// What the app does to have one keeper of its own identity.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Launch {
    /// The keepers' sessions to end, in the order listed.
    pub end: Vec<String>,
    /// Whether to start a keeper once they have ended.
    pub start: bool,
}

/// What the app does with the keepers `running` so that one keeper of `identity` runs: the first of that identity is
/// kept, and every other one ended; with none of that identity, one is started. Without an identity, which the app
/// could not compute, it leaves the keepers as they are and starts none.
pub fn launch(running: &[Running], identity: Option<&str>) -> Launch {
    let Some(identity) = identity else {
        return Launch::default();
    };
    let kept = running
        .iter()
        .position(|keeper| keeper.identity == identity);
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
            [id, identity] if !identity.is_empty() => Some(Running {
                id: id.clone(),
                identity: identity.clone(),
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
        let script = beside(plugin_dir).join("src").join("keeper-command.ts");
        KeeperCommand { node, script }
    }

    /// Has one keeper of `identity` run in the app's server `tmux`: ends every keeper of another identity and every
    /// keeper beyond one, and starts one when none of `identity` runs, starting the server when none runs. Without an
    /// identity it changes nothing.
    pub fn keep_one(&self, tmux: &Tmux, identity: Option<&str>) -> Result<(), String> {
        let launch = launch(&running(tmux)?, identity);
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
            if let Some(identity) = identity {
                tmux.new_session(Path::new("/"), &[], &[(OPTION, identity)], &command)?;
            }
        }
        Ok(())
    }
}
