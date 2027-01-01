//! Taking a dispatcher or standalone session out of the workspace (docs/specs/session-workspace-removal.md), with the
//! sessions running in a tmux server of the test's own.
//!
//! Gaps: that a restore chosen while a session is removed waits until it is gone is not driven; that one which runs keeps
//! the session is, in the running app (desktop/e2e/session-workspace.e2e.ts). Once both the folder of a dispatcher and the
//! link it was reached through are gone, its files are not found and stay.

mod common;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use common::{TestWorkspace, no_sessions};
use serde_json::{Value, json};
use session_workspace::group::{group_key, roster};
use session_workspace::hibernation::mark_path;
use session_workspace::removal::remove;

const CLAUDE: &str = "#!/bin/sh\nexec cat\n";

/// 2026-12-05 08:15:30 UTC.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_796_458_530)
}

fn state(test: &TestWorkspace) -> PathBuf {
    test.dir.path().join("state")
}

/// Where the files `own` of the pool of the dispatcher that ran in `folder` under `session_name` are once it is removed.
fn aside(
    own: BTreeMap<String, String>,
    folder: &Path,
    session_name: &str,
) -> BTreeMap<String, String> {
    let aside = format!(
        "removed/{}-20261205T081530Z",
        group_key(folder, session_name)
    );
    own.into_iter()
        .map(|(name, text)| (format!("{aside}/{name}"), text))
        .collect()
}

