//! The activity record that the plugin's mod writes in each session (docs/specs/claude-session-pool-plugin.md, "State
//! files"), of which the app reads when the last turn of a worker's conversation ended (session-workspace::US-002/AC-10).
//! A record is read in the form the plugin's `isRecordOf` (plugin/hooks/activity.ts) reads it.

use std::path::Path;

use serde_json::Value;

use crate::hibernation::is_moment;

/// When the last turn of the conversation `session_id` ended, as its activity record under the state folder `state`
/// (`~/.claude-session-pool`) says; none without a record in its form, and none in one that names no end.
pub fn last_turn_ended_at(state: &Path, session_id: &str) -> Option<String> {
    // Anything else names no activity record, and must not become part of a path.
    if session_id.is_empty()
        || !session_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return None;
    }
    let path = state.join("activity").join(format!("{session_id}.json"));
    // The mod does not replace the file atomically: one it is writing is read again at the next refresh.
    let record: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    if record.get("version")?.as_f64()? != 1.0 || record.get("sessionId")?.as_str()? != session_id {
        return None;
    }
    let time = |of: &Value, key: &str| {
        of.get(key)?
            .as_str()
            .filter(|text| is_moment(text))
            .map(str::to_string)
    };
    time(&record, "writtenAt")?;
    time(&record, "progressAt")?;
    record.get("turnRunning")?.as_bool()?;
    record.get("worked")?.as_bool()?;
    if let Some(call) = record.get("toolCall") {
        call.get("tool")?.as_str()?;
        time(call, "startedAt")?;
    }
    time(&record, "lastTurnEndedAt")
}
