//! The board socket (docs/specs/session-workspace-task-board.md, "The board socket"), on a path in a temporary folder of its own:
//! never the owner's.

use std::io::Write;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::mpsc;
use std::time::Duration;

use session_workspace::board_socket::listen;

const WAIT: Duration = Duration::from_secs(5);

fn send(path: &std::path::Path, text: &str) {
    let mut connection = UnixStream::connect(path).unwrap();
    connection.write_all(text.as_bytes()).unwrap();
}

// docs/specs/session-workspace-task-board.md, "The board socket"; docs/specs/task-board.md, "Board messages"
#[test]
fn the_app_replaces_a_socket_left_at_the_path_and_hears_each_board_a_message_names_in_turn() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("board.sock");
    // An app that ended leaves its socket file, which nobody answers on.
    drop(UnixListener::bind(&path).unwrap());
    assert!(path.exists());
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

// docs/specs/session-workspace-task-board.md, "The board socket" and the failure-mode row "The app cannot listen on the board socket"
#[test]
fn the_app_leaves_a_socket_another_app_answers_on_and_listens_on_none() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("board.sock");
    let other = UnixListener::bind(&path).unwrap();

    let error = listen(&path, |_| panic!("the app heard a message")).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
    // The other app's socket is still the one at the path: a message reaches it.
    send(&path, "{\"version\":1,\"board\":\"0123456789abcdef\"}\n");
    // The first connection is the app's own look, which sends nothing.
    let lines: Vec<String> = other
        .incoming()
        .take(2)
        .map(|connection| {
            let mut line = String::new();
            std::io::Read::read_to_string(&mut connection.unwrap(), &mut line).unwrap();
            line
        })
        .collect();
    assert_eq!(
        lines,
        ["", "{\"version\":1,\"board\":\"0123456789abcdef\"}\n"]
    );
}
