//! What a conversation's transcript says about it: the prompt it was given last, and the name of the session that holds
//! it.
//!
//! Claude Code keeps each conversation's transcript as `<session id>.jsonl` in one of the folders under
//! `~/.claude/projects/`, one JSON record per line, and appends a `last-prompt` record holding the latest prompt as
//! `lastPrompt` (cut to about 200 characters). Records written before the conversation's first prompt have no
//! `lastPrompt`, and neither do records marked `"explicit": true`, which also come after ones that have it. In the
//! transcript of a session started with a name it also writes, again and again, a record
//! `{"type": "custom-title", "customTitle": <name>, "sessionId": <id>}`. A conversation that a session goes to by
//! `/resume` keeps the name it has, or none, unless a live session has that name. Claude Code does not document this file
//! as stable.

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::folder::resolved;

/// How much of a transcript's end is read. Transcripts reach hundreds of megabytes, and the latest `last-prompt`
/// record was at most 150 KB from the end in the 186 named transcripts of the owner's last 14 days, as was the latest
/// `custom-title` record in the 173 of the following 14 days (2026-12-05).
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
        last_record(&self.find(session_id)?, prompt_of)
    }

    /// Whether the transcript of conversation `session_id` holds a prompt or response: a record whose `type` is `user` or
    /// `assistant` and that is no compaction's summary (docs/specs/session-workspace-idle-stop.md, "Prompts and
    /// responses"). It reads the whole transcript, from its start, up to the first such record; one it cannot read is
    /// taken to hold one, so that its conversation is resumed rather than left for a new one.
    pub fn has_exchange(&self, session_id: &str) -> bool {
        let Some(path) = self.find(session_id) else {
            return false;
        };
        let Ok(file) = File::open(path) else {
            return true;
        };
        let mut reader = BufReader::new(file);
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) => return false,
                Ok(_) if is_exchange(&String::from_utf8_lossy(&line)) => return true,
                Ok(_) => {}
                Err(_) => return true,
            }
        }
    }

    /// Whether conversation `session_id` has a transcript.
    pub fn exists(&self, session_id: &str) -> bool {
        self.find(session_id).is_some()
    }

    /// When the transcript of conversation `session_id` was last modified; none while it has none.
    pub fn modified(&self, session_id: &str) -> Option<SystemTime> {
        modified(&self.find(session_id)?)
    }

    /// The conversation that bears the name `session_name` among those of sessions started in `folder`, other than those
    /// `is_out` says are out of the question: the most recently modified transcript, if it was modified after `after`, in
    /// the folder named after `folder`, its symbolic links resolved, whose last `custom-title` record names
    /// `session_name` (docs/specs/session-workspace.md, "A dispatcher's conversation").
    pub fn named_conversation(
        &self,
        folder: &Path,
        session_name: &str,
        after: SystemTime,
        is_out: impl Fn(&str) -> bool,
    ) -> Option<String> {
        let folder = resolved(folder);
        let mut candidates: Vec<(SystemTime, PathBuf)> =
            fs::read_dir(self.root.join(folder_key(&folder)))
                .ok()?
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.extension()
                        .is_some_and(|extension| extension == "jsonl")
                })
                .filter_map(|path| Some((modified(&path)?, path)))
                .filter(|(modified, _)| *modified > after)
                .collect();
        candidates.sort_by_key(|candidate| std::cmp::Reverse(candidate.0));
        candidates.into_iter().find_map(|(_, path)| {
            let conversation = path.file_stem()?.to_str()?;
            let bears_it = || last_record(&path, title_of).is_some_and(|name| name == session_name);
            (!is_out(conversation) && bears_it()).then(|| conversation.to_string())
        })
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

/// The name of the folder under `~/.claude/projects/` in which Claude Code keeps the transcripts of sessions started in
/// `folder`: its path with every character other than an ASCII letter or digit turned into `-`.
fn folder_key(folder: &Path) -> String {
    folder
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// When the file at `path` was last modified.
fn modified(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).ok()?.modified().ok()
}

/// What `read` finds in the last record of the transcript at `path` from which it reads anything.
fn last_record(path: &Path, read: fn(&str) -> Option<String>) -> Option<String> {
    let tail = read_tail(path)?;
    let text = String::from_utf8_lossy(&tail.bytes);
    let mut lines = text.lines().rev().collect::<Vec<_>>();
    // A tail that does not start the file starts in the middle of a record.
    if !tail.from_start {
        lines.pop();
    }
    lines.into_iter().find_map(read)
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

/// Whether a line is a prompt or response record; a line still being written is not valid JSON and is none.
fn is_exchange(line: &str) -> bool {
    if !line.contains("\"user\"") && !line.contains("\"assistant\"") {
        return false;
    }
    let Ok(record) = serde_json::from_str::<serde_json::Value>(line) else {
        return false;
    };
    matches!(
        record.get("type").and_then(|kind| kind.as_str()),
        Some("user" | "assistant")
    ) && record
        .get("isCompactSummary")
        .and_then(|summary| summary.as_bool())
        != Some(true)
}

/// The name a `custom-title` record holds; a line still being written is not valid JSON and holds none.
fn title_of(line: &str) -> Option<String> {
    if !line.contains("\"custom-title\"") {
        return None;
    }
    let record: serde_json::Value = serde_json::from_str(line).ok()?;
    if record.get("type")?.as_str()? != "custom-title" {
        return None;
    }
    record.get("customTitle")?.as_str().map(str::to_string)
}
