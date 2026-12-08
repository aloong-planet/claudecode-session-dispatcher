//! The board socket (docs/specs/session-workspace.md, "The board socket"), on a path in a temporary folder: never the
//! owner's `~/.claude-session-pool/board.sock`.

use std::io::Write;
use std::os::unix::net::UnixStream;
use std::sync::mpsc;
use std::time::Duration;

use session_workspace::board_socket::listen;

const WAIT: Duration = Duration::from_secs(5);

fn send(path: &std::path::Path, text: &str) {
    let mut connection = UnixStream::connect(path).unwrap();
    connection.write_all(text.as_bytes()).unwrap();
}

// docs/specs/session-workspace.md, "The board socket"; docs/specs/task-board.md, "Board messages"
#[test]
fn the_app_replaces_a_file_left_at_the_path_and_hears_each_board_a_message_names_in_turn() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state").join("board.sock");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "left by an app that ended").unwrap();
    let (heard, boards) = mpsc::channel();

    listen(&path, move |board| heard.send(board).unwrap()).unwrap();
    send(&path, "{\"version\":1,\"board\":\"0123456789abcdef\"}\n");
    assert_eq!(
        boards.recv_timeout(WAIT).unwrap(),
        "0123456789abcdef",
        "a message"
    );
    send(&path, "{\"version\":1,\"board\":\"no board\"}\n");
    send(&path, "{\"version\":1,\"board\":\"fedcba9876543210\"}\n");

    assert_eq!(boards.recv_timeout(WAIT).unwrap(), "fedcba9876543210");
    assert!(boards.recv_timeout(Duration::from_millis(300)).is_err());
}
