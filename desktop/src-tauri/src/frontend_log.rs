//! The front-end error log (docs/specs/session-workspace-part-failures.md, the Implementation Decision "The front-end error log"):
//! the errors of the window's code (session-workspace-part-failures::REQ-005/AC-04), appended to `frontend.log` in the app's folder
//! under `~/Library/Logs`, which is renamed to `frontend.log.1` before the entry that would take it past 1 MiB.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;
use std::time::SystemTime;

use serde::Deserialize;

use crate::workspace_file::utc_time;

/// The size the log does not pass, in bytes.
pub const LIMIT: u64 = 1_048_576;

const NAME: &str = "frontend.log";
const PREVIOUS: &str = "frontend.log.1";

/// An error the window's code threw, as the window sends it.
#[derive(Debug, Clone, Deserialize)]
pub struct FrontendError {
    /// The part it was thrown in (`sidebar`, `sidebar foot`, `session`, `creation card`, `task board`, `topology`,
    /// `settings`), or `window` for an error the window's own box caught or no part caught.
    pub place: String,
    pub name: String,
    pub message: String,
    pub stack: String,
    /// The components it was thrown in, for an error a part or the window's box caught.
    pub components: Option<String>,
}

/// The entry for `error` thrown at `time`: a line with the time and the place, a line with the error's name and
/// message (the message alone for a value with no name), its stack, the components it was thrown in under
/// `Components:`, and an empty line.
pub fn entry(time: SystemTime, error: &FrontendError) -> String {
    let mut text = format!("{} {}\n", utc_time(time), error.place);
    // A thrown value that is not an Error has no name: its text is the message.
    if !error.name.is_empty() {
        text.push_str(&error.name);
        text.push_str(": ");
    }
    text.push_str(&error.message);
    text.push('\n');
    let stack = error.stack.trim_end();
    if !stack.is_empty() {
        text.push_str(stack);
        text.push('\n');
    }
    if let Some(components) = &error.components {
        text.push_str("Components:\n");
        text.push_str(components.trim_start_matches('\n').trim_end());
        text.push('\n');
    }
    text.push('\n');
    text
}

/// The log in `folder`.
pub struct FrontendLog {
    folder: PathBuf,
}

impl FrontendLog {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    /// Appends `entry`, making the folder when it is missing. When the entry would take the file past [`LIMIT`], the
    /// file is first renamed to `frontend.log.1`, replacing the file of that name. An entry larger than the limit is
    /// cut to it, so that neither file passes it.
    pub fn append(&self, entry: &str) -> io::Result<()> {
        let entry = cut(entry, LIMIT as usize);
        fs::create_dir_all(&self.folder)?;
        let path = self.folder.join(NAME);
        let size = match fs::metadata(&path) {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
            Err(error) => return Err(error),
        };
        if size + entry.len() as u64 > LIMIT {
            fs::rename(&path, self.folder.join(PREVIOUS))?;
        }
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)?
            .write_all(entry.as_bytes())
    }
}

/// `text` cut to at most `limit` bytes, at a character's boundary.
fn cut(text: &str, limit: usize) -> &str {
    if text.len() <= limit {
        return text;
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}
