//! The front-end error log (docs/specs/session-workspace-part-failures.md, the Implementation Decision "The front-end error log"):
//! the form of an entry, the folder made when it is missing, and the rename at the 1 MiB limit.
//!
//! That the window's errors reach the log through the app's command is checked in the end-to-end suite
//! (desktop/e2e/session-workspace.e2e.ts).

use std::fs;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use session_workspace::frontend_log::{FrontendError, FrontendLog, LIMIT, entry};
use session_workspace::workspace_file::utc_time;

fn at(millis: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(millis)
}

fn error(place: &str, components: Option<&str>) -> FrontendError {
    FrontendError {
        place: place.into(),
        name: "TypeError".into(),
        message: "undefined is not an object (evaluating 'file.state')".into(),
        stack: "SettingsCard@http://tauri.localhost/assets/index.js:41:3120\nrenderWithHooks@http://tauri.localhost/assets/index.js:8:210".into(),
        components: components.map(Into::into),
    }
}

#[test]
fn times_are_written_in_utc_to_the_millisecond() {
    assert_eq!(utc_time(at(0)), "1970-01-01T00:00:00.000Z");
    // 2024-02-29T23:59:59.999Z, a leap day: 19782 days and 86399.999 s after the epoch.
    assert_eq!(
        utc_time(at(19_782 * 86_400_000 + 86_399_999)),
        "2024-02-29T23:59:59.999Z"
    );
    // 2026-12-09T03:04:05.006Z: 20796 days after the epoch.
    assert_eq!(
        utc_time(at(20_796 * 86_400_000 + 11_045_006)),
        "2026-12-09T03:04:05.006Z"
    );
}

#[test]
fn an_entry_holds_the_time_the_part_the_error_its_stack_and_the_components() {
    let time = at(20_796 * 86_400_000 + 11_045_006);
    assert_eq!(
        entry(
            time,
            &error("settings", Some("\n    in SettingsCard\n    in Part"))
        ),
        "2026-12-09T03:04:05.006Z settings\n\
         TypeError: undefined is not an object (evaluating 'file.state')\n\
         SettingsCard@http://tauri.localhost/assets/index.js:41:3120\n\
         renderWithHooks@http://tauri.localhost/assets/index.js:8:210\n\
         Components:\n    in SettingsCard\n    in Part\n\n"
    );
    // An error no part caught has no components.
    assert_eq!(
        entry(time, &error("window", None)),
        "2026-12-09T03:04:05.006Z window\n\
         TypeError: undefined is not an object (evaluating 'file.state')\n\
         SettingsCard@http://tauri.localhost/assets/index.js:41:3120\n\
         renderWithHooks@http://tauri.localhost/assets/index.js:8:210\n\n"
    );
    // A promise rejected with a text, as the app's commands reject: no name and no stack.
    let rejected = FrontendError {
        place: "window".into(),
        name: String::new(),
        message: "the workspace could not be listed".into(),
        stack: String::new(),
        components: None,
    };
    assert_eq!(
        entry(time, &rejected),
        "2026-12-09T03:04:05.006Z window\nthe workspace could not be listed\n\n"
    );
}

#[test]
fn a_missing_folder_is_made_and_entries_are_appended() {
    let home = tempfile::tempdir().unwrap();
    let folder = home
        .path()
        .join("Library/Logs/io.github.aloong-planet.session-dispatcher");
    let log = FrontendLog::new(folder.clone());
    log.append("first\n\n").unwrap();
    log.append("second\n\n").unwrap();
    assert_eq!(
        fs::read_to_string(folder.join("frontend.log")).unwrap(),
        "first\n\nsecond\n\n"
    );
}

#[test]
fn the_file_is_renamed_before_the_entry_that_would_pass_the_limit_replacing_an_earlier_one() {
    let folder = tempfile::tempdir().unwrap();
    let log = FrontendLog::new(folder.path().to_path_buf());
    let path = folder.path().join("frontend.log");
    let earlier = folder.path().join("frontend.log.1");
    fs::write(&earlier, "an earlier file").unwrap();
    assert_eq!(LIMIT, 1_048_576);

    // An entry that brings the file to the limit exactly goes into it.
    fs::write(&path, "a".repeat(1_048_576 - 10)).unwrap();
    log.append("0123456789").unwrap();
    assert_eq!(fs::metadata(&path).unwrap().len(), 1_048_576);
    assert_eq!(fs::read_to_string(&earlier).unwrap(), "an earlier file");

    // One that would pass it is written to a new file, after the full one has taken the earlier one's place.
    log.append("x").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "x");
    let renamed = fs::read_to_string(&earlier).unwrap();
    assert_eq!(renamed.len(), 1_048_576);
    assert!(renamed.ends_with("0123456789"));
}

#[test]
fn an_error_thrown_again_and_again_keeps_both_files_within_the_limit() {
    let folder = tempfile::tempdir().unwrap();
    let log = FrontendLog::new(folder.path().to_path_buf());
    let one = entry(at(0), &error("sidebar", Some("\n    in Sidebar")));
    // More than three times the limit in all.
    let count = 3 * 1_048_576 / one.len() + 1;
    for _ in 0..count {
        log.append(&one).unwrap();
    }
    for name in ["frontend.log", "frontend.log.1"] {
        let size = fs::metadata(folder.path().join(name)).unwrap().len();
        assert!(size <= 1_048_576, "{name} holds {size} bytes");
        assert!(size > 0, "{name} is empty");
    }
}

#[test]
fn an_entry_larger_than_the_limit_is_cut_to_it() {
    let folder = tempfile::tempdir().unwrap();
    let log = FrontendLog::new(folder.path().to_path_buf());
    // A two-byte character across the cut: the file stays UTF-8.
    log.append(&format!("{}é and more", "s".repeat(1_048_575)))
        .unwrap();
    let written = fs::read_to_string(folder.path().join("frontend.log")).unwrap();
    assert_eq!(written, "s".repeat(1_048_575));
}

#[test]
fn a_log_that_cannot_be_written_answers_with_an_error() {
    let home = tempfile::tempdir().unwrap();
    // A file where the log's folder would be.
    let folder = home
        .path()
        .join("io.github.aloong-planet.session-dispatcher");
    fs::write(&folder, "not a folder").unwrap();
    assert!(
        FrontendLog::new(folder.clone())
            .append("entry\n\n")
            .is_err()
    );
    assert_eq!(fs::read_to_string(&folder).unwrap(), "not a folder");
}
