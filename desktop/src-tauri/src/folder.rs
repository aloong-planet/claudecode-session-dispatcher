//! The folder a session was started in, by which Claude Code, the plugin and the app name its files: with its symbolic
//! links resolved (docs/specs/session-workspace.md, "A dispatcher's roster"; docs/specs/session-workspace-idle-stop.md,
//! "Conversation record"). The keeper, which marks the sessions it hibernates, resolves it in the same way
//! (src/folder.ts), and both are tested on the cases of tests/fixtures/folders.json.

use std::ffi::OsString;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// How many links that lead nowhere are followed, so that links that lead to one another come to an end.
const LINKS: u32 = 40;

/// `folder` with its symbolic links resolved. The folder of an ended session may be gone, or on a disk that is not
/// there: what is left of the way to it is resolved, so that it is still the folder its files are named after.
pub fn resolved(folder: &Path) -> PathBuf {
    if let Ok(resolved) = fs::canonicalize(folder) {
        return resolved;
    }
    let mut resolved = PathBuf::new();
    let mut ahead = parts(folder);
    let mut links = 0;
    while let Some(part) = ahead.pop() {
        if part == ".." {
            resolved.pop();
            continue;
        }
        let path = resolved.join(part);
        if let Ok(there) = fs::canonicalize(&path) {
            resolved = there;
        } else if let Ok(target) = fs::read_link(&path)
            && links < LINKS
        {
            links += 1;
            ahead.extend(parts(&target));
        } else {
            resolved = path;
        }
    }
    resolved
}

/// The parts of `path`, the first one last. An absolute path's first part, `/`, takes the place of what it is joined to.
fn parts(path: &Path) -> Vec<OsString> {
    path.components()
        .rev()
        .filter(|part| *part != Component::CurDir)
        .map(|part| part.as_os_str().to_owned())
        .collect()
}
