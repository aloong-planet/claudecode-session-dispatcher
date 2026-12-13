//! Reading and removing the keeper's hibernation marks (docs/specs/session-workspace-idle-stop.md, "Hibernation mark").

use std::fs;

use serde::Deserialize;
use session_workspace::hibernation::{Mark, mark_path, parse_mark, read_mark, remove_mark};

#[derive(Deserialize)]
struct Forms {
    folder: String,
    name: String,
    cases: Vec<Form>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Form {
    what: String,
    text: String,
    mark: Option<Held>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Held {
    hibernated_at: String,
    after_hours: u32,
}

// The failure row "A hibernation mark cannot be read or is not in its form": the texts the plugin's parseHibernationMark
// is tested against in tests/session-workspace-idle-stop.test.ts.
#[test]
fn a_mark_is_read_as_the_plugin_reads_it_and_one_not_in_its_form_is_none() {
    let forms: Forms = serde_json::from_str(include_str!(
        "../../../tests/fixtures/hibernation-marks.json"
    ))
    .unwrap();
    assert!(!forms.cases.is_empty());
    for form in forms.cases {
        let expected = form.mark.map(|held| Mark {
            hibernated_at: held.hibernated_at,
            after_hours: held.after_hours,
        });
        assert_eq!(
            parse_mark(&form.text, &forms.folder, &forms.name),
            expected,
            "{}",
            form.what
        );
    }
}

#[test]
fn a_mark_is_found_under_its_folder_and_session_name_and_none_without_its_file_or_once_removed() {
    let state = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let resolved = fs::canonicalize(folder.path()).unwrap();
    let path = mark_path(state.path(), &resolved, "atlas.d1");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(
        &path,
        format!(
            "{{\"version\":1,\"name\":\"atlas.d1\",\"folder\":{:?},\"hibernatedAt\":\"2026-12-13T11:00:00.000Z\",\"afterHours\":2}}",
            resolved.to_str().unwrap()
        ),
    )
    .unwrap();

    assert_eq!(
        read_mark(state.path(), &resolved, "atlas.d1"),
        Some(Mark {
            hibernated_at: "2026-12-13T11:00:00.000Z".to_string(),
            after_hours: 2
        })
    );
    assert_eq!(read_mark(state.path(), &resolved, "atlas.d2"), None);
    // The folder as the session was started in it, its symbolic links resolved on removal.
    remove_mark(state.path(), folder.path(), "atlas.d1").unwrap();
    assert_eq!(read_mark(state.path(), &resolved, "atlas.d1"), None);
    assert_eq!(remove_mark(state.path(), folder.path(), "atlas.d1"), Ok(()));
}

#[test]
fn a_mark_that_cannot_be_read_is_none_and_one_that_cannot_be_removed_errs() {
    let state = tempfile::tempdir().unwrap();
    let made = tempfile::tempdir().unwrap();
    let folder = fs::canonicalize(made.path()).unwrap();
    // A folder in the mark file's place: reading it, or removing it as a file, fails.
    fs::create_dir_all(mark_path(state.path(), &folder, "atlas.d1")).unwrap();

    assert_eq!(read_mark(state.path(), &folder, "atlas.d1"), None);
    assert!(remove_mark(state.path(), &folder, "atlas.d1").is_err());
}
