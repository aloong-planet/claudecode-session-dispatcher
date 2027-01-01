//! The workspace file, `~/.claude-session-pool/workspace.json`, in which the app keeps the projects, dispatchers and
//! standalone sessions it started or found, so that it can list and restore them once its tmux server has gone
//! (docs/specs/session-workspace.md, "The workspace file").

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::conversation_record::seen;
use crate::dispatcher::{Dispatcher, Kind};
use crate::folder::resolved;
use crate::hibernation::is_moment;
use crate::staged_file::{Staged, stage};
use crate::status::Agents;
use crate::transcript::Transcripts;

const VERSION: u32 = 1;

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
    /// Its conversation ("A dispatcher's conversation"): of those that had a transcript, the one in which the app or the
    /// keeper, whichever looked later, last saw Claude Code list its process.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// From when on a look of the keeper's that found it in another conversation is the later one, as `utc_time` gives a
    /// time: when the look began that found it in `session_id`, and until one has, when it started. None in an entry of an
    /// earlier version until the app finds the session running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_since: Option<String>,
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

/// When a look at the sessions began, before any of them was read.
#[derive(Debug, Clone, Copy)]
pub struct Began {
    /// By the clock, by which the keeper times its looks as well.
    pub time: SystemTime,
    /// In the order of the app's looks, which stays when the clock is set back.
    pub order: Instant,
}

impl Began {
    pub fn now() -> Began {
        Began {
            time: SystemTime::now(),
            order: Instant::now(),
        }
    }
}

pub struct WorkspaceFile {
    path: PathBuf,
    /// When the latest look that the file follows began. Held while the file is read and written, as the window's refresh
    /// and a start may record at once.
    latest: Mutex<Option<Instant>>,
}

type Held<'a> = MutexGuard<'a, Option<Instant>>;

/// The workspace file opened for a change: nothing else of the app reads or writes it until this is dropped.
pub struct Opened<'a> {
    file: &'a WorkspaceFile,
    _held: Held<'a>,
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
            latest: Mutex::new(None),
        }
    }

    /// The state folder the file is in, which also holds the hibernation marks and the conversation records.
    pub fn state(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new(""))
    }

    /// What the file holds once the dispatchers and standalone sessions of `running` are recorded in it: each one it does
    /// not hold yet, with its project when it does not hold that either, in the order they started.
    pub fn record(&self, running: &[Dispatcher], now: SystemTime) -> Saved {
        self.change(&self.hold(), now, |saved| add(saved, running, now))
    }

    /// What the file holds once it follows the sessions from one conversation to the next as well ("A dispatcher's
    /// conversation"), from a look at them that began at `began`: what `record` gives, and for each session the
    /// conversation that the keeper saw it in later than the app did, and for each one of `running` then the one that
    /// `agents` lists for its process, if that has one of `transcripts`. A look that began before the latest one the file
    /// follows, as when two refreshes of the window cross, changes nothing.
    pub fn follow(
        &self,
        running: &[Dispatcher],
        agents: &Agents,
        transcripts: &Transcripts,
        began: Began,
    ) -> Saved {
        let mut latest = self.hold();
        let is_overtaken = latest.is_some_and(|latest| latest > began.order);
        if !is_overtaken {
            *latest = Some(began.order);
        }
        self.change(&latest, began.time, |saved| {
            if is_overtaken {
                return;
            }
            add(saved, running, began.time);
            take_over(saved, self.state());
            for session in running {
                let listed = session.pid.and_then(|pid| agents.conversation(pid));
                let held = saved.of_kind(session.kind);
                if let Some(conversation) = listed
                    && let Some(held) = held.iter_mut().find(|held| held.is_of(session))
                    && held.session_id.as_deref() != Some(conversation)
                    && transcripts.exists(conversation)
                {
                    held.session_id = Some(conversation.to_string());
                    held.conversation_since = Some(utc_time(began.time));
                }
            }
        })
    }

    fn hold(&self) -> Held<'_> {
        self.latest
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// What the file, which `_held` holds, holds once `change` is made to it. The file is written only when that changes
    /// it. A file that cannot be read or used is renamed `workspace.json.unreadable-<now>` and a new one started; one that
    /// cannot be renamed is left as it is and not written.
    fn change(&self, _held: &Held, now: SystemTime, change: impl FnOnce(&mut Saved)) -> Saved {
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
        let held = self.hold();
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
/// the order they started, and gives an entry of an earlier version its `conversation_since`.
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
                held.conversation_since.get_or_insert_with(|| utc_time(now));
            }
            None => of_its_kind.push(SavedDispatcher {
                project: session.project_key.clone(),
                name: session.name.clone(),
                folder: session.folder.clone(),
                session_id: None,
                conversation_since: Some(utc_time(
                    UNIX_EPOCH + Duration::from_secs(session.created),
                )),
            }),
        }
    }
}

/// Takes for each session of `saved` the conversation of its conversation record under the state folder `state`, where that
/// is another one and the keeper saw it there later: while the app was closed, or between two of its looks. A record that a
/// removed session of the same name left is older than the start of this one.
fn take_over(saved: &mut Saved, state: &Path) {
    let Saved {
        projects,
        dispatchers,
        sessions,
    } = saved;
    for held in dispatchers.iter_mut().chain(sessions) {
        let project = projects.iter().find(|project| project.key == held.project);
        let (Some(project), Some(since)) = (project, &held.conversation_since) else {
            continue;
        };
        let session_name = format!("{}.{}", project.name, held.name);
        if let Some(seen) = seen(state, &resolved(&held.folder), &session_name)
            && seen.seen_at > *since
            && held.session_id.as_ref() != Some(&seen.session_id)
        {
            held.session_id = Some(seen.session_id);
            held.conversation_since = Some(seen.seen_at);
        }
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

/// `now` in UTC as `YYYYMMDDTHHMMSSZ`.
pub fn utc_stamp(now: SystemTime) -> String {
    let seconds = now
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    let (year, month, day) = civil_date(days as i64);
    format!(
        "{year:04}{month:02}{day:02}T{:02}{:02}{:02}Z",
        of_day / 3_600,
        of_day % 3_600 / 60,
        of_day % 60
    )
}

/// `time` in UTC as `YYYY-MM-DDTHH:MM:SS.sssZ`, as the plugin writes times; such texts sort in the order of their times.
pub fn utc_time(time: SystemTime) -> String {
    let millis = time
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    let (days, of_day) = ((millis / 86_400_000) as i64, millis % 86_400_000);
    let (year, month, day) = civil_date(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        of_day / 3_600_000,
        of_day % 3_600_000 / 60_000,
        of_day % 60_000 / 1_000,
        of_day % 1_000
    )
}

/// Whether `text` is a time as `utc_time` gives it.
pub(crate) fn is_utc_time(text: &str) -> bool {
    is_moment(text) && text.len() == "YYYY-MM-DDTHH:MM:SS.sssZ".len()
}

/// The year, month and day `days` after 1970-01-01.
fn civil_date(days: i64) -> (i64, i64, i64) {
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
