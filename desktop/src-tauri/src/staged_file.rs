//! Replacing a file whole, so that no reader of it ever finds half of one: the new text is first written beside the file,
//! and only then put in its place. The two steps are apart for those who take others between them: the settings card saves
//! two files the plugin reads together (worker-settings::US-004/AC-06), every new text being written beside its file
//! before any file is replaced, and a removal moves a dispatcher's files before the workspace file is replaced.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::workspace_file::utc_stamp;

/// The new text of a file, written beside it and not yet in its place. Dropping it removes what was written.
pub struct Staged {
    path: PathBuf,
    partial: PathBuf,
}

/// Writes `text` beside the file at `path`. A folder that cannot be written fails here, before the file is touched; the
/// error is the error's own text.
pub fn stage(path: &Path, text: &str) -> Result<Staged, String> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    let name = path
        .file_name()
        .ok_or("the file has no name")?
        .to_string_lossy();
    let staged = Staged {
        path: path.to_path_buf(),
        partial: path.with_file_name(format!("{name}.{}.partial", std::process::id())),
    };
    std::fs::write(&staged.partial, text).map_err(|error| error.to_string())?;
    Ok(staged)
}

impl Staged {
    /// Puts the new text in the file's place. A settings file the plugin cannot use (`unusable`) ends up renamed
    /// `<name>.unreadable-<now>` beside it, and that name is returned. A replace that fails errs with the error's own
    /// text and leaves the file, an unusable one included, with its name and content.
    pub fn commit(self, unusable: bool, now: SystemTime) -> Result<Option<String>, String> {
        // An unusable file gets its new name beside the old one while the old still holds the path: the plugin reads a
        // path with no file as its defaults, which the owner's unusable file does not allow. A folder cannot be given a
        // second name, so it is renamed, and for a moment no file is there. A file already holding the new name fails
        // the save; it is not written over.
        let aside = if unusable {
            let name = format!(
                "{}.unreadable-{}",
                self.path.file_name().unwrap_or_default().to_string_lossy(),
                utc_stamp(now)
            );
            let to = self.path.with_file_name(&name);
            let linked = !std::fs::symlink_metadata(&self.path).is_ok_and(|found| found.is_dir());
            let named = if linked {
                std::fs::hard_link(&self.path, &to)
            } else {
                std::fs::rename(&self.path, &to)
            };
            named.map_err(|error| error.to_string())?;
            Some((name, linked))
        } else {
            None
        };
        if let Err(error) = std::fs::rename(&self.partial, &self.path) {
            match &aside {
                Some((name, true)) => {
                    let _ = std::fs::remove_file(self.path.with_file_name(name));
                }
                Some((name, false)) => {
                    let _ = std::fs::rename(self.path.with_file_name(name), &self.path);
                }
                None => {}
            }
            return Err(error.to_string());
        }
        Ok(aside.map(|(name, _)| name))
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        // Gone once it was put in place; otherwise what a save that did not happen wrote.
        let _ = std::fs::remove_file(&self.partial);
    }
}
