//! The worker settings file, `~/.claude-session-pool/worker-settings.json`, as the app reads and writes it
//! (docs/specs/claude-session-pool.md, "Worker settings file"; session-workspace::US-004).
//!
//! The file the app writes is read by the plugin's server in the end-to-end suite (desktop/e2e/session-workspace.e2e.ts).
//!
//! Gap: a save whose rename fails after the file was written beside it is not driven; a folder that refuses the rename
//! refuses the write before it. The save into a folder the app cannot write assumes a run that is not root.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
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
    let cases: [(&str, Vec<u8>, Read); 12] = [
        ("not JSON", b"{".to_vec(), unusable(Problem::NotJson)),
        ("an array", b"[]".to_vec(), unusable(Problem::NotObject)),
        ("version 2", br#"{"version":2,"model":"opus","effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::Version)),
        ("no version", br#"{"model":"opus","effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::Version)),
        ("the version as a text", br#"{"version":"1","model":"opus","effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::Version)),
        ("no model", br#"{"version":1,"effort":"auto","permissionMode":"auto"}"#.to_vec(), unusable(Problem::NotText { key: "model" })),
        // Every value is checked to be a text before any is checked to be allowed.
        ("a number for the effort, and a model not allowed", br#"{"version":1,"model":"x y","effort":5,"permissionMode":"auto"}"#.to_vec(), unusable(Problem::NotText { key: "effort" })),
        ("a model with a space", br#"{"version":1,"model":"bad model","effort":"auto","permissionMode":"auto"}"#.to_vec(), not_allowed("model", "bad model")),
        ("an effort not allowed", br#"{"version":1,"model":"opus","effort":"huge","permissionMode":"auto"}"#.to_vec(), not_allowed("effort", "huge")),
        ("bypassPermissions", br#"{"version":1,"model":"opus","effort":"auto","permissionMode":"bypassPermissions"}"#.to_vec(), not_allowed("permissionMode", "bypassPermissions")),
        // The server decodes the file replacing such a byte, which no model allows.
        ("a byte that is not UTF-8 in the model", b"{\"version\":1,\"model\":\"op\xffus\",\"effort\":\"auto\",\"permissionMode\":\"auto\"}".to_vec(), not_allowed("model", "op\u{fffd}us")),
        ("a model of 65 characters", format!(r#"{{"version":1,"model":"{}","effort":"auto","permissionMode":"auto"}}"#, "a".repeat(65)).into_bytes(), not_allowed("model", &"a".repeat(65))),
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

// session-workspace::US-004/AC-06; the failure-mode row "The server opens a worker session while the app saves the
// worker settings file"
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
