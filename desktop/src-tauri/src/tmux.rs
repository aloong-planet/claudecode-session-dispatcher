//! The app's own tmux server, on a socket of its own so that it never touches the owner's tmux sessions.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use portable_pty::CommandBuilder;

/// Separates the fields of one listed session; tmux passes it through unchanged when run with `-u`.
const FIELD_SEPARATOR: char = '\u{1f}';

/// Server and global options set whenever a session is created, so that they hold even on a server started by an
/// earlier version of the app. The owner's own tmux configuration is never read.
const SERVER_OPTIONS: &[&[&str]] = &[
    // The app shows its own header and handles the keyboard; tmux keeps no status line and no prefix key.
    &["set-option", "-g", "status", "off"],
    &["set-option", "-g", "prefix", "None"],
    &["set-option", "-g", "prefix2", "None"],
    &["set-option", "-g", "mouse", "on"],
    &["set-option", "-g", "history-limit", "50000"],
    &["set-option", "-s", "escape-time", "0"],
    &["set-option", "-s", "extended-keys", "on"],
    // Claude Code tracks focus through these, and without them tells the owner to set them in a configuration the
    // server does not read.
    &["set-option", "-s", "focus-events", "on"],
];

/// `value` as one argument that tmux takes literally: an argument ending in `;` would otherwise end the command.
fn literal(value: &OsStr) -> OsString {
    let value = value.as_bytes();
    match value.split_last() {
        Some((b';', rest)) => OsString::from_vec([rest, b"\\;"].concat()),
        _ => OsString::from_vec(value.to_vec()),
    }
}

/// Environment variables of the app that the server must not inherit: a tmux client inside the server would take them
/// for an outer tmux, and Claude Code would take its own variables for a parent session.
pub(crate) fn inherited_by_mistake() -> impl Iterator<Item = OsString> {
    std::env::vars_os().map(|(name, _)| name).filter(|name| {
        let name = name.as_bytes();
        name.starts_with(b"TMUX")
            || name.starts_with(b"CLAUDECODE")
            || name.starts_with(b"CLAUDE_CODE_")
    })
}

/// The number in a tmux session's id (`$<n>`), which tmux gives in the order the sessions were created.
pub(crate) fn session_number(id: &str) -> u64 {
    id.trim_start_matches('$').parse().unwrap_or(u64::MAX)
}

/// Whether tmux failed because no server runs on the socket; such a server has no sessions and no clients.
fn no_server(error: &str) -> bool {
    error.contains("no server running") || error.contains("error connecting to")
}

#[derive(Debug, Clone)]
pub struct Tmux {
    bin: PathBuf,
    socket: String,
    /// The PATH the server and its sessions run with.
    path: OsString,
}

impl Tmux {
    pub fn new(bin: PathBuf, socket: String, path: OsString) -> Tmux {
        Tmux { bin, socket, path }
    }

    /// The tmux program.
    pub fn bin(&self) -> &Path {
        &self.bin
    }

    /// The name of the server's socket.
    pub fn socket(&self) -> &str {
        &self.socket
    }

    /// Creates a detached session running `command` in `folder`, with `environment` added to its environment and
    /// `options` as its user options, and returns the session's id.
    pub fn new_session(
        &self,
        folder: &Path,
        environment: &[(&str, &OsStr)],
        options: &[(&str, &str)],
        command: &[OsString],
    ) -> Result<String, String> {
        let mut args: Vec<OsString> = vec!["start-server".into()];
        for option in SERVER_OPTIONS {
            args.push(";".into());
            args.extend(option.iter().map(OsString::from));
        }
        args.extend([";", "new-session", "-d", "-P", "-F", "#{session_id}"].map(OsString::from));
        for (name, value) in environment {
            let mut variable = OsString::from(format!("{name}="));
            variable.push(value);
            args.push("-e".into());
            args.push(literal(&variable));
        }
        args.push("-c".into());
        // The start directory is expanded as a tmux format, where `##` stands for `#`.
        let folder = folder
            .as_os_str()
            .as_bytes()
            .iter()
            .fold(Vec::new(), |mut escaped, &byte| {
                escaped.push(byte);
                if byte == b'#' {
                    escaped.push(b'#');
                }
                escaped
            });
        args.push(literal(OsStr::from_bytes(&folder)));
        args.push("--".into());
        args.extend(command.iter().map(|arg| literal(arg)));
        for (name, value) in options {
            args.extend([";", "set-option", name].map(OsString::from));
            args.push(literal(OsStr::new(value)));
        }
        let output = self.run(&args)?;
        Ok(output.trim_end().to_string())
    }

