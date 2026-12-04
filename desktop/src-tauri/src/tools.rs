//! Finding the executables the workspace runs: tmux, claude, git and the owner's login shell.
//!
//! An app launched from Finder inherits launchd's PATH, which lacks Homebrew's directories and whatever the owner's
//! shell profile adds. The PATH the owner's login shell sets up is therefore searched first, then the app's own PATH.

use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

const START: &str = "__SESSION_WORKSPACE_PATH_START__";
const END: &str = "__SESSION_WORKSPACE_PATH_END__";

/// The directories searched for executables, in order.
#[derive(Debug, Clone)]
pub struct SearchPath(OsString);

impl SearchPath {
    /// The PATH an interactive login run of `login_shell` sets up, followed by `process_path`. A shell that fails or does
    /// not finish within `timeout` contributes nothing.
    pub fn discover(login_shell: &Path, process_path: &OsStr, timeout: Duration) -> SearchPath {
        let mut joined = OsString::new();
        if let Some(login_path) = login_shell_path(login_shell, timeout) {
            joined.push(login_path);
            joined.push(":");
        }
        joined.push(process_path);
        SearchPath(joined)
    }

    /// The first executable file named `name` in the searched directories.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        std::env::split_paths(&self.0)
            .map(|dir| dir.join(name))
            .find(|candidate| is_executable(candidate))
    }

    /// The directories as a PATH value.
    pub fn as_os_str(&self) -> &OsStr {
        &self.0
    }
}

fn is_executable(path: &Path) -> bool {
    path.metadata()
        .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

fn login_shell_path(shell: &Path, timeout: Duration) -> Option<String> {
    // Profiles may print greetings, so the value is read between markers.
    let script = format!("printf '%s%s%s\\n' '{START}' \"$PATH\" '{END}'");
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
    let output = match receiver.recv_timeout(timeout) {
        Ok(output) => output,
        Err(_) => {
            // SAFETY: kill(2) with the negated id of the process group the shell leads; no memory is shared.
            unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
            let _ = child.wait();
            return None;
        }
    };
    let _ = child.wait();
    let output = String::from_utf8_lossy(&output);
    let start = output.find(START)? + START.len();
    let end = start + output[start..].find(END)?;
    Some(output[start..end].to_string())
}
