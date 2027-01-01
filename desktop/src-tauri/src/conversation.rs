//! Which conversation a dispatcher or standalone session of the workspace is in or, once it has ended, was in last
//! (docs/specs/session-workspace.md, "A dispatcher's conversation" and "A session moved to the background").

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::conversation_record::{Seen, seen};
use crate::dispatcher::{Dispatcher, Kind};
use crate::folder::resolved;
use crate::status::{Agents, Registry};
use crate::transcript::Transcripts;
use crate::utc::{time_of, utc_time};
use crate::workspace_file::{SavedDispatcher, SavedProject};

/// By the key of its project and its name, the conversation in which each session's own process was listed last, and when that
/// look began, as `utc_time` gives a time.
pub type Sightings = HashMap<(PathBuf, String), (String, String)>;

/// A look at the sessions, by which each one is followed from one conversation to the next.
pub struct Look<'a> {
    pub running: &'a [Dispatcher],
    pub agents: &'a Agents,
    pub registry: &'a Registry,
    pub transcripts: &'a Transcripts,
    /// The state folder, which holds the conversation records.
    pub state: &'a Path,
    /// When it began, as `utc_time` gives a time.
    pub began: String,
    /// What this run of the app saw at the looks before, to which this one adds.
    pub seen: Sightings,
}

impl Look<'_> {
    /// Brings `held`, the entry of a session of the kind `kind` in `project`, to the conversation that the session is in or,
    /// once it has ended, was in last: first to the one in which the keeper saw it later than the app did, as while the app
    /// was closed, and then to the one in which Claude Code lists it now.
    pub fn follow(&mut self, held: &mut SavedDispatcher, kind: Kind, project: &SavedProject) {
        let session_name = format!("{}.{}", project.name, held.name);
        let noted = seen(self.state, &resolved(&held.folder), &session_name);
        if let Some(noted) = &noted {
            take_over(held, noted);
        }
        let mut running = self.running.iter();
        let session = running.find(|session| session.kind == kind && held.is_of(session));
        let pid = session.and_then(|session| session.pid);
        let own = pid.and_then(|pid| self.agents.conversation(pid));
        if own.is_some() {
            held.background = None;
        } else if session.is_some() {
            held.background = pid.and_then(|pid| self.registry.moved_to(pid));
        }
        let in_background = || self.agents.in_background(held.background.as_deref()?);
        if let Some(conversation) = own.or_else(in_background) {
            let is_news = if held.session_id.as_deref() == Some(conversation) {
                // A move out of it since was another window's, or the session has come back.
                let moves = self.transcripts.moves(conversation);
                moves
                    .last()
                    .is_some_and(|last| held.conversation_since.as_ref() < Some(&last.at))
            } else {
                // The new conversation of a session just started has no transcript.
                self.transcripts.exists(conversation)
            };
            if is_news {
                held.session_id = Some(conversation.to_string());
                held.conversation_since = Some(self.began.clone());
            }
        } else if session.is_none() || held.background.is_some() {
            self.went_on(held, noted.as_ref());
        }
        if let Some(conversation) = own {
            let seen = (conversation.to_string(), self.began.clone());
            self.seen.insert(held.key(), seen);
        }
    }

    /// Claude Code lists the session of `held` no more, neither in its own process nor in the background. Takes it to the
    /// conversation in which it went on there, where the transcript of its conversation tells of its move.
    fn went_on(&self, held: &mut SavedDispatcher, noted: Option<&Seen>) {
        let Some(conversation) = &held.session_id else {
            return;
        };
        // When it was last seen in the conversation: by the keeper, by this app or by one before it.
        let by_the_keeper = noted.filter(|noted| noted.session_id == *conversation);
        let by_the_app = self.seen.get(&held.key());
        let last_seen = by_the_keeper
            .map(|noted| &noted.seen_at)
            .max(by_the_app.and_then(|(seen_in, at)| (seen_in == conversation).then_some(at)))
            .max(held.conversation_since.as_ref());
        let mut moves = self.transcripts.moves(conversation).into_iter();
        let own = moves.find(|each| {
            Some(&each.at) > last_seen
                && match &held.background {
                    Some(id) => each.to.starts_with(id.as_str()),
                    // One that came later was another window's, as the session, had it run until then, would have been seen.
                    None => last_seen
                        .and_then(|at| time_of(at))
                        .is_some_and(|last_seen| {
                            each.at <= utc_time(last_seen + SEEN_AGAIN_WITHIN)
                        }),
                }
        });
        if let Some(own) = own {
            held.background = own.to.get(..BACKGROUND_ID).map(str::to_string);
            if self.transcripts.exists(&own.to) {
                held.session_id = Some(own.to);
                held.conversation_since = Some(own.at);
            }
        }
    }
}

/// How long a session that runs is out of sight at most: the keeper looks every 60 seconds (`LOOK_INTERVAL_MS` in
/// src/keeper.ts), and a look takes its time.
const SEEN_AGAIN_WITHIN: Duration = Duration::from_secs(90);

/// How much of the ID of the conversation that a background session began with is the session's own ID.
const BACKGROUND_ID: usize = 8;

/// Takes for `held` the conversation of `noted`, its conversation record, where that is another one and the keeper saw the
/// session there later than the app did. A record that a removed session of the same name left is older than the start of
/// this one.
fn take_over(held: &mut SavedDispatcher, noted: &Seen) {
    if let Some(since) = &held.conversation_since
        && noted.seen_at > *since
        && held.session_id.as_ref() != Some(&noted.session_id)
    {
        held.session_id = Some(noted.session_id.clone());
        held.conversation_since = Some(noted.seen_at.clone());
        held.background = None;
    }
}
