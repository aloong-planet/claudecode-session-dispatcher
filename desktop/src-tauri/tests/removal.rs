//! Taking a dispatcher or standalone session out of the workspace (docs/specs/session-workspace-removal.md), with the
//! sessions running in a tmux server of the test's own.
//!
//! Gaps: that a restore chosen while a session is removed waits until it is gone is not driven; that one which runs keeps
//! the session is, in the running app (desktop/e2e/session-workspace.e2e.ts). Nor is a disk without room for a part of
//! the steps, or that a board stays with its log when only the log cannot go back.

mod common;

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::{MetadataExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use common::{TestWorkspace, no_sessions};
use serde_json::{Value, json};
use session_workspace::conversation_record::record_path;
use session_workspace::group::{group_key, roster};
use session_workspace::hibernation::mark_path;
use session_workspace::removal::remove;
use session_workspace::seen_record;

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
/// of the plugin would add among them, the hibernation marks of it and of its worker, its conversation record and its seen
/// record; returns the pool's files by their path in the state folder.
fn pool_files(state: &Path, folder: &Path, session_name: &str) -> BTreeMap<String, String> {
    let key = group_key(folder, session_name);
    let of_slots = |slots: Value| {
        json!({"version": 1, "directory": folder, "dispatcher": session_name, "slots": slots})
            .to_string()
    };
    let roster = of_slots(json!([{"name": "worker-01", "origin": "opened"}]));
    let mut files = BTreeMap::from([
        (format!("groups/{key}.json"), roster),
        (format!("group-states/{key}.json"), of_slots(json!([]))),
    ]);
    for name in [
        format!("group-boards/{key}.sqlite"),
        format!("group-boards/{key}.sqlite-wal"),
        format!("group-boards/{key}.sqlite-shm"),
        format!("group-boards/{key}.notices/5848f792.json"),
        format!("group-timers/{key}.json"),
    ] {
        files.insert(name.clone(), format!("{name} of {session_name}"));
    }
    for (name, text) in &files {
        write(&state.join(name), text);
    }
    for name in [session_name, &format!("{session_name}.worker-01")] {
        write(&mark_path(state, folder, name), name);
    }
    write(&record_path(state, folder, session_name), session_name);
    let seen = seen_record::record_path(state, folder, session_name);
    write(&seen, session_name);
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

/// Changes the access control list of `path` with `chmod`, by which macOS refuses single rights.
fn access(path: &Path, change: &[&str]) {
    let done = Command::new("/bin/chmod").args(change).arg(path).status();
    assert!(done.unwrap().success());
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
    for record in [
        record_path(Path::new(""), &folder, "atlas.qa"),
        seen_record::record_path(Path::new(""), &folder, "atlas.qa"),
    ] {
        expected.insert(record.display().to_string(), "atlas.qa".into());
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
    write(&record_path(&state, &notes, "notes.session"), "a record");
    let seen = seen_record::record_path(&state, &notes, "notes.session");
    write(&seen, "a record");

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
    let removed = || remove(&test.saved, &test.tmux, &folder, "dispatcher", now());
    let worker_runs = Err("dispatcher 还有 worker 在运行。".to_string());

    fs::remove_dir(&folder).unwrap();
    assert_eq!(removed(), worker_runs);
    // Nor once nothing leads to the folder that the worker's pool names any more.
    fs::remove_file(&code).unwrap();
    assert_eq!(removed(), worker_runs);
    symlink(&volume, &code).unwrap();
    test.end(&worker);
    assert_eq!(removed(), Ok(()));

    let mut left = files(&state);
    left.remove("workspace.json");
    assert_eq!(left, aside(own, &folder, "atlas.dispatcher"));
}

// session-workspace-removal::US-001/AC-06; the failure-mode row "The path of the dispatcher's folder leads elsewhere …"
#[test]
fn a_dispatcher_whose_path_leads_elsewhere_by_then_is_removed_with_the_files_named_after_the_folder_it_ran_in()
 {
    // What happens in the test's folder to `code`, the link to `volume` through which the dispatcher was started, and
    // where its path leads then.
    type Change = fn(&Path) -> std::io::Result<()>;
    let changes: [(Change, &str); 3] = [
        // The link is set to another folder.
        (
            |dir| {
                fs::create_dir(dir.join("other"))?;
                fs::remove_file(dir.join("code"))?;
                symlink(dir.join("other"), dir.join("code"))
            },
            "other/atlas",
        ),
        // The link goes with the folder.
        (
            |dir| {
                fs::remove_dir_all(dir.join("volume"))?;
                fs::remove_file(dir.join("code"))
            },
            "code/atlas",
        ),
        // The folder is moved, and a link to it left in its place.
        (
            |dir| {
                fs::rename(dir.join("volume"), dir.join("other"))?;
                symlink(dir.join("other"), dir.join("volume"))
            },
            "other/atlas",
        ),
    ];
    for (change, leads_to) in changes {
        // A pool without slots has no roster, and only its look record names the folder.
        for has_slots in [true, false] {
            let test = TestWorkspace::new(CLAUDE);
            let volume = test.folder("volume");
            let dir = volume.parent().unwrap();
            let code = dir.join("code");
            symlink(&volume, &code).unwrap();
            let folder = test.folder("volume/atlas");
            let id = test
                .workspace
                .start_dispatcher(&code.join("atlas"), "dispatcher", &no_sessions())
                .unwrap();
            test.end(&id);
            let state = state(&test);
            let mut own = pool_files(&state, &folder, "atlas.dispatcher");
            if !has_slots {
                let roster = format!("groups/{}.json", group_key(&folder, "atlas.dispatcher"));
                fs::remove_file(state.join(&roster)).unwrap();
                own.remove(&roster);
                fs::remove_file(mark_path(&state, &folder, "atlas.dispatcher.worker-01")).unwrap();
            }

            change(dir).unwrap();
            remove(&test.saved, &test.tmux, &folder, "dispatcher", now()).unwrap();

            let mut left = files(&state);
            left.remove("workspace.json");
            let expected = aside(own, &dir.join(leads_to), "atlas.dispatcher");
            assert_eq!(left, expected, "{leads_to}, with slots: {has_slots}");
        }
    }
}

// The failure-mode row "Another dispatcher of the workspace has the same session name, …"
#[test]
fn the_files_and_the_worker_of_another_projects_dispatcher_with_the_same_session_name_are_left_alone()
 {
    let test = TestWorkspace::new(CLAUDE);
    let atlas = test.folder("atlas");
    let volume = test.folder("volume");
    let code = volume.with_file_name("code");
    symlink(&volume, &code).unwrap();
    let other = test.folder("volume/atlas.qa");
    let start = |folder: &Path, name: &str| {
        test.workspace
            .start_dispatcher(folder, name, &no_sessions())
            .unwrap()
    };
    let state = state(&test);
    let removed = || remove(&test.saved, &test.tmux, &atlas, "qa.main", now());
    let left = || {
        let mut left = files(&state);
        left.remove("workspace.json");
        left
    };

    start(&code.join("atlas.qa"), "main");
    pool_files(&state, &other, "atlas.qa.main");
    let worker = open_worker(&test, &other, "atlas.qa.main");
    let others = left();
    test.end(&start(&atlas, "qa.main"));
    let own = pool_files(&state, &atlas, "atlas.qa.main");

    assert_eq!(removed(), Ok(()));
    let mut expected = aside(own, &atlas, "atlas.qa.main");
    expected.extend(others);
    assert_eq!(left(), expected);

    // Also once the path of the other leads elsewhere, so that its files lie under a folder that is neither's.
    test.end(&worker);
    test.end(&start(&atlas, "qa.main"));
    fs::remove_file(&code).unwrap();
    assert_eq!(removed(), Ok(()));
    assert_eq!(held(&test), json!([["atlas.qa"], ["main"], []]));
    assert_eq!(left(), expected);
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

// session-workspace-removal::US-001/AC-08; the failure-mode rows "The workspace file cannot be written, …", "What was moved
// cannot be moved back" and "The app ends while it removes a dispatcher"
#[test]
fn a_dispatcher_whose_files_cannot_all_be_moved_or_that_the_file_cannot_lose_keeps_what_can_go_back()
 {
    let test = TestWorkspace::new(CLAUDE);
    let folder = test.folder("atlas");
    let id = test
        .workspace
        .start_dispatcher(&folder, "dispatcher", &no_sessions())
        .unwrap();
    test.end(&id);
    let state = state(&test);
    let own = pool_files(&state, &folder, "atlas.dispatcher");
    let key = group_key(&folder, "atlas.dispatcher");
    let removed = || remove(&test.saved, &test.tmux, &folder, "dispatcher", now());
    let workspace_file = state.join("workspace.json");
    let written = || fs::metadata(&workspace_file).unwrap().ino();
    let before = (files(&state), written());
    let fails_with = |what: &str| {
        let error = removed().unwrap_err();
        assert!(error.starts_with(what), "{error}");
        error
    };

    // A folder where the app writes the file before it puts it in place of the one there.
    let partial = state.join(format!("workspace.json.{}.partial", std::process::id()));
    fs::create_dir(&partial).unwrap();
    fails_with("无法写入 ");
    fs::remove_dir(&partial).unwrap();
    assert_eq!((files(&state), written()), before);

    // A file where the folder for the roster would be made, which is moved after the others. The workspace file has not
    // been written by then, so that the app's end at this point leaves the dispatcher listed.
    let aside_to = state.join(format!("removed/{key}-20261205T081530Z"));
    let in_the_way = aside_to.join("groups");
    write(&in_the_way, "in the way");
    fails_with("无法移动 ");
    fs::remove_file(&in_the_way).unwrap();
    assert_eq!((files(&state), written()), before);

    // One where the folder for a later version's file would be made. The look record, which like the roster names the
    // folder that the files are named after, has not been moved by then: it could not go back.
    let in_the_way = aside_to.join("group-timers");
    fs::remove_dir(&in_the_way).unwrap();
    write(&in_the_way, "in the way");
    access(
        &state.join("group-states"),
        &["+a", "everyone deny add_file"],
    );
    fails_with("无法移动 ");
    access(&state.join("group-states"), &["-N"]);
    fs::remove_file(&in_the_way).unwrap();
    assert_eq!((files(&state), written()), before);

    // The file cannot be replaced, which is the last step.
    access(&workspace_file, &["+a", "everyone deny delete"]);
    fails_with("无法写入 ");
    assert_eq!((files(&state), written()), before);

    // Nor can the board go back then: what can is back, the failure says where the board is, and the dispatcher goes with
    // the rest when it is removed again.
    access(
        &state.join("group-boards"),
        &["+a", "everyone deny add_file"],
    );
    let error = fails_with("无法写入 ");
    let where_it_is = format!("；有文件没能放回原处，它们在 {}", aside_to.display());
    assert!(error.ends_with(&where_it_is), "{error}");
    access(&workspace_file, &["-N"]);
    let (boards, others): (BTreeMap<_, _>, _) = before
        .0
        .into_iter()
        .partition(|(name, _)| name.starts_with("group-boards/"));
    let mut expected = aside(boards, &folder, "atlas.dispatcher");
    expected.extend(others);
    assert_eq!(files(&state), expected);
    assert_eq!(held(&test), json!([["atlas"], ["dispatcher"], []]));

    assert_eq!(removed(), Ok(()));
    assert_eq!(held(&test), json!([[], [], []]));
    let mut left = files(&state);
    left.remove("workspace.json");
    assert_eq!(left, aside(own, &folder, "atlas.dispatcher"));
}
