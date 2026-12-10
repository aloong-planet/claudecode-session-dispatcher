//! Finding the executables the workspace runs: tmux, claude, git and the owner's login shell, and Node, which the
//! sessions need for the plugin.
//!
//! An app launched from Finder inherits launchd's PATH, which lacks Homebrew's directories and whatever the owner's
//! shell profile adds. The PATH the owner's login shell sets up is therefore searched first, then the app's own PATH.
//! The same run gives the environment the model list needs (worker-settings::US-004/AC-10).

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

const START: &str = "__SESSION_WORKSPACE_ENV_START__";
const END: &str = "__SESSION_WORKSPACE_ENV_END__";

/// The environment of an interactive login run of the owner's shell; empty when the shell failed or did not finish.
pub type LoginEnvironment = BTreeMap<String, String>;

/// The directories searched for executables, in order.
#[derive(Debug, Clone)]
pub struct SearchPath(OsString);

impl SearchPath {
    /// The PATH an interactive login run of `login_shell` sets up, followed by `process_path`. A shell that fails or does
    /// not finish within `timeout` contributes nothing.
    pub fn discover(login_shell: &Path, process_path: &OsStr, timeout: Duration) -> SearchPath {
        SearchPath::discover_with_environment(login_shell, process_path, timeout).0
    }

    /// As `discover`, and the environment that run of `login_shell` printed.
    pub fn discover_with_environment(
        login_shell: &Path,
        process_path: &OsStr,
        timeout: Duration,
    ) -> (SearchPath, LoginEnvironment) {
        let environment = login_shell_environment(login_shell, timeout).unwrap_or_default();
        let mut joined = OsString::new();
        if let Some(login_path) = environment.get("PATH") {
            joined.push(login_path);
            joined.push(":");
        }
        joined.push(process_path);
        (SearchPath(joined), environment)
    }

    /// The first executable file named `name` in the searched directories.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        self.find_where(name, |_| true)
    }

    /// The first executable file named `name` in the searched directories that `usable` accepts.
    fn find_where(&self, name: &str, usable: impl Fn(&Path) -> bool) -> Option<PathBuf> {
        std::env::split_paths(&self.0)
            .map(|dir| dir.join(name))
            .find(|candidate| is_executable(candidate) && usable(candidate))
    }

    /// The directories as a PATH value.
    pub fn as_os_str(&self) -> &OsStr {
        &self.0
    }
}

/// A tool the workspace needs on the owner's Mac (session-workspace-creation::US-001/AC-02), in the order the creation card
/// lists them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Tmux,
    Claude,
    Node,
    Git,
}

impl Tool {
    pub const ALL: [Tool; 4] = [Tool::Tmux, Tool::Claude, Tool::Node, Tool::Git];

    /// The program it is run as.
    pub fn program(self) -> &'static str {
        match self {
            Tool::Tmux => "tmux",
            Tool::Claude => "claude",
            Tool::Node => "node",
            Tool::Git => "git",
        }
    }
}

/// macOS's `/usr/bin/git`: the same file as `/usr/bin/make` and `/usr/bin/clang`, a stand-in for the Command Line
/// Tools that runs no Git while those tools are not installed (docs/specs/session-workspace-creation.md, "Git on macOS").
/// Running it then may open the system's dialog to install them, so it is not run to find out.
pub const GIT_STAND_IN: &str = "/usr/bin/git";

/// Where each tool was found; none for a missing one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub tmux: Option<PathBuf>,
    pub claude: Option<PathBuf>,
    pub node: Option<PathBuf>,
    pub git: Option<PathBuf>,
}

impl Found {
    /// Looks for each tool on `path`. Git's `stand_in`, reached by whatever path, counts only while `developer_dir`,
    /// the developer folder `xcode-select` has selected, holds Git; otherwise a Git later on the path is taken, if there
    /// is one.
    pub fn search(path: &SearchPath, stand_in: &Path, developer_dir: Option<&Path>) -> Found {
        let tools_hold_git = developer_dir
            .is_some_and(|dir| is_executable(&dir.join("usr").join("bin").join("git")));
        let stand_in = fs::canonicalize(stand_in).unwrap_or_else(|_| stand_in.to_path_buf());
        let usable_git = |git: &Path| {
            tools_hold_git || !matches!(fs::canonicalize(git), Ok(real) if real == stand_in)
        };
        Found {
            tmux: path.find(Tool::Tmux.program()),
            claude: path.find(Tool::Claude.program()),
            node: path.find(Tool::Node.program()),
            git: path.find_where(Tool::Git.program(), usable_git),
        }
    }

    /// The tools not found, in the order the creation card lists them.
    pub fn missing(&self) -> Vec<Tool> {
        [
            (Tool::Tmux, &self.tmux),
            (Tool::Claude, &self.claude),
            (Tool::Node, &self.node),
            (Tool::Git, &self.git),
        ]
        .into_iter()
        .filter(|(_, found)| found.is_none())
        .map(|(tool, _)| tool)
        .collect()
    }
}

/// The developer folder `xcode-select -p` prints, Xcode's or the Command Line Tools'; none when it fails or prints
/// nothing. `xcode-select` is a program of its own, not a stand-in for the developer tools.
pub fn developer_dir() -> Option<PathBuf> {
    let output = Command::new("/usr/bin/xcode-select")
        .arg("-p")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let printed = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (output.status.success() && !printed.is_empty()).then(|| PathBuf::from(printed))
}

fn is_executable(path: &Path) -> bool {
    path.metadata()
        .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

fn login_shell_environment(shell: &Path, timeout: Duration) -> Option<LoginEnvironment> {
    // Profiles may print greetings, so the environment is read between markers; `env -0` ends each variable with a NUL,
    // as a value may hold a line break.
    let script = format!("printf '%s' '{START}'; /usr/bin/env -0; printf '%s' '{END}'");
    let deadline = Instant::now() + timeout;
    let mut child = Command::new(shell)
        .args(["-l", "-i", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        // Its own process group, so a shell that hangs can be stopped together with whatever it started.
        .process_group(0)
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let _ = stdout.read_to_end(&mut output);
        let _ = sender.send(output);
    });
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let output = receiver.recv_timeout(remaining()).ok();
    // EOF can precede logout. The same deadline covers both the pipe and the shell's exit.
    let status = loop {
        if output.is_none() || remaining().is_zero() {
            // SAFETY: kill(2) with the negated id of the process group the shell leads; no memory is shared.
            unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
            let _ = child.wait();
            return None;
        }
        if let Some(status) = child.try_wait().ok()? {
            break status;
        }
        thread::sleep(remaining().min(Duration::from_millis(5)));
    };
    if !status.success() {
        return None;
    }
    let output = output?;
    let output = String::from_utf8_lossy(&output);
    let start = output.find(START)? + START.len();
    let end = start + output[start..].find(END)?;
    Some(
        output[start..end]
            .split('\0')
            .filter_map(|entry| entry.split_once('='))
            .filter(|(name, _)| !name.is_empty())
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect(),
    )
}
