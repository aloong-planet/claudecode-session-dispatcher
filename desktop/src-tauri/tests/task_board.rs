use rusqlite::Connection;
use session_workspace::{group::group_key, task_board::read};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

// Build the temporary board with the plugin's own writer. The desktop reader must understand its actual schema.
fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().canonicalize().unwrap();
    let path = folder
        .join("group-boards")
        .join(format!("{}.sqlite", group_key(&folder, "owner")));
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/board.ts");
    let make_board = r#"
        import { pathToFileURL } from 'node:url';
        const [source, path, folder] = process.argv.slice(1);
        const { TaskBoard } = await import(pathToFileURL(source));
        new TaskBoard(path, folder, 'owner').create({ title: 'Read the board' });
    "#;
    let made = Command::new("node")
        .args(["--input-type=module", "-e", make_board])
        .arg(source)
        .arg(&path)
        .arg(&folder)
        .output()
        .unwrap();
    assert!(
        made.status.success(),
        "{}",
        String::from_utf8_lossy(&made.stderr)
    );
    (temp, folder, path)
}

#[test]
fn rejects_states_whose_dispatch_report_or_gate_does_not_match() {
    let (_temp, folder, path) = fixture();
    let db = Connection::open(path).unwrap();
    for (change, reason) in [
        ("UPDATE tasks SET status='dispatched'", "active dispatch"),
        (
            "UPDATE tasks SET status='awaiting_acceptance'",
            "missing acceptance report",
        ),
        ("UPDATE tasks SET status='gated'", "unanswered gate"),
        (
            "INSERT INTO dispatches VALUES ('000000000001',1,'worker','2026-01-01T00:00:00Z',NULL,NULL)",
            "active dispatch",
        ),
        (
            "INSERT INTO gates VALUES (1,1,'Continue?',NULL,'2026-01-01T00:00:00Z',NULL,NULL)",
            "unanswered gate",
        ),
    ] {
        db.execute_batch(change).unwrap();
        let error = read(&folder, &folder, "owner").unwrap_err();
        assert!(error.contains(reason), "{change}: {error}");
        db.execute_batch(
            "DELETE FROM gates; DELETE FROM dispatches; UPDATE tasks SET status='ready'",
        )
        .unwrap();
    }
}

#[test]
fn rejects_an_existing_board_in_another_format() {
    let (_temp, folder, path) = fixture();
    for (change, reason) in [
        ("PRAGMA user_version=9", "user_version 9"),
        (
            "PRAGMA user_version=1; PRAGMA journal_mode=DELETE",
            "journal mode",
        ),
    ] {
        Connection::open(&path)
            .unwrap()
            .execute_batch(change)
            .unwrap();
        let error = read(&folder, &folder, "owner").unwrap_err();
        assert!(error.contains(reason), "{change}: {error}");
    }
}
