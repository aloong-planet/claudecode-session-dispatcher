//! The worker settings file, `~/.claude-session-pool/worker-settings.json`, as the app reads and writes it
//! (docs/specs/claude-session-pool.md, "Worker settings file"; session-workspace::US-004).
//!
//! The file the app writes is read by the plugin's server in the end-to-end suite (desktop/e2e/session-workspace.e2e.ts).
//!
//! Gaps:
//! - A save whose last rename fails, after the new file was written beside it, is not driven: a folder that refuses
//!   the rename refuses the write before it.
//! - The save into a folder the app cannot write assumes a run that is not root.
//! - A folder standing at the file's path is renamed aside, not linked, so for a moment no file is there; no test
//!   reads during that moment.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Barrier;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use session_workspace::worker_settings::{Problem, Read, WorkerSettings, WorkerSettingsFile};

/// 2026-12-05 08:15:30 UTC.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_796_458_530)
}

fn settings(model: &str, effort: &str, permission_mode: &str) -> WorkerSettings {
    WorkerSettings {
        model: model.into(),
        effort: effort.into(),
        permission_mode: permission_mode.into(),
    }
}

fn write(state: &Path, bytes: impl AsRef<[u8]>) {
    fs::create_dir_all(state).unwrap();
    fs::write(state.join("worker-settings.json"), bytes).unwrap();
}

