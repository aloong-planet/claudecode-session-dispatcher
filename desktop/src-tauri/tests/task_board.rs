use rusqlite::Connection;
use serde_json::{Value, json};
use session_workspace::{
    group::group_key,
    task_board::{last_written, read},
};
use std::{
    path::{Path, PathBuf},
    process::Command,
};

/// What `script`, the text of an ES module, prints as JSON. Node runs it with `args`, and with `load`, which imports a
/// file of the repository, at hand: the boards are those of the plugin's own writer, whose schema the reader must take.
fn node(script: &str, args: &[&str]) -> Value {
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let load = "const load = (file) => import(`file://${encodeURI(process.argv[1])}/${file}`);";
    let ran = Command::new("node")
        .args(["--input-type=module", "-e", &format!("{load}{script}")])
        .arg(repository.canonicalize().unwrap())
        .args(args)
        .output()
        .unwrap();
    assert!(
        ran.status.success(),
        "{}",
        String::from_utf8_lossy(&ran.stderr)
    );
    serde_json::from_slice(&ran.stdout).unwrap()
}

/// A state folder that is also the folder its dispatchers ran in.
fn state_folder() -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().canonicalize().unwrap();
    (temp, folder)
}

fn board_file(folder: &Path, dispatcher: &str) -> PathBuf {
    folder
        .join("group-boards")
        .join(format!("{}.sqlite", group_key(folder, dispatcher)))
}

/// The board of the dispatcher `owner` once the plugin's writer has taken `steps` on it (tests/support/held-tasks.ts).
fn owners_board(steps: Value) -> (tempfile::TempDir, PathBuf, PathBuf) {
    let (temp, folder) = state_folder();
    node(
        r#"
        const [, folder, steps] = process.argv.slice(1);
        const { TaskBoard, boardPath } = await load('src/board.ts');
        const { takeSteps } = await load('tests/support/held-tasks.ts');
        await takeSteps(new TaskBoard(boardPath(folder, folder, 'owner'), folder, 'owner'), JSON.parse(steps));
        console.log('null');
    "#,
        &[folder.to_str().unwrap(), &steps.to_string()],
    );
    let path = board_file(&folder, "owner");
    (temp, folder, path)
}

/// The board of `dispatcher` as the window gets it.
fn board(folder: &Path, dispatcher: &str) -> Value {
    serde_json::to_value(read(folder, folder, dispatcher).unwrap()).unwrap()
}

