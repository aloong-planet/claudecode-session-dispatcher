use rusqlite::Connection;
use serde_json::{Value, json};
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

/// The boards the plugin's own writer makes of `cases`, each a dispatcher's name with the steps taken on its board, in a
/// state folder of their own, which is also the folder they ran in.
fn boards_after(cases: &[(String, Value)]) -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path().canonicalize().unwrap();
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/board.ts");
    let cases: Vec<Value> = cases
        .iter()
        .map(|(dispatcher, steps)| {
            let key = group_key(&folder, dispatcher);
            let path = folder.join("group-boards").join(format!("{key}.sqlite"));
            json!({"dispatcher": dispatcher, "path": path, "steps": steps})
        })
        .collect();
    let take_steps = r#"
        import { pathToFileURL } from 'node:url';
        const [source, folder, cases] = process.argv.slice(1);
        const { TaskBoard } = await import(pathToFileURL(source));
        for (const { dispatcher, path, steps } of JSON.parse(cases)) {
          const board = new TaskBoard(path, folder, dispatcher);
          const dispatches = {};
          for (const [step, ...args] of steps) {
            // Two steps are never of one millisecond, the finest time the board records.
            await new Promise((resolve) => setTimeout(resolve, 2));
            if (step === 'create') board.create({ title: args[0] });
            else if (step === 'dispatch') dispatches[args[1]] = board.dispatch(args[0], args[1]).id;
            else if (step === 'report') board.report({ dispatch: dispatches[args[0]], outcome: args[1], summary: 'done' }, args[0], null);
            else if (step === 'status') board.setStatus({ task: args[0], status: args[1] });
            else if (step === 'gate') board.putGate({ task: args[0], question: 'Which way?' });
            else if (step === 'answer') board.answerGate({ task: args[0], answer: 'left' });
            else await board.changeSlot(args[0], step, () => undefined, (error) => { throw error; });
          }
        }
    "#;
    let made = Command::new("node")
        .args(["--input-type=module", "-e", take_steps])
        .arg(source)
        .arg(&folder)
        .arg(Value::from(cases).to_string())
        .output()
        .unwrap();
    assert!(
        made.status.success(),
        "{}",
        String::from_utf8_lossy(&made.stderr)
    );
    (temp, folder)
}

// task-board::REQ-007/AC-01, task-board::REQ-007/AC-02; docs/specs/task-board.md, "Task status and records", and the
// boundaries on a status `task_status` sets that leaves the records as they were and on a slot name used again.
#[test]
fn a_slot_holds_the_task_of_its_latest_dispatch_until_it_is_settled_dispatched_again_or_taken_back()
{
    let one = json!(["create", "One"]);
    let out = json!(["dispatch", 1, "a"]);
    let done = json!(["report", "a", "succeeded"]);
    let failed = json!(["report", "a", "failed"]);
    // Each case's steps after task 1 was created and dispatched to slot a, and what each slot holds then: the task, and
    // whether the slot has reported it.
    let cases = [
        ("dispatched", json!([]), json!({"a": [1, false]})),
        ("reported done", json!([done]), json!({"a": [1, true]})),
        ("reported failed", json!([failed]), json!({"a": [1, true]})),
        (
            "accepted",
            json!([done, ["status", 1, "completed"]]),
            json!({"a": null}),
        ),
        (
            "reported done, set to failed by hand",
            json!([done, ["status", 1, "failed"]]),
            json!({"a": null}),
        ),
        (
            "reported failed, sent back by hand",
            json!([failed, ["status", 1, "ready"]]),
            json!({"a": null}),
        ),
        (
            "gated after its report",
            json!([done, ["gate", 1]]),
            json!({"a": [1, true]}),
        ),
        (
            "its gate answered",
            json!([failed, ["gate", 1], ["answer", 1]]),
            json!({"a": [1, true]}),
        ),
        (
            "sent back by hand, with a gate answered before the report alone",
            json!([
                ["status", 1, "ready"],
                ["gate", 1],
                ["answer", 1],
                out,
                done,
                ["status", 1, "ready"]
            ]),
            json!({"a": null}),
        ),
        (
            "dispatched to another slot after its report",
            json!([failed, ["dispatch", 1, "b"]]),
            json!({"a": null, "b": [1, false]}),
        ),
        (
            "failed again in another slot",
            json!([failed, ["dispatch", 1, "b"], ["report", "b", "failed"]]),
            json!({"a": null, "b": [1, true]}),
        ),
        (
            "dispatched to the slot again after its report",
            json!([failed, out]),
            json!({"a": [1, false]}),
        ),
        (
            "the slot dispatched another task while the first awaits acceptance",
            json!([done, ["create", "Two"], ["dispatch", 2, "a"]]),
            json!({"a": [2, false]}),
        ),
        (
            "the slot cleared",
            json!([["clear", "a"]]),
            json!({"a": null}),
        ),
        (
            "the slot recycled",
            json!([["recycle", "a"]]),
            json!({"a": null}),
        ),
        (
            "settled by hand before a report",
            json!([["status", 1, "ready"]]),
            json!({"a": null}),
        ),
        // The records do not show that the task had left the slot.
        (
            "reported failed, set to failed by hand",
            json!([failed, ["status", 1, "failed"]]),
            json!({"a": [1, true]}),
        ),
        (
            "sent back by hand, then gated",
            json!([done, ["status", 1, "ready"], ["gate", 1]]),
            json!({"a": [1, true]}),
        ),
        // A slot of the same name that joined the pool after this one was closed counts as holding its task.
        (
            "closed with its task reported",
            json!([done, ["close", "a"]]),
            json!({"a": [1, true]}),
        ),
    ];
    let boards: Vec<(String, Value)> = cases
        .iter()
        .map(|(name, steps, _)| {
            let steps = [&[one.clone(), out.clone()], &steps.as_array().unwrap()[..]].concat();
            (name.to_string(), Value::from(steps))
        })
        .collect();
    let (_temp, folder) = boards_after(&boards);

    for (name, _, expected) in &cases {
        let board = serde_json::to_value(read(&folder, &folder, name).unwrap()).unwrap();
        let holds: Value = board["slots"]
            .as_array()
            .unwrap()
            .iter()
            .map(|slot| {
                let held = &slot["holds"];
                let shown = match held {
                    Value::Null => Value::Null,
                    held => json!([held["task"], held["reported"]]),
                };
                (slot["slot"].as_str().unwrap().to_string(), shown)
            })
            .collect::<serde_json::Map<_, _>>()
            .into();
        assert_eq!(&holds, expected, "{name}");
    }
}

// session-workspace::US-002/AC-18, session-workspace::US-002/AC-10
#[test]
fn a_slot_names_every_task_dispatched_to_it_and_when_the_one_it_holds_was() {
    let (_temp, folder) = boards_after(&[(
        "owner".to_string(),
        json!([
            ["create", "One"],
            ["create", "Two"],
            ["create", "Three"],
            ["dispatch", 2, "a"],
            ["report", "a", "succeeded"],
            ["status", 2, "completed"],
            ["dispatch", 1, "a"],
            ["dispatch", 3, "b"],
            ["clear", "b"],
        ]),
    )]);
    let path = folder
        .join("group-boards")
        .join(format!("{}.sqlite", group_key(&folder, "owner")));
    let dispatched_at: String = Connection::open(path)
        .unwrap()
        .query_row(
            "SELECT dispatched_at FROM dispatches WHERE task = 1",
            [],
            |row| row.get(0),
        )
        .unwrap();

    let board = serde_json::to_value(read(&folder, &folder, "owner").unwrap()).unwrap();

    assert_eq!(
        board["slots"],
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
