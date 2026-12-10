//! The board socket (docs/specs/session-workspace-task-board.md, "The board socket"): the Unix domain socket on which the app
//! hears from the plugin's servers which task board they changed (docs/specs/task-board.md, "Board messages";
//! ADR-0014). A message only names a board; the window reads the board itself.

use std::io::{self, BufRead, BufReader, Read};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// The variable in which the app's sessions, and the workers the plugin opens for them, find the socket's path.
pub const VARIABLE: &str = "CLAUDE_SESSION_POOL_BOARD_SOCKET";

/// The longest line read from a connection; a message is far shorter.
const LIMIT: u64 = 4096;

/// How long a connection may take to send its line.
const READ_WAIT: Duration = Duration::from_secs(1);

/// The socket's path in `temporary`, the user's own temporary folder (`$TMPDIR`), whose path is short enough for a
/// socket's.
pub fn path(temporary: &Path) -> PathBuf {
    temporary.join("claude-session-pool-board.sock")
}

/// The key of the board that `line` names, a line with its line feed; nothing for a line not in the form of a message.
pub fn board_named(line: &str) -> Option<String> {
    let text = line.strip_suffix('\n')?;
    let serde_json::Value::Object(message) = serde_json::from_str(text).ok()? else {
        return None;
    };
    if message.len() != 2 || message.get("version")?.as_u64()? != 1 {
        return None;
    }
    let board = message.get("board")?.as_str()?;
    let is_key = board.len() == 16
        && board
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    is_key.then(|| board.to_string())
}

/// Listens at `path` and hands `heard` the board each message names, as it arrives. A socket file found there is first
/// connected to: one that answers belongs to another app, which keeps it, and nothing listens; one that does not answer
/// was left there and is replaced.
pub fn listen(path: &Path, heard: impl Fn(String) + Send + Sync + 'static) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    if UnixStream::connect(path).is_ok() {
        return Err(io::Error::new(
            io::ErrorKind::AddrInUse,
            "another app answers on it",
        ));
    }
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => (),
    }
    let listener = UnixListener::bind(path)?;
    let heard = Arc::new(heard);
    std::thread::spawn(move || {
        for connection in listener.incoming().flatten() {
            let heard = Arc::clone(&heard);
            // A connection of its own thread, so that one that sends slowly holds up no other.
            std::thread::spawn(move || {
                if let Some(board) = read_message(connection) {
                    heard(board);
                }
            });
        }
    });
    Ok(())
}

fn read_message(connection: UnixStream) -> Option<String> {
    // macOS refuses the timeout (EINVAL) once the other side has closed, as a server does after its line; the line is
    // then read in full without waiting.
    let _ = connection.set_read_timeout(Some(READ_WAIT));
    let mut line = String::new();
    BufReader::new(connection.take(LIMIT))
        .read_line(&mut line)
        .ok()?;
    board_named(&line)
}

#[cfg(test)]
mod tests {
    use super::board_named;

    // docs/specs/task-board.md, "Board messages"
    #[test]
    fn a_line_names_a_board_only_in_the_form_of_a_message() {
        let key = "0123456789abcdef";
        assert_eq!(
            board_named(&format!("{{\"version\":1,\"board\":\"{key}\"}}\n")),
            Some(key.to_string())
        );
        for line in [
            format!("{{\"version\":1,\"board\":\"{key}\"}}"),
            format!("{{\"version\":2,\"board\":\"{key}\"}}\n"),
            format!("{{\"version\":\"1\",\"board\":\"{key}\"}}\n"),
            "{\"version\":1,\"board\":\"0123456789ABCDEF\"}\n".to_string(),
            "{\"version\":1,\"board\":\"0123456789abcde\"}\n".to_string(),
            "{\"version\":1,\"board\":\"../../etc/passwd\"}\n".to_string(),
            format!("{{\"version\":1,\"board\":\"{key}\",\"task\":3}}\n"),
            format!("[1,\"{key}\"]\n"),
            "not json\n".to_string(),
        ] {
            assert_eq!(board_named(&line), None, "{line:?}");
        }
    }
}
