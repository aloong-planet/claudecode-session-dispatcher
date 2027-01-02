//! What only the test build has (`--features e2e`), for the end-to-end suite in `desktop/e2e/` that drives the app with
//! its window hidden: the tmux socket of the run's private server, the folder of the tmux servers that its command lines
//! reach, the folders whose projects the known projects leave out, a start that neither activates the app nor shows a Dock
//! icon, and animation frames from a timer in a hidden window. The release build is compiled without this module.
//!
//! The guards of the socket and of that folder are unit tests here rather than under `tests/`, as integration tests link
//! the library without the `e2e` feature.

use std::ffi::{OsStr, OsString};

/// The variable that names the tmux socket of a run's private server.
#[cfg(feature = "e2e")]
const SOCKET_VARIABLE: &str = "SESSION_WORKSPACE_E2E_SOCKET";

/// The socket a test build runs its tmux server on: the one `given` to it, and never `owners`, the app's own server,
/// which the owner's dispatchers run on.
fn test_socket(given: Option<&str>, owners: &str) -> Result<String, String> {
    match given {
        None | Some("") => Err("a test build needs the name of a private tmux socket".to_string()),
        Some(name) if name == owners => Err(format!(
            "a test build never runs on the tmux socket {owners}"
        )),
        Some(name) => Ok(name.to_string()),
    }
}

/// The socket a test build was started with, from the environment.
#[cfg(feature = "e2e")]
pub fn socket(owners: &str) -> Result<String, String> {
    test_socket(std::env::var(SOCKET_VARIABLE).ok().as_deref(), owners)
}

/// The variable that names the folder in which `tmux` typed in a command line of a run has its servers' sockets.
#[cfg(feature = "e2e")]
const TMUX_FOLDER_VARIABLE: &str = "SESSION_WORKSPACE_E2E_TMUX_FOLDER";

/// What the shells of a test build's command lines find in their environment: the folder `given` for tmux's sockets, and
/// without one no command line is opened. `tmux` typed in a command line is the owner's own by
/// session-workspace-command-line::REQ-002, and a run's is not to reach their server.
fn test_command_line(given: Option<&OsStr>) -> Result<Vec<(&'static str, OsString)>, String> {
    match given {
        Some(folder) if !folder.is_empty() => Ok(vec![("TMUX_TMPDIR", folder.to_os_string())]),
        _ => Err(
            "a test build opens no command line without a folder of the run's own for tmux"
                .to_string(),
        ),
    }
}

/// What the shells of this test build's command lines find in their environment, from the build's own.
#[cfg(feature = "e2e")]
pub fn command_line_environment() -> Result<Vec<(&'static str, OsString)>, String> {
    test_command_line(std::env::var_os(TMUX_FOLDER_VARIABLE).as_deref())
}

/// The variable that names the folders whose projects the creation card's list leaves out, separated as `PATH` is.
#[cfg(feature = "e2e")]
const TEMPORARY_VARIABLE: &str = "SESSION_WORKSPACE_E2E_TEMPORARY";

/// The folders a test build leaves out of the known projects in place of the macOS temporary folders, when the run names
/// them: the run's own home and folders are in a temporary folder of macOS, and its cases list projects there.
#[cfg(feature = "e2e")]
pub fn temporary_folders() -> Option<Vec<std::path::PathBuf>> {
    std::env::var_os(TEMPORARY_VARIABLE).map(|folders| std::env::split_paths(&folders).collect())
}

/// In a hidden window WKWebView runs no `requestAnimationFrame` callbacks, and xterm draws on them; there, frames come
/// from a 16 ms timer.
#[cfg(feature = "e2e")]
pub fn frames_from_a_timer() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("e2e-frames")
        .js_init_script(
            "if (document.visibilityState === 'hidden') {\n\
             \x20 window.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);\n\
             \x20 window.cancelAnimationFrame = (id) => clearTimeout(id);\n\
             }"
            .to_string(),
        )
        .build()
}

/// A start that neither activates the app nor shows a Dock icon; the window itself is hidden and unfocused by the test
/// build's configuration (`tauri.e2e.conf.json`).
#[cfg(feature = "e2e")]
pub fn start_quietly(app: &mut tauri::App) {
    #[cfg(target_os = "macos")]
    {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        app.set_dock_visibility(false);
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    use super::{test_command_line, test_socket};

    #[test]
    fn a_test_build_runs_only_on_a_private_socket_it_was_given() {
        let owners = "session-dispatcher";
        for (given, expected) in [
            (
                None,
                Err("a test build needs the name of a private tmux socket".to_string()),
            ),
            (
                Some(""),
                Err("a test build needs the name of a private tmux socket".to_string()),
            ),
            (
                Some("session-dispatcher"),
                Err("a test build never runs on the tmux socket session-dispatcher".to_string()),
            ),
            (Some("sw-e2e-41027"), Ok("sw-e2e-41027".to_string())),
        ] {
            assert_eq!(test_socket(given, owners), expected, "given {given:?}");
        }
    }

    // session-workspace-command-line::REQ-002
    #[test]
    fn a_test_build_opens_a_command_line_only_with_a_folder_of_its_own_for_tmux() {
        for given in [None, Some("")] {
            assert!(
                test_command_line(given.map(OsStr::new)).is_err(),
                "given {given:?}"
            );
        }
        assert_eq!(
            test_command_line(Some(OsStr::new("/run/tmux"))),
            Ok(vec![("TMUX_TMPDIR", "/run/tmux".into())])
        );
    }
}
