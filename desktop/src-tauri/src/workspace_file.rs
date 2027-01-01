//! The workspace file, `~/.claude-session-pool/workspace.json`, in which the app keeps the projects, dispatchers and
//! standalone sessions it started or found, so that it can list and restore them once its tmux server has gone
//! (docs/specs/session-workspace.md, "The workspace file").

use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::dispatcher::{Dispatcher, Kind};
use crate::staged_file::{Staged, stage};
use crate::status::Agents;
use crate::transcript::Transcripts;

const VERSION: u32 = 1;

/// How much later than the app recorded a session's conversation another one has to be modified to be one that the session
/// went to since: Claude Code writes into the conversation a session leaves until 0.1 s after it lists the next one
/// (docs/specs/session-workspace.md, "A dispatcher's conversation").
const ROOM: Duration = Duration::from_secs(2);

/// What the workspace file holds: projects, dispatchers and standalone sessions, each in the order the app first
/// started or found them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Saved {
    pub projects: Vec<SavedProject>,
    pub dispatchers: Vec<SavedDispatcher>,
    /// The standalone sessions, each with a dispatcher's fields.
    pub sessions: Vec<SavedDispatcher>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedProject {
    /// The project's sidebar name (session-workspace::REQ-001).
    pub name: String,
    /// The path of the project's main checkout, or of the folder outside Git.
    pub key: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDispatcher {
    /// The key of its project.
    pub project: PathBuf,
    pub name: String,
    /// The folder it was started in.
    pub folder: PathBuf,
    /// Its conversation: while it runs, the one the app last saw Claude Code list for its process, of those that have a
    /// transcript; once the app has found it ended, the one it was in then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Since when the app has known `session_id` to be its conversation or, while there is none, since when it has run,
    /// in seconds since the epoch; none once the app has found it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_since: Option<u64>,
}

impl SavedDispatcher {
    /// Whether this is the entry of the running session `session`.
    fn is_of(&self, session: &Dispatcher) -> bool {
        self.project == session.project_key && self.name == session.name
    }
}

impl Saved {
    /// The project with the key `key`.
    pub fn project(&self, key: &Path) -> Option<&SavedProject> {
        self.projects.iter().find(|project| project.key == key)
    }

    /// The session that has the name `name` in the project with the key `key`, and its kind: a project's dispatchers and
    /// standalone sessions share its names (session-workspace-creation::US-006/AC-04).
    pub fn session(&self, key: &Path, name: &str) -> Option<(Kind, &SavedDispatcher)> {
        let dispatchers = self.dispatchers.iter().map(|held| (Kind::Dispatcher, held));
        let standalone = self.sessions.iter().map(|held| (Kind::Standalone, held));
        dispatchers
            .chain(standalone)
            .find(|(_, held)| held.project == key && held.name == name)
    }

    /// The sessions of the kind `kind`.
    fn of_kind(&mut self, kind: Kind) -> &mut Vec<SavedDispatcher> {
        match kind {
            Kind::Dispatcher => &mut self.dispatchers,
            Kind::Standalone => &mut self.sessions,
        }
    }

    /// The kind of the session that has the name `name` in the project with the key `key`.
    pub fn holder(&self, key: &Path, name: &str) -> Option<Kind> {
        self.session(key, name).map(|(kind, _)| kind)
    }

    /// What is left without the session `name` of the project with the key `key`, whose last session takes the project
    /// with it (session-workspace-removal::US-001/AC-05).
    pub fn without(&self, key: &Path, name: &str) -> Saved {
        let mut left = self.clone();
        for held in [&mut left.dispatchers, &mut left.sessions] {
            held.retain(|session| session.project != key || session.name != name);
        }
        let mut sessions = left.dispatchers.iter().chain(&left.sessions);
        if !sessions.any(|session| session.project == key) {
            left.projects.retain(|project| project.key != key);
        }
        left
    }
}

#[derive(Serialize, Deserialize)]
struct Form {
    version: u32,
    projects: Vec<SavedProject>,
    dispatchers: Vec<SavedDispatcher>,
    /// Absent from a file written before the app had standalone sessions, which holds none.
    #[serde(default)]
    sessions: Vec<SavedDispatcher>,
}

pub struct WorkspaceFile {
    path: PathBuf,
    /// Held while the file is read and written, as the window's refresh and a start may record at once.
    lock: Mutex<()>,
}

/// The workspace file opened for a change: nothing else of the app reads or writes it until this is dropped.
pub struct Opened<'a> {
    file: &'a WorkspaceFile,
    _held: MutexGuard<'a, ()>,
    /// What the file held as it was opened.
    pub saved: Saved,
}

