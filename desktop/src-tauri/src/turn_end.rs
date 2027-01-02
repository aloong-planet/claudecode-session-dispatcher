//! How a turn of a conversation ended, as the last prompt or response of its transcript tells it
//! (docs/specs/session-workspace-waiting.md, "The end of a turn", "A turn that was cut off"). The keeper goes by the same
//! rules (src/turn-end.ts), and both are tested on the cases of tests/fixtures/turn-ends.json. Claude Code does not
//! document what its records hold.

use serde::Serialize;
use serde_json::Value;

/// How a turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum How {
    /// With a response.
    Done,
    /// With an error.
    Error,
    /// With its session, in the middle.
    CutOff,
}

/// The end of a turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnEnd {
    /// When, as `utc_time` gives a time.
    pub at: String,
    pub how: How,
}

/// What an interruption leaves as the prompt after what it interrupted.
const INTERRUPTIONS: [&str; 2] = [
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
];

/// What the prompts begin with that are a command of Claude Code itself, or what it printed.
const COMMANDS: [&str; 2] = ["<command-name>", "<local-command-"];

/// Whether `record`, a prompt or a response, is one of Claude Code's own, which says nothing of the turn: what a stop hook
/// answers, or what Claude Code adds as it resumes a conversation that was cut off.
pub fn is_own(record: &Value) -> bool {
    let is = |flag: &str| record.get(flag).and_then(Value::as_bool) == Some(true);
    let model = record.pointer("/message/model").and_then(Value::as_str);
    is("isMeta") || (model == Some("<synthetic>") && !is("isApiErrorMessage"))
}

/// The end of the turn whose last prompt or response is `last`, for a session that Claude Code lists as `idle` and that
/// started at `started`, as `utc_time` gives a time; none for a turn that has not ended and one the owner interrupted.
pub fn end_of(last: &Value, started: &str) -> Option<TurnEnd> {
    let at = last.get("timestamp")?.as_str()?;
    let content = last.pointer("/message/content");
    let end = |how: How| {
        Some(TurnEnd {
            at: at.to_string(),
            how,
        })
    };
    let goes_on = match last.get("type")?.as_str()? {
        "assistant" => blocks(content).any(|block| is_block(block, "tool_use")),
        _ => {
            let text = text_of(content);
            if INTERRUPTIONS.contains(&text)
                || COMMANDS.iter().any(|command| text.starts_with(command))
            {
                return None;
            }
            true
        }
    };
    if goes_on {
        // Only a session that has been started again since has left it behind.
        return if at < started { end(How::CutOff) } else { None };
    }
    let is_error = last.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true);
    end(if is_error { How::Error } else { How::Done })
}

/// The blocks of a message's content; none of one that is a text.
fn blocks(content: Option<&Value>) -> impl Iterator<Item = &Value> {
    content.and_then(Value::as_array).into_iter().flatten()
}

fn is_block(block: &Value, kind: &str) -> bool {
    block.get("type").and_then(Value::as_str) == Some(kind)
}

/// The text of a prompt: its content, or the first text among its blocks; empty without one.
fn text_of(content: Option<&Value>) -> &str {
    let first = || {
        blocks(content)
            .find(|block| is_block(block, "text"))?
            .get("text")?
            .as_str()
    };
    content
        .and_then(Value::as_str)
        .or_else(first)
        .unwrap_or_default()
}