/// Every file under `folder`, by its path there, with its text.
fn files(folder: &Path) -> BTreeMap<String, String> {
    fn collect(root: &Path, folder: &Path, found: &mut BTreeMap<String, String>) {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                collect(root, &path, found);
            } else {
                let name = path.strip_prefix(root).unwrap().display().to_string();
                found.insert(name, fs::read_to_string(path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    collect(folder, folder, &mut found);
    found
}

/// What the workspace file holds: its projects' names, and its dispatchers' and standalone sessions' names.
fn held(test: &TestWorkspace) -> Value {
    let text = fs::read_to_string(state(test).join("workspace.json")).unwrap();
    let file: Value = serde_json::from_str(&text).unwrap();
    let names = |list: &str| -> Vec<Value> {
        let entries = file[list].as_array().unwrap();
        entries.iter().map(|entry| entry["name"].clone()).collect()
    };
    json!([names("projects"), names("dispatchers"), names("sessions")])
}

/// Writes the files that the pool of the dispatcher that runs in `folder` under `session_name` has, one a later version
/// of the plugin would add among them, and the hibernation marks of it and of its worker; returns the pool's files by
/// their path in the state folder.
fn pool_files(state: &Path, folder: &Path, session_name: &str) -> BTreeMap<String, String> {
    let key = group_key(folder, session_name);
    let roster = json!({"version": 1, "directory": folder, "dispatcher": session_name, "slots": [{"name": "worker-01", "origin": "opened"}]});
    let mut files = BTreeMap::from([(format!("groups/{key}.json"), roster.to_string())]);
    for name in [
        format!("group-states/{key}.json"),
        format!("group-boards/{key}.sqlite"),
        format!("group-boards/{key}.sqlite-wal"),
        format!("group-boards/{key}.sqlite-shm"),
        format!("group-boards/{key}.notices/5848f792.json"),
        format!("group-later/{key}.json"),
    ] {
        files.insert(name.clone(), format!("{name} of {session_name}"));
    }
    for (name, text) in &files {
        write(&state.join(name), text);
    }
    for name in [session_name, &format!("{session_name}.worker-01")] {
        write(&mark_path(state, folder, name), name);
    }
    files
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// A tmux session that the pool of `dispatcher` in `folder` opened for `worker-01`.
fn open_worker(test: &TestWorkspace, folder: &Path, dispatcher: &str) -> String {
    let marks = [
        ("@sw-worker-of", dispatcher),
        ("@sw-worker-folder", folder.to_str().unwrap()),
        ("@sw-slot", "worker-01"),
    ];
    test.tmux
        .new_session(folder, &[], &marks, &[OsString::from("cat")])
        .unwrap()
}

// session-workspace-removal::US-001/AC-05, session-workspace-removal::US-001/AC-06; "A removed dispatcher's files"
#[test]
fn a_removed_dispatcher_is_held_no_more_and_its_files_are_put_aside_so_that_one_of_its_name_starts_without_them()
 {
    let test = TestWorkspace::new(CLAUDE);
    let folder = test.folder("atlas");
    let start = |name: &str| {
        test.workspace
            .start_dispatcher(&folder, name, &no_sessions())
            .unwrap()
    };
    let ended = start("dispatcher");
    start("qa");
    test.end(&ended);
    let state = state(&test);
    let own = pool_files(&state, &folder, "atlas.dispatcher");
    let others = pool_files(&state, &folder, "atlas.qa");
    // Named as no pool's file is, and in a folder that is none of the pools'.
    write(&state.join("groups/notes.json"), "the owner's");
    write(&state.join("group-notes"), "the owner's");

    remove(&test.saved, &test.tmux, &folder, "dispatcher", now()).unwrap();

    assert_eq!(held(&test), json!([["atlas"], ["qa"], []]));
    let mut expected = aside(own, &folder, "atlas.dispatcher");
    expected.extend(others);
    for name in ["atlas.qa", "atlas.qa.worker-01"] {
        let mark = mark_path(Path::new(""), &folder, name);
        expected.insert(mark.display().to_string(), name.to_string());
    }
    expected.insert("groups/notes.json".into(), "the owner's".into());
    expected.insert("group-notes".into(), "the owner's".into());
    let mut left = files(&state);
    left.remove("workspace.json");
    assert_eq!(left, expected);

    start("dispatcher");
    assert_eq!(held(&test), json!([["atlas"], ["qa", "dispatcher"], []]));
    assert_eq!(roster(&state, &folder, "atlas.dispatcher"), []);
}

// session-workspace-removal::US-001/AC-05; the failure-mode row "The session's folder is gone"
#[test]
fn a_removed_standalone_session_takes_its_project_with_it_also_once_its_folder_is_gone() {
    let test = TestWorkspace::new(CLAUDE);
    let [atlas, notes] = ["atlas", "notes"].map(|name| test.folder(name));
    let started =
        [(&atlas, "session"), (&notes, "session"), (&notes, "draft")].map(|(folder, name)| {
            test.workspace
                .start_standalone(folder, name, &no_sessions())
                .unwrap()
        });
    for id in &started {
        test.end(id);
    }
    fs::remove_dir_all(&notes).unwrap();
    let state = state(&test);
    write(&mark_path(&state, &notes, "notes.session"), "a mark");

    remove(&test.saved, &test.tmux, &notes, "session", now()).unwrap();
    assert_eq!(
        held(&test),
        json!([["atlas", "notes"], [], ["session", "draft"]])
    );
    remove(&test.saved, &test.tmux, &notes, "draft", now()).unwrap();
    assert_eq!(held(&test), json!([["atlas"], [], ["session"]]));
    assert_eq!(
        files(&state).into_keys().collect::<Vec<_>>(),
        ["workspace.json"]
    );

    // One that the file holds no more.
    remove(&test.saved, &test.tmux, &notes, "draft", now()).unwrap();
    assert_eq!(held(&test), json!([["atlas"], [], ["session"]]));
}

// session-workspace-removal::US-001/AC-06; the failure-mode rows "The session's folder is gone" and "The session or a worker
// of it runs again, …"
#[test]
fn a_dispatcher_started_through_a_link_is_removed_with_its_files_once_its_folder_is_gone_and_none_of_its_workers_runs()
 {
    let test = TestWorkspace::new(CLAUDE);
    let volume = test.folder("volume");
    let code = volume.with_file_name("code");
    symlink(&volume, &code).unwrap();
    let folder = test.folder("volume/atlas");
    let id = test
        .workspace
        .start_dispatcher(&code.join("atlas"), "dispatcher", &no_sessions())
        .unwrap();
    test.end(&id);
    let state = state(&test);
    let own = pool_files(&state, &folder, "atlas.dispatcher");
    let worker = open_worker(&test, &folder, "atlas.dispatcher");
    fs::remove_dir(&folder).unwrap();
    let removed = || remove(&test.saved, &test.tmux, &folder, "dispatcher", now());

    assert_eq!(
        removed(),
        Err("dispatcher 还有 worker 在运行。".to_string())
    );
    test.end(&worker);
    assert_eq!(removed(), Ok(()));

    let mut left = files(&state);
    left.remove("workspace.json");
    assert_eq!(left, aside(own, &folder, "atlas.dispatcher"));
}

// session-workspace-removal::US-001/AC-08; the failure-mode row "The session or a worker of it runs again, …"
#[test]
fn a_dispatcher_that_runs_or_has_a_worker_that_runs_is_not_removed_and_nothing_changes() {
    let test = TestWorkspace::new(CLAUDE);
    let folder = test.folder("atlas");
    let dispatcher = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    let state = state(&test);
    pool_files(&state, &folder, "atlas.dispatcher");
    let before = files(&state);
    let removed = || remove(&test.saved, &test.tmux, &folder, "dispatcher", now());

    assert_eq!(removed(), Err("dispatcher 又在运行了。".to_string()));
    assert_eq!(files(&state), before);

    let worker = open_worker(&test, &folder, "atlas.dispatcher");
    test.end(&dispatcher);
    assert_eq!(
        removed(),
        Err("dispatcher 还有 worker 在运行。".to_string())
    );
    assert_eq!(files(&state), before);

    // A worker of another dispatcher does not keep it.
    open_worker(&test, &folder, "atlas.qa");
    test.end(&worker);
    assert_eq!(removed(), Ok(()));
}

// session-workspace-removal::US-001/AC-08; the failure-mode row "The workspace file cannot be written, …"
#[test]
fn a_dispatcher_whose_files_cannot_all_be_moved_or_that_the_file_cannot_lose_keeps_everything() {
    let test = TestWorkspace::new(CLAUDE);
    let folder = test.folder("atlas");
    let id = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    test.end(&id);
    let state = state(&test);
    pool_files(&state, &folder, "atlas.dispatcher");
    let key = group_key(&folder, "atlas.dispatcher");
    let removed = || remove(&test.saved, &test.tmux, &folder, "dispatcher", now());

    // A file where the folder for the roster would be made, which is moved after the others.
    let in_the_way = state.join(format!("removed/{key}-20261205T081530Z/groups"));
    write(&in_the_way, "in the way");
    let before = files(&state);
    let error = removed().unwrap_err();
    assert!(error.starts_with("无法移动 "), "{error}");
    assert_eq!(files(&state), before);
    fs::remove_file(&in_the_way).unwrap();

    // A folder where the app writes the file before it puts it in place of the one there.
    let partial = state.join(format!("workspace.json.{}.partial", std::process::id()));
    fs::create_dir(&partial).unwrap();
    let before = files(&state);
    let error = removed().unwrap_err();
    assert!(error.starts_with("无法写入 "), "{error}");
    assert_eq!(files(&state), before);
    fs::remove_dir(&partial).unwrap();

    // One whose removal was cut short after some of its files had been moved is still listed, and goes now.
    fs::remove_dir_all(state.join("group-boards")).unwrap();
    assert_eq!(removed(), Ok(()));
    assert_eq!(held(&test), json!([[], [], []]));
    let mut left = files(&state).into_keys();
    assert!(left.all(|name| name == "workspace.json" || name.starts_with("removed/")));
}
