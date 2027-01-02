//! What a conversation's transcript says about it: whether it holds a prompt or response, the prompt it was given last, how
//! its last turn ended, and the conversations in which sessions went on that were moved from it to the background.
//!
//! Claude Code keeps each conversation's transcript as `<session id>.jsonl` in one of the folders under
//! `~/.claude/projects/`, one JSON record per line, and appends a `last-prompt` record holding the latest prompt as
//! `lastPrompt` (cut to about 200 characters). Records written before the conversation's first prompt have no
//! `lastPrompt`, and neither do records marked `"explicit": true`, which also come after ones that have it. Claude Code
//! does not document this file as stable.

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use crate::turn_end::{TurnEnd, end_of, is_own};
use crate::utc::is_utc_time;

/// How much of a transcript's end is read. Transcripts reach hundreds of megabytes, and the latest `last-prompt`
/// record was at most 150 KB from the end in the 186 named transcripts of the owner's last 14 days.
const TAIL: u64 = 512 * 1024;

/// How much of a transcript's end is read at first for its last prompt or response: with what Claude Code notes after it,
/// that is a few kilobytes as a rule, and as large as a file that was read or a picture at times.
const LAST_EXCHANGE_TAIL: u64 = 64 * 1024;

/// That Claude Code moved a session that was in a conversation to the background, where the session went on in another one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Move {
    /// The conversation in which it went on.
    pub to: String,
    /// When, as `utc_time` gives a time.
    pub at: String,
}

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
        let tail = read_tail(&self.find(session_id)?, TAIL)?;
        tail.last(prompt_of)
    }

    /// How the last turn of conversation `session_id` ended (docs/specs/session-workspace-waiting.md, "The end of a turn", "A
    /// turn that was cut off"), once Claude Code lists the session as `idle` that is in it and that started at `started`, as
    /// `utc_time` gives a time. None for a turn that goes on or that the owner interrupted, and while the transcript cannot
    /// be found or read.
    pub fn turn_end(&self, session_id: &str, started: &str) -> Option<TurnEnd> {
        let path = self.find(session_id)?;
        let mut length = LAST_EXCHANGE_TAIL;
        // The last one may be larger than what was read, or have only Claude Code's own after it there.
        loop {
            let tail = read_tail(&path, length)?;
            if let Some(last) = tail.last(exchange_of) {
                return end_of(&last, started);
            }
            if tail.from_start {
                return None;
            }
            length *= 4;
        }
    }

    /// The moves to the background out of conversation `session_id`, in their order (docs/specs/session-workspace.md, "A
    /// session moved to the background").
    pub fn moves(&self, session_id: &str) -> Vec<Move> {
        let Some(tail) = self
            .find(session_id)
            .and_then(|path| read_tail(&path, TAIL))
        else {
            return Vec::new();
        };
        let text = String::from_utf8_lossy(&tail.bytes);
        text.lines().filter_map(move_of).collect()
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

impl Tail {
    /// What `take` gives for the last of its lines for which it gives anything.
    fn last<T>(&self, take: impl Fn(&str) -> Option<T>) -> Option<T> {
        let text = String::from_utf8_lossy(&self.bytes);
        let mut lines = text.lines().rev().collect::<Vec<_>>();
        // A tail that does not start the file starts in the middle of a record.
        if !self.from_start {
            lines.pop();
        }
        lines.into_iter().find_map(take)
    }
}

/// The last `length` bytes of the transcript at `path`.
fn read_tail(path: &Path, length: u64) -> Option<Tail> {
    let mut file = File::open(path).ok()?;
    let start = file.metadata().ok()?.len().saturating_sub(length);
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

/// The move that a `continued-in` record tells of, which Claude Code adds to the conversation that the session left.
fn move_of(line: &str) -> Option<Move> {
    if !line.contains("\"continued-in\"") {
        return None;
    }
    let record: serde_json::Value = serde_json::from_str(line).ok()?;
    if record.get("type")?.as_str()? != "continued-in" {
        return None;
    }
    let text = |field: &str| record.get(field)?.as_str().map(str::to_string);
    Some(Move {
        to: text("continuedInSessionId")?,
        at: text("timestamp").filter(|at| is_utc_time(at))?,
    })
}

/// Whether a line is a prompt or response record; a line still being written is not valid JSON and is none.
fn is_exchange(line: &str) -> bool {
    exchange(line).is_some()
}

/// The prompt or response record on `line` that has a time, Claude Code's own left out.
fn exchange_of(line: &str) -> Option<serde_json::Value> {
    exchange(line).filter(|record| {
        let at = record.get("timestamp").and_then(|at| at.as_str());
        at.is_some_and(is_utc_time) && !is_own(record)
    })
}

/// The prompt or response record on `line`.
fn exchange(line: &str) -> Option<serde_json::Value> {
    if !line.contains("\"user\"") && !line.contains("\"assistant\"") {
        return None;
    }
    let record = serde_json::from_str::<serde_json::Value>(line).ok()?;
    let is_one = matches!(
        record.get("type").and_then(|kind| kind.as_str()),
        Some("user" | "assistant")
    ) && record
        .get("isCompactSummary")
        .and_then(|summary| summary.as_bool())
        != Some(true);
    is_one.then_some(record)
}