/// What each slot of `board` holds: the task, and whether the slot has reported it; null for none.
fn held(board: &Value) -> Value {
    board["slots"]
        .as_array()
        .unwrap()
        .iter()
        .map(|slot| {
            let shown = match &slot["holds"] {
                Value::Null => Value::Null,
                held => json!([held["task"], held["reported"]]),
            };
            (slot["slot"].as_str().unwrap().to_string(), shown)
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
}

#[test]
fn rejects_states_whose_dispatch_report_or_gate_does_not_match() {
    let (_temp, folder, path) = owners_board(json!([["create", "Read the board"]]));
    let db = Connection::open(path).unwrap();
    for (change, reason) in [
        ("UPDATE tasks SET status='dispatched'", "active dispatch"),
        (
            "UPDATE tasks SET status='awaiting_acceptance'",
            "missing acceptance report",
        ),
        ("UPDATE tasks SET status='gated'", "unanswered gate"),
        (
            "INSERT INTO dispatches (id,task,slot,dispatched_at) VALUES ('000000000001',1,'worker','2026-01-01T00:00:00Z')",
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

// By it the app takes the plugin's judgement of a pool's slots, which goes by the tasks they hold, as out of date.
#[test]
fn a_board_is_known_to_be_written_after_each_write_and_not_after_a_read() {
    let (_temp, folder, path) = owners_board(json!([["create", "Read the board"]]));
    let key = group_key(&folder, "owner");
    let written = || last_written(&folder, &key);
    let titles = |title: &str| format!("UPDATE tasks SET title='{title}'");
    let first = written();
    board(&folder, "owner");
    board(&folder, "owner");
    assert_eq!(written(), first);

    // A write stays in the log beside the file while another program has the board open.
    let open = Connection::open(&path).unwrap();
    open.execute_batch("BEGIN; SELECT count(*) FROM tasks;")
        .unwrap();
    let mut seen = vec![first];
    for title in ["Write it", "Write it again"] {
        Connection::open(&path)
            .unwrap()
            .execute_batch(&titles(title))
            .unwrap();
        assert!(!seen.contains(&written()), "{title}");
        seen.push(written());
        board(&folder, "owner");
        assert_eq!(seen.last(), Some(&written()), "{title}");
    }
    open.execute_batch("COMMIT").unwrap();
    drop(open);
    Connection::open(&path)
        .unwrap()
        .execute_batch(&titles("Alone"))
        .unwrap();
    assert!(!seen.contains(&written()));

    assert_eq!(last_written(&folder, "none"), [None, None]);
}

#[test]
fn rejects_an_existing_board_in_another_format() {
    let (_temp, folder, path) = owners_board(json!([["create", "Read the board"]]));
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

// task-board::REQ-007/AC-01, task-board::REQ-007/AC-02; docs/specs/task-board.md, "Task status and records". The cases are
// those of tests/support/held-tasks.ts, to which tests/task-board.test.ts holds the plugin's server.
#[test]
fn a_slot_holds_the_task_the_plugins_server_says_it_holds() {
    let (_temp, folder) = state_folder();
    // Each case's board is that of a dispatcher with the case's name.
    let cases = node(
        r#"
        const [, folder] = process.argv.slice(1);
        const { TaskBoard, boardPath } = await load('src/board.ts');
        const { HELD_TASKS, takeSteps } = await load('tests/support/held-tasks.ts');
        for (const { name, steps } of HELD_TASKS) {
          const board = new TaskBoard(boardPath(folder, folder, name), folder, name);
          await takeSteps(board, [['create', 'One'], ['dispatch', 1, 'a'], ...steps]);
        }
        console.log(JSON.stringify(HELD_TASKS));
    "#,
        &[folder.to_str().unwrap()],
    );

    for case in cases.as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        assert_eq!(held(&board(&folder, name)), case["holds"], "{name}");
    }
}

// docs/specs/task-board.md, "Board file" and "A reported task left its slot under an earlier version of the plugin"
#[test]
fn reads_a_board_of_an_earlier_version_alike_before_and_after_it_gained_what_it_lacked() {
    let (_temp, folder) = state_folder();
    let holds = node(
        r#"
        const [, folder] = process.argv.slice(1);
        const { boardPath } = await load('src/board.ts');
        const { EARLIER_HOLDS, writeEarlierBoard } = await load('tests/support/earlier-board.ts');
        writeEarlierBoard(boardPath(folder, folder, 'owner'), folder, 'owner');
        console.log(JSON.stringify(EARLIER_HOLDS));
    "#,
        &[folder.to_str().unwrap()],
    );
    let columns = || -> i64 {
        Connection::open(board_file(&folder, "owner"))
            .unwrap()
            .query_row(
                "SELECT count(*) FROM pragma_table_info('dispatches') WHERE name IN ('session_id', 'left_at')",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };

    let before = board(&folder, "owner");
    assert_eq!(held(&before), holds);
    assert_eq!(
        before["tasks"][0]["report"],
        json!({"slot": "w1", "summary": "Merged", "conversation": null})
    );
    assert_eq!(columns(), 0);

    node(
        r#"
        const [, folder] = process.argv.slice(1);
        const { TaskBoard, boardPath } = await load('src/board.ts');
        new TaskBoard(boardPath(folder, folder, 'owner'), folder, 'owner').create({ title: 'New' });
        console.log('null');
    "#,
        &[folder.to_str().unwrap()],
    );

    assert_eq!(columns(), 2);
    let mut after = board(&folder, "owner");
    let added = after["tasks"].as_array_mut().unwrap().pop().unwrap();
    assert_eq!(added["title"], "New");
    assert_eq!(after, before);
}

// session-workspace-topology::US-001/AC-07, session-workspace-topology::US-001/AC-12
#[test]
fn a_task_names_all_its_dependencies_and_the_conversation_of_its_latest_report() {
    let (_temp, folder) = state_folder();
    node(
        r#"
        const [, folder] = process.argv.slice(1);
        const { TaskBoard, boardPath } = await load('src/board.ts');
        const board = new TaskBoard(boardPath(folder, folder, 'owner'), folder, 'owner');
        const report = (task, slot, outcome, conversation) =>
          board.report({ dispatch: board.dispatch(task, slot).id, outcome, summary: 'Said' }, slot, conversation);
        for (const title of ['One', 'Two', 'Three']) board.create({ title });
        board.create({ title: 'Four', dependsOn: [3, 1] });
        report(2, 'a', 'succeeded', '11111111-1111-4111-8111-111111111111');
        board.setStatus({ task: 2, status: 'completed' });
        board.update({ task: 1, dependsOn: [2] });
        report(1, 'a', 'succeeded', '22222222-2222-4222-8222-222222222222');
        report(1, 'b', 'failed', '33333333-3333-4333-8333-333333333333');
        board.setStatus({ task: 1, status: 'completed' });
        report(3, 'a', 'failed', null);
        console.log('null');
    "#,
        &[folder.to_str().unwrap()],
    );

    let board = board(&folder, "owner");
    let read: Vec<Value> = board["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|task| json!([task["status"], task["dependencies"], task["report"]]))
        .collect();
    assert_eq!(
        read,
        [
            json!(["completed", [2], {"slot": "b", "summary": "Said", "conversation": "33333333-3333-4333-8333-333333333333"}]),
            json!(["completed", [], {"slot": "a", "summary": "Said", "conversation": "11111111-1111-4111-8111-111111111111"}]),
            json!(["failed", [], {"slot": "a", "summary": "Said", "conversation": null}]),
            json!(["pending", [1, 3], null]),
        ]
    );
}

// session-workspace::US-002/AC-18, session-workspace::US-002/AC-10
#[test]
fn a_slot_names_every_task_dispatched_to_it_and_when_the_one_it_holds_was() {
    let (_temp, folder, path) = owners_board(json!([
        ["create", "One"],
        ["create", "Two"],
        ["create", "Three"],
        ["dispatch", 2, "a"],
        ["report", "a", "succeeded"],
        ["status", 2, "completed"],
        ["dispatch", 1, "a"],
        ["dispatch", 3, "b"],
        ["clear", "b"],
    ]));
    let dispatched_at: String = Connection::open(path)
        .unwrap()
        .query_row(
            "SELECT dispatched_at FROM dispatches WHERE task = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();

    assert_eq!(
        board(&folder, "owner")["slots"],
        json!([
            {"slot": "a", "dispatched": [1, 2], "holds": {"task": 1, "reported": false, "dispatchedAt": dispatched_at}},
            {"slot": "b", "dispatched": [3], "holds": null},
        ])
    );
}

// docs/specs/task-board.md, "The board's file is missing"
#[test]
fn a_dispatcher_without_a_board_file_has_a_board_without_tasks_and_slots() {
    let temp = tempfile::tempdir().unwrap();

    let board = read(temp.path(), temp.path(), "owner").unwrap();

    assert_eq!(
        serde_json::to_value(board).unwrap(),
        json!({"tasks": [], "slots": []})
    );
}