    /// Whether the server runs.
    pub fn server_running(&self) -> Result<bool, String> {
        match self.run(["list-sessions", "-F", "#{session_id}"]) {
            Ok(_) => Ok(true),
            Err(error) if no_server(&error) => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// One row per session, holding the given format strings expanded for it. Without a server there are no sessions.
    pub fn list_sessions(&self, fields: &[&str]) -> Result<Vec<Vec<String>>, String> {
        let separator = FIELD_SEPARATOR.to_string();
        let format = fields.join(&separator);
        match self.run(["list-sessions", "-F", &format]) {
            Ok(output) => Ok(output
                .lines()
                .map(|line| line.split(FIELD_SEPARATOR).map(str::to_string).collect())
                .collect()),
            Err(error) if no_server(&error) => Ok(Vec::new()),
            Err(error) => Err(error),
        }
    }

    /// Ends the session `id`; one already gone is not an error.
    pub fn kill_session(&self, id: &str) -> Result<(), String> {
        match self.run(["kill-session", "-t", id]) {
            Ok(_) => Ok(()),
            Err(error) if no_server(&error) || error.contains("can't find session") => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// Shows `session` in the client attached on `client_tty`.
    pub fn switch_client(&self, client_tty: &Path, session: &str) -> Result<(), String> {
        self.run([
            OsStr::new("switch-client"),
            OsStr::new("-c"),
            client_tty.as_os_str(),
            OsStr::new("-t"),
            OsStr::new(session),
        ])
        .map(drop)
    }

    /// Names the clients attached to the server by their terminals.
    pub fn client_ttys(&self) -> Result<Vec<PathBuf>, String> {
        match self.run(["list-clients", "-F", "#{client_tty}"]) {
            Ok(output) => Ok(output.lines().map(PathBuf::from).collect()),
            Err(error) if no_server(&error) => Ok(Vec::new()),
            Err(error) => Err(error),
        }
    }

    /// The command that attaches a client to `session`, for running in a terminal.
    pub fn attach_command(&self, session: &str) -> CommandBuilder {
        let mut command = CommandBuilder::new(&self.bin);
        command.args(self.global_args());
        command.args(["attach-session", "-t", session]);
        for name in inherited_by_mistake() {
            command.env_remove(name);
        }
        command.env("PATH", &self.path);
        command.env("TERM", "xterm-256color");
        command
    }

    fn global_args(&self) -> [OsString; 5] {
        // `-u`: the app's environment may name no UTF-8 locale, and tmux would then print project names as `_`.
        ["-u", "-L", &self.socket, "-f", "/dev/null"].map(OsString::from)
    }

    fn run<I, S>(&self, args: I) -> Result<String, String>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut command = Command::new(&self.bin);
        command.args(self.global_args());
        command.args(args);
        for name in inherited_by_mistake() {
            command.env_remove(name);
        }
        command.env("PATH", &self.path);
        // A server keeps the folder it was started in, and outlives the app. Once that folder is gone, tmux starts every
        // new session in it, whichever folder the session is given, so the server starts in one that stays.
        command.current_dir("/");
        let output = command
            .stdin(Stdio::null())
            .output()
            .map_err(|error| format!("tmux could not run: {error}"))?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
        }
    }
}
