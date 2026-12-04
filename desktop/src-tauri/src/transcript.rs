//! What a conversation's transcript says about it: the prompt it was given last.
//!
//! Claude Code keeps each conversation's transcript as `<session id>.jsonl` in one of the folders under
//! `~/.claude/projects/`, one JSON record per line, and appends a `last-prompt` record holding the latest prompt as
//! `lastPrompt` (cut to about 200 characters). Records written before the conversation's first prompt have no
//! `lastPrompt`, and neither do records marked `"explicit": true`, which also come after ones that have it. Claude Code
//! does not document this file as stable.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// How much of a transcript's end is read. Transcripts reach hundreds of megabytes, and the latest `last-prompt`
/// record was at most 150 KB from the end in the 186 named transcripts of the owner's last 14 days.
const TAIL: u64 = 512 * 1024;

pub struct Transcripts {
    /// The folder holding one folder per working directory, `~/.claude/projects`.
    root: PathBuf,
}

impl Transcripts {
    pub fn new(root: PathBuf) -> Transcripts {
        Transcripts { root }
    }

    /// The latest prompt of conversation `session_id`, or none while it has had none or has no transcript.
    pub fn latest_prompt(&self, session_id: &str) -> Option<String> {
        let tail = read_tail(&self.find(session_id)?)?;
        let text = String::from_utf8_lossy(&tail.bytes);
        let mut lines = text.lines().rev().collect::<Vec<_>>();
        // A tail that does not start the file starts in the middle of a record.
        if !tail.from_start {
            lines.pop();
        }
        lines.into_iter().find_map(prompt_of)
    }

    fn find(&self, session_id: &str) -> Option<PathBuf> {
        // A session ID is a UUID; anything else must not become part of a path.
        if session_id.is_empty()
            || !session_id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        {
            return None;
        }
        let file = format!("{session_id}.jsonl");
        fs::read_dir(&self.root)
            .ok()?
            .flatten()
            .map(|folder| folder.path().join(&file))
            .find(|path| path.is_file())
    }
}

struct Tail {
    bytes: Vec<u8>,
    from_start: bool,
}

fn read_tail(path: &Path) -> Option<Tail> {
    let mut file = File::open(path).ok()?;
    let start = file.metadata().ok()?.len().saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(Tail {
        bytes,
        from_start: start == 0,
    })
}

/// The prompt a `last-prompt` record holds; a line still being written is not valid JSON and holds none.
fn prompt_of(line: &str) -> Option<String> {
    if !line.contains("\"last-prompt\"") {
        return None;
    }
    let record: serde_json::Value = serde_json::from_str(line).ok()?;
    if record.get("type")?.as_str()? != "last-prompt" {
        return None;
    }
    record.get("lastPrompt")?.as_str().map(str::to_string)
}