impl Opened<'_> {
    /// Writes `saved` beside the file, which holds it once `replace` has put it in its place.
    pub fn stage(&self, saved: &Saved) -> Result<Staged, String> {
        self.file
            .stage(saved)
            .map_err(|error| self.unwritable(&error))
    }

    /// Puts what `stage` wrote in the file's place.
    pub fn replace(&self, staged: Staged, now: SystemTime) -> Result<(), String> {
        staged
            .commit(false, now)
            .map(|_| ())
            .map_err(|error| self.unwritable(&error))
    }

    fn unwritable(&self, error: &str) -> String {
        format!("无法写入 {}：{error}", self.file.path.display())
    }
}

impl WorkspaceFile {
    /// The workspace file in the state folder `state` (`~/.claude-session-pool`).
    pub fn new(state: &Path) -> WorkspaceFile {
        WorkspaceFile {
            path: state.join("workspace.json"),
            lock: Mutex::new(()),
        }
    }

    /// The state folder the file is in, which also holds the hibernation marks.
    pub fn state(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new(""))
    }

    /// What the file holds once the dispatchers and standalone sessions of `running` are recorded in it: each one it does
    /// not hold yet, with its project when it does not hold that either, in the order they started.
    pub fn record(&self, running: &[Dispatcher], now: SystemTime) -> Saved {
        self.change(now, |saved| add(saved, running, now))
    }

    /// What the file holds once it follows the sessions from one conversation to the next as well ("A dispatcher's
    /// conversation"): what `record` gives, and for each session of `running` the conversation that `agents`, read a
    /// moment before, lists for its process, if that has one of `transcripts`; for each session that the app finds ended,
    /// the one it was in then.
    pub fn follow(
        &self,
        running: &[Dispatcher],
        agents: &Agents,
        transcripts: &Transcripts,
        now: SystemTime,
    ) -> Saved {
        self.change(now, |saved| {
            add(saved, running, now);
            for session in running {
                let listed = session.pid.and_then(|pid| agents.by_pid(pid));
                let held = saved.of_kind(session.kind);
                if let Some(conversation) = listed.map(|listed| listed.session_id)
                    && let Some(held) = held.iter_mut().find(|held| held.is_of(session))
                    && held.session_id.as_ref() != Some(&conversation)
                    && transcripts.exists(&conversation)
                {
                    held.session_id = Some(conversation);
                    held.conversation_since = Some(seconds(now));
                }
            }
            settle(saved, running, agents, transcripts);
        })
    }

    /// What the file holds once `change` is made to it. The file is written only when that changes it. A file that cannot
    /// be read or used is renamed `workspace.json.unreadable-<now>` and a new one started; one that cannot be renamed is
    /// left as it is and not written.
    fn change(&self, now: SystemTime, change: impl FnOnce(&mut Saved)) -> Saved {
        let _held = self
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (mut saved, writable) = match std::fs::read(&self.path) {
            Err(error) if error.kind() == ErrorKind::NotFound => (Saved::default(), true),
            read => match read
                .ok()
                .as_deref()
                .and_then(|bytes| std::str::from_utf8(bytes).ok())
                .and_then(parse)
            {
                Some(saved) => (saved, true),
                None => {
                    let aside = self
                        .path
                        .with_file_name(format!("workspace.json.unreadable-{}", utc_stamp(now)));
                    (Saved::default(), std::fs::rename(&self.path, aside).is_ok())
                }
            },
        };
        let before = (writable && self.path.exists()).then(|| saved.clone());
        change(&mut saved);
        let changed = match &before {
            Some(before) => *before != saved,
            None => !saved.projects.is_empty(),
        };
        if writable && changed {
            // A failed write leaves the file as it was; the next refresh records again.
            let _ = self
                .stage(&saved)
                .and_then(|staged| staged.commit(false, now));
        }
        saved
    }

    /// Opens the file for a change; errs while there is none in its form.
    pub fn open(&self) -> Result<Opened<'_>, String> {
        let held = self
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved = std::fs::read_to_string(&self.path)
            .map_err(|error| error.to_string())
            .and_then(|text| parse(&text).ok_or_else(|| "格式不对".to_string()))
            .map_err(|error| format!("无法读取 {}：{error}", self.path.display()))?;
        Ok(Opened {
            file: self,
            _held: held,
            saved,
        })
    }

    /// Writes `saved` in the file's form beside the file.
    fn stage(&self, saved: &Saved) -> Result<Staged, String> {
        let form = Form {
            version: VERSION,
            projects: saved.projects.clone(),
            dispatchers: saved.dispatchers.clone(),
            sessions: saved.sessions.clone(),
        };
        let text = serde_json::to_string_pretty(&form).map_err(|error| error.to_string())? + "\n";
        stage(&self.path, &text)
    }
}

