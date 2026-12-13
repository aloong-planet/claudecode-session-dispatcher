//! The settings card's two files as the app reads and saves them: the hibernation settings file,
//! `~/.claude-session-pool/session-settings.json` (docs/specs/session-workspace-idle-stop.md, "Hibernation settings
//! file"), and its one save together with the worker settings file (worker-settings::US-004/AC-06, AC-08).
//!
//! The files the app writes are read by the plugin's own readers in the end-to-end suite
//! (desktop/e2e/session-workspace.e2e.ts).
//!
//! Gaps:
//! - A save whose last rename of the hibernation settings file fails after the worker settings file was replaced is
//!   driven by a name already taken for the unusable file aside, not by a last rename that fails: a folder that refuses
//!   the rename refuses the writes before it.
//! - The failures to write into a folder assume a run that is not root.

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use session_workspace::hibernation_settings::{HibernationSettingsFile, Problem, Read, judge};
use session_workspace::settings::{SaveFailure, Saved, save};
use session_workspace::worker_settings::{Read as WorkerRead, WorkerSettings, WorkerSettingsFile};

/// 2026-12-05 08:15:30 UTC.
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_796_458_530)
}

const STAMP: &str = "20261205T081530Z";

fn sonnet() -> WorkerSettings {
    WorkerSettings {
        model: "sonnet".into(),
        effort: "xhigh".into(),
        permission_mode: "plan".into(),
    }
}

