//! The settings card's one save of both its files (worker-settings::US-004/AC-06, AC-08): the worker settings file and
//! the hibernation settings file are written together, or neither is, save that the second can fail to be replaced
//! once the first has been.

use std::time::SystemTime;

use serde::Serialize;

use crate::hibernation_settings::HibernationSettingsFile;
use crate::worker_settings::{WorkerSettings, WorkerSettingsFile};

/// Why a save failed, with the error's own text (worker-settings::US-004/AC-08).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SaveFailure {
    /// The worker settings file could not be written; neither file changed.
    Worker { text: String },
    /// The hibernation settings file could not be written; neither file changed.
    Hibernation { text: String },
    /// The worker settings file was replaced, and the hibernation settings file then could not be.
    HibernationAfterWorker { text: String },
}

/// The names unusable files were renamed to (worker-settings::US-004/AC-07, session-workspace-idle-stop::US-003/AC-03).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub worker_renamed_to: Option<String>,
    pub hibernation_renamed_to: Option<String>,
}

/// Writes `values` to the worker settings file and the timeout `hours` (none: 不自动停止) to the hibernation settings
/// file. Both new texts are written beside their files before either file is replaced, so that a folder that cannot be
/// written, or values that may not be saved, change nothing.
pub fn save(
    worker: &WorkerSettingsFile,
    hibernation: &HibernationSettingsFile,
    values: &WorkerSettings,
    hours: Option<u32>,
    now: SystemTime,
) -> Result<Saved, SaveFailure> {
    let worker_staged = worker
        .stage(values)
        .map_err(|text| SaveFailure::Worker { text })?;
    let hibernation_staged = hibernation
        .stage(hours)
        .map_err(|text| SaveFailure::Hibernation { text })?;
    let worker_renamed_to = worker_staged
        .commit(worker.unusable(), now)
        .map_err(|text| SaveFailure::Worker { text })?;
    let hibernation_renamed_to = hibernation_staged
        .commit(hibernation.unusable(), now)
        .map_err(|text| SaveFailure::HibernationAfterWorker { text })?;
    Ok(Saved {
        worker_renamed_to,
        hibernation_renamed_to,
    })
}
