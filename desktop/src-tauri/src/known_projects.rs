//! The projects that Claude Code's and Codex's own configuration list, for the creation card to offer beside the folder
//! picker (session-workspace-creation::US-001/AC-09 to AC-12, docs/specs/session-workspace-creation.md "Known projects").
//!
//! Only the paths and the last input times are taken from those files: Claude Code's holds the owner's account and
//! credentials besides its projects, and nothing of any of them is kept or logged.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};

use crate::project::folder_name;

/// Folders in which nothing the owner keeps lives: a project there is not offered (session-workspace-creation::US-001/AC-10).
const TEMPORARY: [&str; 3] = ["/private/tmp", "/tmp", "/var/folders"];

/// The tool whose configuration lists a project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Claude,
    Codex,
}

/// A folder that the configuration of Claude Code or of Codex lists as a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownProject {
    /// The folder's name.
    pub name: String,
    /// The folder's absolute path as the first configuration that lists it writes it.
    pub path: String,
    /// The path with the home folder written `~`.
    pub display: String,
    /// The tools whose configuration lists it.
    pub sources: Vec<Source>,
}

/// Where the files are read and which folders are left out; each is a parameter so that a test can make its own.
#[derive(Debug, Clone)]
pub struct Locations {
    pub home: PathBuf,
    pub claude_config: PathBuf,
    pub claude_history: PathBuf,
    pub codex_config: PathBuf,
    pub temporary: Vec<PathBuf>,
}

impl Locations {
    /// The files where the two tools keep them under `home`, and the folders that are temporary on macOS.
    pub fn in_home(home: &Path) -> Locations {
        Locations {
            home: home.to_path_buf(),
            claude_config: home.join(".claude.json"),
            claude_history: home.join(".claude").join("history.jsonl"),
            codex_config: home.join(".codex").join("config.toml"),
            temporary: TEMPORARY.iter().map(PathBuf::from).collect(),
        }
    }
}

/// The known projects in the order of session-workspace-creation::US-001/AC-11. A file that is missing, cannot be read or is not
/// in the form expected adds nothing (session-workspace-creation::US-001/AC-10); the rest is listed all the same.
pub fn list(locations: &Locations) -> Vec<KnownProject> {
    let temporary = temporary_folders(&locations.temporary);
    let listed = [
        (Source::Claude, claude_projects(&locations.claude_config)),
        (Source::Codex, codex_projects(&locations.codex_config)),
    ];
    // By the folder with its links resolved, which is what makes two paths one project.
    let mut rows: BTreeMap<PathBuf, KnownProject> = BTreeMap::new();
    for (source, paths) in listed {
        for path in paths {
            let Some(folder) = folder_on_disk(&path, &temporary) else {
                continue;
            };
            let row = rows.entry(folder).or_insert_with(|| KnownProject {
                name: folder_name(Path::new(&path)),
                display: display(&path, &locations.home),
                path,
                sources: Vec::new(),
            });
            if !row.sources.contains(&source) {
                row.sources.push(source);
            }
        }
    }
    let inputs = last_inputs(&locations.claude_history, &rows);
    let mut rows: Vec<(Option<u64>, PathBuf, KnownProject)> = rows
        .into_iter()
        .map(|(folder, row)| (inputs.get(&folder).copied(), folder, row))
        .collect();
    rows.sort_by(|(left_time, _, left), (right_time, _, right)| {
        let by_time = match (left_time, right_time) {
            (Some(left), Some(right)) => right.cmp(left),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => Ordering::Equal,
        };
        by_time
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then_with(|| left.path.cmp(&right.path))
    });
    rows.into_iter().map(|(_, _, row)| row).collect()
}

/// The keys of `projects` in `~/.claude.json`, in path order so that the one that is kept for a folder listed twice does
/// not depend on the order the file happens to hold them in.
fn claude_projects(file: &Path) -> Vec<String> {
    let Ok(bytes) = fs::read(file) else {
        return Vec::new();
    };
    let config: Config = serde_json::from_slice(&bytes).unwrap_or_default();
    config.paths()
}

/// The paths of the tables `[projects."<path>"]` of `~/.codex/config.toml`.
fn codex_projects(file: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let config: Config = toml::from_str(&text).unwrap_or_default();
    config.paths()
}

/// What both configuration files have in common, the others of their contents ignored without being kept.
#[derive(Default, Deserialize)]
struct Config {
    projects: Option<HashMap<String, IgnoredAny>>,
}

impl Config {
    fn paths(self) -> Vec<String> {
        let mut paths: Vec<String> = self.projects.unwrap_or_default().into_keys().collect();
        paths.sort();
        paths
    }
}

/// The temporary folders as listed and with their links resolved, which is how `/tmp` and `/var` are spelled on macOS.
fn temporary_folders(listed: &[PathBuf]) -> Vec<PathBuf> {
    let mut folders = listed.to_vec();
    folders.extend(
        listed
            .iter()
            .filter_map(|folder| fs::canonicalize(folder).ok()),
    );
    folders
}

/// The folder `path` names with its links resolved, when it is an absolute path to a folder on disk that is not under a
/// temporary folder, whether it is taken as written or with its links resolved.
fn folder_on_disk(path: &str, temporary: &[PathBuf]) -> Option<PathBuf> {
    let written = Path::new(path);
    if !written.is_absolute() {
        return None;
    }
    let folder = fs::canonicalize(written).ok()?;
    let under = |path: &Path| temporary.iter().any(|root| path.starts_with(root));
    (folder.is_dir() && !under(written) && !under(&folder)).then_some(folder)
}

/// `path` with the home folder written `~`.
fn display(path: &str, home: &Path) -> String {
    match Path::new(path).strip_prefix(home) {
        Ok(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => path.to_string(),
    }
}

/// One line of Claude Code's `history.jsonl`: the folder a prompt was typed in and when, in milliseconds since the epoch.
/// The prompt itself is not read.
#[derive(Deserialize)]
struct Input {
    project: String,
    timestamp: u64,
}

/// For each of `rows`' folders, the greatest time of the history's lines whose folder is the same one, with links
/// resolved on both sides (session-workspace-creation::US-001/AC-11). A line that is not understood is skipped, and a history that
/// cannot be read gives no times.
fn last_inputs(history: &Path, rows: &BTreeMap<PathBuf, KnownProject>) -> HashMap<PathBuf, u64> {
    let Ok(bytes) = fs::read(history) else {
        return HashMap::new();
    };
    // One history names few folders for its many lines.
    let mut resolved: HashMap<String, Option<PathBuf>> = HashMap::new();
    let mut times: HashMap<PathBuf, u64> = HashMap::new();
    for line in bytes.split(|byte| *byte == b'\n') {
        let Ok(input) = serde_json::from_slice::<Input>(line) else {
            continue;
        };
        let folder = resolved.entry(input.project).or_insert_with_key(|project| {
            Some(Path::new(project))
                .filter(|path| path.is_absolute())
                .and_then(|path| fs::canonicalize(path).ok())
        });
        if let Some(folder) = folder.as_ref().filter(|folder| rows.contains_key(*folder)) {
            let time = times.entry(folder.clone()).or_insert(input.timestamp);
            *time = (*time).max(input.timestamp);
        }
    }
    times
}