/// Adds to `saved` each session of `running` that it does not hold, with its project when it does not hold that either, in
/// the order they started, and notes of each one that runs again that it may go to other conversations from now on.
fn add(saved: &mut Saved, running: &[Dispatcher], now: SystemTime) {
    let mut in_order: Vec<&Dispatcher> = running.iter().collect();
    in_order.sort_by_key(|session| (session.created, tmux_number(&session.id)));
    for session in in_order {
        if saved.project(&session.project_key).is_none() {
            saved.projects.push(SavedProject {
                name: session.project.clone(),
                key: session.project_key.clone(),
            });
        }
        let of_its_kind = saved.of_kind(session.kind);
        match of_its_kind.iter_mut().find(|held| held.is_of(session)) {
            Some(held) => {
                held.conversation_since.get_or_insert(seconds(now));
            }
            None => of_its_kind.push(SavedDispatcher {
                project: session.project_key.clone(),
                name: session.name.clone(),
                folder: session.folder.clone(),
                session_id: None,
                conversation_since: Some(session.created),
            }),
        }
    }
}

/// Notes for each session of `saved` that the app finds ended, as it is not among `running`, the conversation it was in
/// then ("A dispatcher's conversation"), which stays its conversation until it runs again.
fn settle(saved: &mut Saved, running: &[Dispatcher], agents: &Agents, transcripts: &Transcripts) {
    let Saved {
        projects,
        dispatchers,
        sessions,
    } = saved;
    let recorded: HashSet<String> = dispatchers
        .iter()
        .chain(sessions.iter())
        .filter_map(|held| held.session_id.clone())
        .collect();
    for held in dispatchers.iter_mut().chain(sessions) {
        let (Some(since), Some(project)) = (
            held.conversation_since,
            projects.iter().find(|project| project.key == held.project),
        ) else {
            continue;
        };
        if running.iter().any(|session| held.is_of(session)) {
            continue;
        }
        // It may have gone to another conversation since that one was recorded, which shows where the other bears its name.
        // So does an earlier one of its own that another session has gone on with.
        let room = UNIX_EPOCH + Duration::from_secs(since) + ROOM;
        let modified = held
            .session_id
            .as_deref()
            .and_then(|conversation| transcripts.modified(conversation));
        let went_to = transcripts.named_conversation(
            &held.folder,
            &format!("{}.{}", project.name, held.name),
            modified.map_or(room, |modified| modified.max(room)),
            |conversation| recorded.contains(conversation) || agents.holds(conversation),
        );
        if went_to.is_some() {
            held.session_id = went_to;
        }
        held.conversation_since = None;
    }
}

/// The file's content, when it is in the file's form: version 1, and the project of every dispatcher and standalone
/// session among its projects.
fn parse(text: &str) -> Option<Saved> {
    let form: Form = serde_json::from_str(text).ok()?;
    if form.version != VERSION {
        return None;
    }
    let saved = Saved {
        projects: form.projects,
        dispatchers: form.dispatchers,
        sessions: form.sessions,
    };
    saved
        .dispatchers
        .iter()
        .chain(&saved.sessions)
        .all(|dispatcher| saved.project(&dispatcher.project).is_some())
        .then_some(saved)
}

/// The number in a tmux session's id (`$<n>`), which tmux gives in the order the sessions were created.
fn tmux_number(id: &str) -> u64 {
    id.trim_start_matches('$').parse().unwrap_or(u64::MAX)
}

/// `time` in whole seconds since the epoch.
fn seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// `now` in UTC as `YYYYMMDDTHHMMSSZ`.
pub fn utc_stamp(now: SystemTime) -> String {
    let seconds = seconds(now);
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    let (year, month, day) = civil_date(days as i64);
    format!(
        "{year:04}{month:02}{day:02}T{:02}{:02}{:02}Z",
        of_day / 3_600,
        of_day % 3_600 / 60,
        of_day % 60
    )
}

/// The year, month and day `days` after 1970-01-01.
pub(crate) fn civil_date(days: i64) -> (i64, i64, i64) {
    // Days since 1970-01-01 to a civil date (Howard Hinnant's days_from_civil, inverted).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}
