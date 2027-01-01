//! The folder a session was started in, with its symbolic links resolved, also once it is gone.

use std::fs;
use std::os::unix::fs::symlink;

use session_workspace::folder::resolved;

// session-workspace.md, "A dispatcher's roster"; session-workspace-removal.md, the failure-mode row "The session's folder is
// gone"
#[test]
fn a_folder_is_resolved_through_its_links_as_far_as_the_way_to_it_is_there() {
    let dir = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(dir.path()).unwrap();
    fs::create_dir_all(root.join("volume/atlas")).unwrap();
    symlink(root.join("volume"), root.join("code")).unwrap();
    symlink("code/atlas", root.join("project")).unwrap();
    symlink("../volume/./atlas/fix", root.join("volume/fix")).unwrap();
    symlink(root.join("round"), root.join("about")).unwrap();
    symlink(root.join("about"), root.join("round")).unwrap();
    let all = |folders: [&str; 4]| folders.map(|folder| resolved(&root.join(folder)));
    let folders = ["code/atlas", "project", "project/fix", "code/fix"];
    let expected = ["atlas", "atlas", "atlas/fix", "atlas/fix"];
    let expected = expected.map(|folder| root.join("volume").join(folder));

    assert_eq!(all(folders), expected);
    fs::remove_dir(root.join("volume/atlas")).unwrap();
    assert_eq!(all(folders), expected);

    // Links that lead to each other.
    assert!(resolved(&root.join("about/atlas")).ends_with("atlas"));
}