fn names(state: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(state)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

fn text(path: impl AsRef<Path>) -> String {
    fs::read_to_string(path).unwrap()
}

#[derive(Deserialize)]
struct Forms {
    cases: Vec<Form>,
}

#[derive(Deserialize)]
struct Form {
    what: String,
    text: String,
    #[serde(default, deserialize_with = "present")]
    hours: Option<Option<u32>>,
    problem: Option<String>,
}

/// A field given as `null` is `Some(None)`, unlike one left out.
fn present<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<Option<u32>>, D::Error> {
    Option::<u32>::deserialize(from).map(Some)
}

// session-workspace-idle-stop::US-003/AC-01, session-workspace-idle-stop::US-003/AC-03: the texts the plugin's
// readHibernationSettings is tested against in tests/session-workspace-idle-stop.test.ts.
#[test]
fn a_hibernation_settings_file_is_judged_as_the_keeper_judges_it() {
    let forms: Forms = serde_json::from_str(include_str!(
        "../../../tests/fixtures/hibernation-settings.json"
    ))
    .unwrap();
    assert!(!forms.cases.is_empty());
    for form in forms.cases {
        let expected = match (form.hours, form.problem.as_deref()) {
            (Some(hours), None) => Ok(hours),
            (None, Some("not json")) => Err(Problem::NotJson),
            (None, Some("not an object")) => Err(Problem::NotObject),
            (None, Some("version")) => Err(Problem::Version),
            (None, Some("hours")) => Err(Problem::Hours),
            other => panic!("{}: no expectation {other:?}", form.what),
        };
        assert_eq!(judge(&form.text), expected, "{}", form.what);
    }
}

// session-workspace-idle-stop::US-003/AC-01, session-workspace-idle-stop::US-003/AC-03
#[test]
fn the_hibernation_settings_file_is_missing_usable_or_unusable_naming_why() {
    let state = tempfile::tempdir().unwrap();
    let file = HibernationSettingsFile::new(state.path());
    assert_eq!(file.read(), Read::Missing);

    fs::write(
        state.path().join("session-settings.json"),
        r#"{"version":1,"hibernateAfterHours":null}"#,
    )
    .unwrap();
    assert_eq!(file.read(), Read::Usable { hours: None });

    fs::write(
        state.path().join("session-settings.json"),
        r#"{"version":1,"hibernateAfterHours":3}"#,
    )
    .unwrap();
    assert_eq!(
        file.read(),
        Read::Unusable {
            problem: Problem::Hours
        }
    );

    fs::remove_file(state.path().join("session-settings.json")).unwrap();
    fs::create_dir(state.path().join("session-settings.json")).unwrap();
    let Read::Unusable {
        problem: Problem::Unreadable { text },
    } = file.read()
    else {
        panic!("a folder in the file's place is unreadable");
    };
    assert!(text.contains("Is a directory"), "{text}");
}

// worker-settings::US-004/AC-06
#[test]
fn one_save_writes_both_files_in_their_forms() {
    for hours in [Some(1), Some(2), Some(4), Some(8), None] {
        let state = tempfile::tempdir().unwrap();
        let worker = WorkerSettingsFile::new(state.path());
        let hibernation = HibernationSettingsFile::new(state.path());

        let saved = save(&worker, &hibernation, &sonnet(), hours, now());

        assert_eq!(
            saved,
            Ok(Saved {
                worker_renamed_to: None,
                hibernation_renamed_to: None
            })
        );
        assert_eq!(worker.read(), WorkerRead::Usable { values: sonnet() });
        assert_eq!(hibernation.read(), Read::Usable { hours });
        let written: serde_json::Value =
            serde_json::from_str(&text(state.path().join("session-settings.json"))).unwrap();
        assert_eq!(
            written,
            serde_json::json!({ "version": 1, "hibernateAfterHours": hours })
        );
        assert_eq!(
            names(state.path()),
            ["session-settings.json", "worker-settings.json"]
        );
    }
}

// worker-settings::US-004/AC-07, session-workspace-idle-stop::US-003/AC-03
#[test]
fn a_save_renames_each_unusable_file_aside_and_writes_in_its_place() {
    let state = tempfile::tempdir().unwrap();
    fs::write(state.path().join("worker-settings.json"), "{").unwrap();
    fs::write(
        state.path().join("session-settings.json"),
        r#"{"version":2}"#,
    )
    .unwrap();
    let worker = WorkerSettingsFile::new(state.path());
    let hibernation = HibernationSettingsFile::new(state.path());

    let saved = save(&worker, &hibernation, &sonnet(), Some(4), now());

    assert_eq!(
        saved,
        Ok(Saved {
            worker_renamed_to: Some(format!("worker-settings.json.unreadable-{STAMP}")),
            hibernation_renamed_to: Some(format!("session-settings.json.unreadable-{STAMP}")),
        })
    );
    assert_eq!(hibernation.read(), Read::Usable { hours: Some(4) });
    assert_eq!(worker.read(), WorkerRead::Usable { values: sonnet() });
    assert_eq!(
        text(
            state
                .path()
                .join(format!("worker-settings.json.unreadable-{STAMP}"))
        ),
        "{"
    );
    assert_eq!(
        text(
            state
                .path()
                .join(format!("session-settings.json.unreadable-{STAMP}"))
        ),
        r#"{"version":2}"#
    );
}

/// A state folder with both files as the card found them: a usable worker settings file and an unusable hibernation
/// settings file.
fn as_found() -> (
    tempfile::TempDir,
    WorkerSettingsFile,
    HibernationSettingsFile,
) {
    let state = tempfile::tempdir().unwrap();
    fs::write(
        state.path().join("worker-settings.json"),
        r#"{"version":1,"model":"opus","effort":"auto","permissionMode":"auto"}"#,
    )
    .unwrap();
    fs::write(state.path().join("session-settings.json"), "{").unwrap();
    let worker = WorkerSettingsFile::new(state.path());
    let hibernation = HibernationSettingsFile::new(state.path());
    (state, worker, hibernation)
}

// worker-settings::US-004/AC-08
#[test]
fn a_save_that_cannot_write_one_file_names_it_and_leaves_both_as_they_were() {
    let partial = |name: &str| format!("{name}.{}.partial", std::process::id());
    // Each new text is written beside its file first; a folder in that place makes the write fail.
    for (blocked, failure) in [
        (partial("worker-settings.json"), "worker" as &str),
        (partial("session-settings.json"), "hibernation"),
        // The worker settings file is replaced first; an unusable one's name aside already taken fails it.
        (
            "worker-settings.json.unreadable-20261205T081530Z/x".into(),
            "worker",
        ),
    ] {
        let (state, worker, hibernation) = as_found();
        if blocked.starts_with("worker-settings.json.unreadable") {
            fs::write(state.path().join("worker-settings.json"), "[]").unwrap();
        }
        fs::create_dir_all(state.path().join(&blocked)).unwrap();
        let before: Vec<(String, Option<String>)> = names(state.path())
            .into_iter()
            .map(|name| {
                let content = fs::read_to_string(state.path().join(&name)).ok();
                (name, content)
            })
            .collect();

        let saved = save(&worker, &hibernation, &sonnet(), Some(8), now());

        match (failure, &saved) {
            ("worker", Err(SaveFailure::Worker { text }))
            | ("hibernation", Err(SaveFailure::Hibernation { text })) => {
                assert!(!text.is_empty(), "{blocked}");
            }
            _ => panic!("{blocked}: {saved:?}"),
        }
        let after: Vec<(String, Option<String>)> = names(state.path())
            .into_iter()
            .map(|name| {
                let content = fs::read_to_string(state.path().join(&name)).ok();
                (name, content)
            })
            .collect();
        assert_eq!(after, before, "{blocked}");
    }
}

// worker-settings::US-004/AC-08
#[test]
fn a_hibernation_settings_file_that_cannot_be_replaced_after_the_worker_settings_file_was_says_so()
{
    let (state, worker, hibernation) = as_found();
    // The unusable hibernation settings file's name aside is taken.
    fs::create_dir_all(
        state
            .path()
            .join(format!("session-settings.json.unreadable-{STAMP}"))
            .join("x"),
    )
    .unwrap();

    let saved = save(&worker, &hibernation, &sonnet(), Some(8), now());

    let Err(SaveFailure::HibernationAfterWorker { text }) = saved else {
        panic!("{saved:?}");
    };
    assert!(text.contains("exists"), "{text}");
    assert_eq!(worker.read(), WorkerRead::Usable { values: sonnet() });
    assert_eq!(text_of(&state, "session-settings.json"), "{");
    assert_eq!(
        names(state.path()),
        [
            "session-settings.json".to_string(),
            format!("session-settings.json.unreadable-{STAMP}"),
            "worker-settings.json".to_string()
        ]
    );
}

fn text_of(state: &tempfile::TempDir, name: &str) -> String {
    text(state.path().join(name))
}

// session-workspace-idle-stop::US-003/AC-01, session-workspace-idle-stop::US-003/AC-03, worker-settings::US-004/AC-08:
// the shapes the window's `HibernationFile` and `SaveFailure` (desktop/src/backend.ts) read.
#[test]
fn the_hibernation_settings_file_and_a_failed_save_reach_the_window_in_its_shapes() {
    let cases = [
        (
            serde_json::to_value(Read::Missing),
            serde_json::json!({ "state": "missing" }),
        ),
        (
            serde_json::to_value(Read::Usable { hours: Some(4) }),
            serde_json::json!({ "state": "usable", "hours": 4 }),
        ),
        (
            serde_json::to_value(Read::Usable { hours: None }),
            serde_json::json!({ "state": "usable", "hours": null }),
        ),
        (
            serde_json::to_value(Read::Unusable {
                problem: Problem::Unreadable {
                    text: "denied".into(),
                },
            }),
            serde_json::json!({ "state": "unusable", "problem": { "kind": "unreadable", "text": "denied" } }),
        ),
        (
            serde_json::to_value(Read::Unusable {
                problem: Problem::NotJson,
            }),
            serde_json::json!({ "state": "unusable", "problem": { "kind": "notJson" } }),
        ),
        (
            serde_json::to_value(Read::Unusable {
                problem: Problem::NotObject,
            }),
            serde_json::json!({ "state": "unusable", "problem": { "kind": "notObject" } }),
        ),
        (
            serde_json::to_value(Read::Unusable {
                problem: Problem::Version,
            }),
            serde_json::json!({ "state": "unusable", "problem": { "kind": "version" } }),
        ),
        (
            serde_json::to_value(Read::Unusable {
                problem: Problem::Hours,
            }),
            serde_json::json!({ "state": "unusable", "problem": { "kind": "hours" } }),
        ),
        (
            serde_json::to_value(SaveFailure::Worker { text: "a".into() }),
            serde_json::json!({ "kind": "worker", "text": "a" }),
        ),
        (
            serde_json::to_value(SaveFailure::Hibernation { text: "b".into() }),
            serde_json::json!({ "kind": "hibernation", "text": "b" }),
        ),
        (
            serde_json::to_value(SaveFailure::HibernationAfterWorker { text: "c".into() }),
            serde_json::json!({ "kind": "hibernationAfterWorker", "text": "c" }),
        ),
    ];
    for (shown, expected) in cases {
        assert_eq!(shown.unwrap(), expected);
    }
}
