//! The folder a session was started in, with its symbolic links resolved, also once it is gone.

use std::fs;
use std::os::unix::fs::symlink;

use serde::Deserialize;
use session_workspace::folder::resolved;

#[derive(Deserialize)]
struct Folders {
    /// The folder that is there first and gone then.
    folder: String,
    links: Vec<Link>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Link {
    at: String,
    to: String,
}

#[derive(Deserialize)]
struct Case {
    what: String,
    folder: String,
    there: String,
    gone: String,
}

// session-workspace.md, "A dispatcher's roster"; session-workspace-removal.md, the failure-mode row "The session's folder is
// gone": the cases the keeper's resolution is tested on in tests/session-workspace-idle-stop.test.ts.
#[test]
fn a_folder_is_resolved_as_the_keeper_resolves_it_also_once_it_is_gone() {
    let folders: Folders =
        serde_json::from_str(include_str!("../../../tests/fixtures/folders.json")).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(dir.path()).unwrap();
    fs::create_dir_all(root.join(&folders.folder)).unwrap();
    for Link { at, to } in &folders.links {
        match to.strip_prefix('/') {
            Some(below) => symlink(root.join(below), root.join(at)).unwrap(),
            None => symlink(to, root.join(at)).unwrap(),
        }
    }
    let gives = |of: fn(&Case) -> &String, when: &str| {
        for case in &folders.cases {
            let given = resolved(&root.join(&case.folder));
            assert_eq!(given, root.join(of(case)), "{}, {when}", case.what);
        }
    };

    gives(|case| &case.there, "while it is there");
    fs::remove_dir(root.join(&folders.folder)).unwrap();
    gives(|case| &case.gone, "once it is gone");
}