fn names(state: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(state)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

// claude-session-pool::REQ-009/AC-01; session-workspace::US-004/AC-02
#[test]
fn without_a_file_the_settings_are_missing() {
    let state = tempfile::tempdir().unwrap();
    assert_eq!(WorkerSettingsFile::new(state.path()).read(), Read::Missing);
}

// session-workspace::US-004/AC-02
#[test]
fn a_file_in_its_form_gives_its_values() {
    let state = tempfile::tempdir().unwrap();
    write(
        state.path(),
        r#"{"version":1,"model":"claude-sonnet-4-5[1m]","effort":"xhigh","permissionMode":"plan"}"#,
    );
    assert_eq!(
        WorkerSettingsFile::new(state.path()).read(),
        Read::Usable {
            values: settings("claude-sonnet-4-5[1m]", "xhigh", "plan")
        }
    );
}

// claude-session-pool::REQ-009/AC-02; session-workspace::US-004/AC-07
#[test]
fn a_file_the_server_refuses_is_unusable_for_the_first_reason_the_server_finds() {
    let unusable = |problem| Read::Unusable { problem };
    let not_allowed = |key, value: &str| {
        unusable(Problem::NotAllowed {
            key,
            value: value.into(),
        })
    };
    let cases: [(&str, Vec<u8>, Read); 14] = [
        ("not JSON", b"{".to_vec(), unusable(Problem::NotJson)),
        ("an array", b"[]".to_vec(), unusable(Problem::NotObject)),
        ("version 2", br#"{"version":2,"model":"opus","effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::Version)),
        ("no version", br#"{"model":"opus","effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::Version)),
        ("the version as a text", br#"{"version":"1","model":"opus","effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::Version)),
        // The first of model, effort and permissionMode is named, for each reason.
        ("nothing but the version", br#"{"version":1}"#.to_vec(), unusable(Problem::NotText { key: "model" })),
        ("a model, and no effort or permission mode", br#"{"version":1,"model":"opus"}"#.to_vec(), unusable(Problem::NotText { key: "effort" })),
        // Every value is checked to be a text before any is checked to be allowed.
        ("a number for the effort, and a model not allowed", br#"{"version":1,"model":"x y","effort":5,"permissionMode":"auto"}"#.to_vec(), unusable(Problem::NotText { key: "effort" })),
        ("a model with a space, and an effort and a permission mode not allowed", br#"{"version":1,"model":"bad model","effort":"huge","permissionMode":"bypassPermissions"}"#.to_vec(), not_allowed("model", "bad model")),
        ("an effort and a permission mode not allowed", br#"{"version":1,"model":"opus","effort":"huge","permissionMode":"bypassPermissions"}"#.to_vec(), not_allowed("effort", "huge")),
        ("bypassPermissions", br#"{"version":1,"model":"opus","effort":"auto","permissionMode":"bypassPermissions"}"#.to_vec(), not_allowed("permissionMode", "bypassPermissions")),
        // The server decodes the file replacing such a byte, which no model allows.
        ("a byte that is not UTF-8 in the model", b"{\"version\":1,\"model\":\"op\xffus\",\"effort\":\"auto\",\"permissionMode\":\"auto\"}".to_vec(), not_allowed("model", "op\u{fffd}us")),
        ("a model of 129 characters", format!(r#"{{"version":1,"model":"{}","effort":"auto","permissionMode":"auto"}}"#, "a".repeat(129)).into_bytes(), not_allowed("model", &"a".repeat(129))),
        ("a model with a character the pattern leaves out", br#"{"version":1,"model":"opus;x","effort":"auto","permissionMode":"auto"}"#.to_vec(), not_allowed("model", "opus;x")),
    ];
    for (name, bytes, expected) in cases {
        let state = tempfile::tempdir().unwrap();
        write(state.path(), bytes);
        assert_eq!(
            WorkerSettingsFile::new(state.path()).read(),
            expected,
            "{name}"
        );
    }
}

// claude-session-pool::CON-003/AC-02; session-workspace::US-004/AC-09; session-workspace::US-004/AC-07
#[test]
fn a_model_of_the_widened_pattern_is_usable_up_to_128_characters() {
    for model in [
        "magpie/claude-sonnet-4.5:beta@2+x",
        "a".repeat(128).as_str(),
    ] {
        let state = tempfile::tempdir().unwrap();
        write(
            state.path(),
            format!(r#"{{"version":1,"model":"{model}","effort":"auto","permissionMode":"auto"}}"#),
        );
        assert_eq!(
            WorkerSettingsFile::new(state.path()).read(),
            Read::Usable {
                values: settings(model, "auto", "auto")
            },
            "{model}"
        );
    }
}

// claude-session-pool::CON-003/AC-07, claude-session-pool::CON-003/AC-03; session-workspace::US-004/AC-04, AC-05
#[test]
fn every_effort_and_permission_mode_the_server_allows_is_usable() {
    let efforts = ["auto", "low", "medium", "high", "xhigh", "max"];
    let permission_modes = ["auto", "acceptEdits", "default", "plan", "dontAsk"];
    for effort in efforts {
        for permission_mode in permission_modes {
            let state = tempfile::tempdir().unwrap();
            write(
                state.path(),
                format!(
                    r#"{{"version":1,"model":"opus","effort":"{effort}","permissionMode":"{permission_mode}"}}"#
                ),
            );
            assert_eq!(
                WorkerSettingsFile::new(state.path()).read(),
                Read::Usable {
                    values: settings("opus", effort, permission_mode)
                },
                "{effort} {permission_mode}"
            );
        }
    }
}

// claude-session-pool::REQ-009/AC-02 (the server compares JSON numbers)
#[test]
fn a_version_written_as_one_point_zero_is_version_one() {
    let state = tempfile::tempdir().unwrap();
    write(
        state.path(),
        format!(
            r#"{{"version":1.0,"model":"{}","effort":"max","permissionMode":"dontAsk"}}"#,
            "a".repeat(64)
        ),
    );
    assert_eq!(
        WorkerSettingsFile::new(state.path()).read(),
        Read::Usable {
            values: settings(&"a".repeat(64), "max", "dontAsk")
        }
    );
}

// session-workspace::US-004/AC-07 (无法读取（<text>）)
#[test]
fn a_file_that_cannot_be_read_is_unusable_with_the_errors_own_text() {
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("worker-settings.json")).unwrap();
    assert_eq!(
        WorkerSettingsFile::new(state.path()).read(),
        Read::Unusable {
            problem: Problem::Unreadable {
                text: "Is a directory (os error 21)".into()
            }
        }
    );
}

// session-workspace::US-004/AC-06; docs/specs/claude-session-pool.md, "Worker settings file"
#[test]
fn a_save_without_a_file_or_its_folder_writes_the_file_in_its_form() {
    let home = tempfile::tempdir().unwrap();
    let state = home.path().join(".claude-session-pool");
    let file = WorkerSettingsFile::new(&state);
    assert_eq!(
        file.save(&settings("sonnet", "max", "acceptEdits"), now()),
        Ok(None)
    );
    // The form tests/claude-session-pool.test.ts gives its worker settings files.
    assert_eq!(
        fs::read_to_string(state.join("worker-settings.json")).unwrap(),
        "{\n  \"version\": 1,\n  \"model\": \"sonnet\",\n  \"effort\": \"max\",\n  \"permissionMode\": \"acceptEdits\"\n}\n"
    );
    assert_eq!(names(&state), ["worker-settings.json"]);
    assert_eq!(
        file.read(),
        Read::Usable {
            values: settings("sonnet", "max", "acceptEdits")
        }
    );
}

// session-workspace::US-004/AC-06
#[test]
fn a_save_over_a_usable_file_replaces_it_and_leaves_nothing_beside_it() {
    let state = tempfile::tempdir().unwrap();
    write(
        state.path(),
        r#"{"version":1,"model":"opus","effort":"auto","permissionMode":"auto"}"#,
    );
    let file = WorkerSettingsFile::new(state.path());
    assert_eq!(
        file.save(&settings("haiku", "low", "default"), now()),
        Ok(None)
    );
    assert_eq!(names(state.path()), ["worker-settings.json"]);
    assert_eq!(
        file.read(),
        Read::Usable {
            values: settings("haiku", "low", "default")
        }
    );
}

// session-workspace::US-004/AC-07
#[test]
fn a_save_over_an_unusable_file_renames_it_aside_and_names_it() {
    let state = tempfile::tempdir().unwrap();
    let old = r#"{"version":1,"model":"opus","effort":"huge","permissionMode":"auto"}"#;
    write(state.path(), old);
    let file = WorkerSettingsFile::new(state.path());
    assert_eq!(
        file.save(&settings("sonnet", "max", "acceptEdits"), now()),
        Ok(Some(
            "worker-settings.json.unreadable-20261205T081530Z".into()
        ))
    );
    assert_eq!(
        names(state.path()),
        [
            "worker-settings.json",
            "worker-settings.json.unreadable-20261205T081530Z"
        ]
    );
    assert_eq!(
        fs::read_to_string(
            state
                .path()
                .join("worker-settings.json.unreadable-20261205T081530Z")
        )
        .unwrap(),
        old
    );
    assert_eq!(
        file.read(),
        Read::Usable {
            values: settings("sonnet", "max", "acceptEdits")
        }
    );
}

// The failure-mode row "The server opens a worker session while the app saves the worker settings file"
#[test]
fn a_reader_during_saves_finds_the_old_file_or_the_new_one_whole() {
    let new = settings("sonnet", "max", "default");
    for old in [
        r#"{"version":1,"model":"opus","effort":"auto","permissionMode":"plan"}"#,
        r#"{"version":1,"model":"opus","effort":"huge","permissionMode":"auto"}"#,
    ] {
        let state = tempfile::tempdir().unwrap();
        write(state.path(), old);
        let file = WorkerSettingsFile::new(state.path());
        let before = file.read();
        let after = Read::Usable {
            values: new.clone(),
        };
        let (start, stop) = (Barrier::new(2), AtomicBool::new(false));
        let (reads, strays) = std::thread::scope(|scope| {
            let reader = scope.spawn(|| {
                let (mut reads, mut strays) = (0, Vec::new());
                start.wait();
                while !stop.load(Ordering::Relaxed) {
                    let read = file.read();
                    if read != before && read != after {
                        strays.push(read);
                    }
                    reads += 1;
                }
                (reads, strays)
            });
            start.wait();
            for i in 0..1000 {
                // The old file is put back whole, as a save puts its file, so that the reader sees only what saves do.
                let back = state.path().join("old.partial");
                fs::write(&back, old).unwrap();
                fs::rename(&back, state.path().join("worker-settings.json")).unwrap();
                file.save(&new, now() + Duration::from_secs(i)).unwrap();
            }
            stop.store(true, Ordering::Relaxed);
            reader.join().unwrap()
        });
        assert!(reads > 0, "{old}");
        assert_eq!(
            strays.len(),
            0,
            "{old}: {reads} reads, the first strays {:?}",
            &strays[..strays.len().min(3)]
        );
    }
}

// session-workspace::US-004/AC-07 (a file that cannot be read)
#[test]
fn a_save_over_a_folder_at_the_files_path_renames_it_aside() {
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("worker-settings.json")).unwrap();
    fs::write(
        state.path().join("worker-settings.json").join("inside"),
        "kept",
    )
    .unwrap();
    let file = WorkerSettingsFile::new(state.path());
    assert_eq!(
        file.save(&settings("sonnet", "max", "acceptEdits"), now()),
        Ok(Some(
            "worker-settings.json.unreadable-20261205T081530Z".into()
        ))
    );
    assert_eq!(
        fs::read_to_string(
            state
                .path()
                .join("worker-settings.json.unreadable-20261205T081530Z")
                .join("inside")
        )
        .unwrap(),
        "kept"
    );
    assert_eq!(
        file.read(),
        Read::Usable {
            values: settings("sonnet", "max", "acceptEdits")
        }
    );
}

// session-workspace::US-004/AC-08
#[test]
fn a_save_that_fails_leaves_the_file_with_its_name_and_content() {
    for old in [
        r#"{"version":1,"model":"opus","effort":"auto","permissionMode":"auto"}"#,
        r#"{"version":1,"model":"opus","effort":"huge","permissionMode":"auto"}"#,
    ] {
        let state = tempfile::tempdir().unwrap();
        write(state.path(), old);
        fs::set_permissions(state.path(), fs::Permissions::from_mode(0o555)).unwrap();
        let saved = WorkerSettingsFile::new(state.path())
            .save(&settings("sonnet", "max", "acceptEdits"), now());
        let after = (
            names(state.path()),
            fs::read_to_string(state.path().join("worker-settings.json")),
        );
        fs::set_permissions(state.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            saved,
            Err("Permission denied (os error 13)".into()),
            "{old}"
        );
        assert_eq!(after.0, ["worker-settings.json"], "{old}");
        assert_eq!(after.1.unwrap(), old);
    }
}

// session-workspace::US-004/AC-07, AC-08: what was renamed aside in the same second is not written over.
#[test]
fn a_save_over_an_unusable_file_whose_new_name_is_taken_fails_and_leaves_both() {
    let aside = "worker-settings.json.unreadable-20261205T081530Z";
    // The file at the path and what holds the new name: a file and a file, or a folder and a folder with a file in it.
    for (folders, error) in [
        (false, "File exists (os error 17)"),
        (true, "Directory not empty (os error 66)"),
    ] {
        let state = tempfile::tempdir().unwrap();
        let (path, taken) = (
            state.path().join("worker-settings.json"),
            state.path().join(aside),
        );
        let old = r#"{"version":1,"model":"opus","effort":"huge","permissionMode":"auto"}"#;
        let (old_file, taken_file) = if folders {
            fs::create_dir(&path).unwrap();
            fs::create_dir(&taken).unwrap();
            (path.join("inside"), taken.join("inside"))
        } else {
            (path.clone(), taken.clone())
        };
        fs::write(&old_file, old).unwrap();
        fs::write(&taken_file, "set aside before").unwrap();
        assert_eq!(
            WorkerSettingsFile::new(state.path())
                .save(&settings("sonnet", "max", "acceptEdits"), now()),
            Err(error.into())
        );
        assert_eq!(
            names(state.path()),
            ["worker-settings.json", aside],
            "{error}"
        );
        assert_eq!(fs::read_to_string(&old_file).unwrap(), old, "{error}");
        assert_eq!(
            fs::read_to_string(&taken_file).unwrap(),
            "set aside before",
            "{error}"
        );
    }
}

// docs/specs/claude-session-pool.md, "Worker settings file" (values claude-session-pool::CON-003 allows)
#[test]
fn a_save_of_values_the_server_would_refuse_writes_nothing() {
    for values in [
        settings("bad model", "auto", "auto"),
        settings("opus", "huge", "auto"),
        settings("opus", "auto", "bypassPermissions"),
    ] {
        let state = tempfile::tempdir().unwrap();
        assert!(
            WorkerSettingsFile::new(state.path())
                .save(&values, now())
                .is_err(),
            "{values:?}"
        );
        assert_eq!(names(state.path()), Vec::<String>::new(), "{values:?}");
    }
}
