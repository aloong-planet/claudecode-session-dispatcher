//! Why a session of the workspace is offline, and so whether Restore all would bring it back
//! (session-workspace::US-003/AC-09). The window words each reason.

use serde::Serialize;

use crate::group_command::{SlotJudgement, Verdict};
use crate::status::Agents;
use crate::transcript::Transcripts;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum Reason {
    /// A slot `restore` would only name: 没有需要恢复的对话，工位保留。
    EmptySlot,
    /// A dispatcher without a conversation, or whose conversation has no latest prompt: 还没有对话，无需恢复。
    NoConversation,
    /// 已有会话使用名称 <session name>，无法恢复。
    #[serde(rename_all = "camelCase")]
    NameTaken { session_name: String },
    /// 原对话已在另一个会话中打开，无法恢复。
    ConversationHeld,
    /// 找不到原对话记录，无法恢复。
    NoTranscript,
    /// A worker that would be restored under an offline dispatcher that would not: 主会话未能恢复，这个 worker 暂不恢复。
    DispatcherNotRestorable,
    /// One that Restore all would bring back: 进程已结束，可恢复上次对话。
    Restorable,
}

/// The reason of an offline dispatcher whose session name is `session_name` and whose conversation is `conversation`
/// ("A dispatcher's conversation"), from its transcript and the sessions `agents` lists. One without a conversation,
/// or whose conversation has no latest prompt, is skipped (session-workspace::US-003/AC-04).
pub fn dispatcher_reason(
    session_name: &str,
    conversation: Option<&str>,
    transcripts: &Transcripts,
    agents: &Agents,
) -> Reason {
    let Some(conversation) = conversation else {
        return Reason::NoConversation;
    };
    let found = transcripts.exists(conversation);
    if found && transcripts.latest_prompt(conversation).is_none() {
        return Reason::NoConversation;
    }
    if agents.live_named(session_name).is_some() {
        return Reason::NameTaken {
            session_name: session_name.to_string(),
        };
    }
    if agents.holds(conversation) {
        return Reason::ConversationHeld;
    }
    if !found {
        return Reason::NoTranscript;
    }
    Reason::Restorable
}

/// The reason of an offline worker, from how the plugin judges its slot (`judged`; none when the plugin could not judge
/// it), under a dispatcher that is offline for `dispatcher` or, with none, runs.
pub fn worker_reason(judged: Option<&SlotJudgement>, dispatcher: Option<&Reason>) -> Reason {
    let own = match judged {
        None => Reason::Restorable,
        Some(judged) => match judged.verdict {
            Verdict::NotGone | Verdict::NameTaken => Reason::NameTaken {
                session_name: judged.session_name.clone(),
            },
            Verdict::NoEntry | Verdict::NoWork | Verdict::EndedByRecycle => Reason::EmptySlot,
            Verdict::ConversationHeld => Reason::ConversationHeld,
            Verdict::NoLookRecord => Reason::NoTranscript,
            Verdict::Restore if judged.transcript != Some(true) => Reason::NoTranscript,
            Verdict::Restore | Verdict::Other => Reason::Restorable,
        },
    };
    match dispatcher {
        Some(reason) if own == Reason::Restorable && *reason != Reason::Restorable => {
            Reason::DispatcherNotRestorable
        }
        _ => own,
    }
}
