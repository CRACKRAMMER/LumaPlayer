//! What the application holds between commands.
//!
//! Three things, and the shape of each follows from a rule rather than from
//! convenience:
//!
//! - **The media registry** is behind a `Mutex` because the custom-protocol
//!   handler reads it from a WebView thread while a command may be registering
//!   into it from another. It is not an `RwLock`: the protocol handler takes the
//!   lock for the length of one lookup, and contention is between a handful of
//!   media requests and the occasional registration — a read-write lock would
//!   add a failure mode (writer starvation) to save nothing measurable.
//! - **The job table** maps a job id to the switch that cancels it. Nothing else
//!   about a running job is kept, because the answer to "how is it going" is an
//!   event the job emits, not a field someone polls.
//! - **The session directory** is where every generated artefact goes. It is
//!   isolated per instance and removed at exit, with stale sessions reclaimed on launch.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use luma_media::error::{MediaError, RefusalKind};
use luma_stream::MediaRegistry;
use tokio::sync::watch;

/// The running application's shared state.
pub struct AppState {
    /// Which files may be read, addressed by opaque id.
    pub registry: Mutex<MediaRegistry>,
    /// The jobs that can still be cancelled.
    jobs: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// Where generated files live for this run.
    pub session_dir: PathBuf,
    // Keep the session lease until all jobs and the application state are gone.
    _lease: Option<std::fs::File>,
    /// Source of job ids. Monotonic; see [`AppState::begin_job`].
    job_counter: AtomicU64,
}

impl AppState {
    /// Build the state, sweeping anything a previous run left behind.
    ///
    /// `cache_dir` is the platform's per-application cache directory, which the
    /// caller reads from Tauri's path resolver.
    ///
    /// ## Why the session directory is a registry root
    ///
    /// A transcode writes a file and then hands the renderer an id to play it
    /// by, which means the registry has to be able to serve a file the app
    /// itself produced. Registering it needs a root that contains it, so the
    /// session directory is granted here, once, before any command can run.
    ///
    /// That grant does not widen what a renderer can reach. The registry refuses
    /// every path outside a root, and this root contains only files Luma created
    /// during this run — a thumbnail it generated, a remux it wrote, all named
    /// after job ids it minted. The renderer still cannot name a path; it can
    /// only play back its own job's output.
    ///
    /// A root that cannot be created is not fatal. Probes, thumbnails and
    /// playback of files the user opened all work without it; only conversions
    /// need somewhere to write, and they will say so when they fail.
    pub fn new(cache_dir: PathBuf) -> Self {
        let jobs_dir = cache_dir.join("jobs");
        let (session_dir, lease) = claim_session(&jobs_dir);
        let mut registry = MediaRegistry::new();

        if lease.is_some() {
            // Canonicalised because that is what the registry stores, and a
            // cache path that is a symlink — which it is on macOS, where the
            // temporary directory is `/var` → `/private/var` — would otherwise
            // produce two spellings of the same directory and a containment
            // check that fails against the one it did not record.
            if let Ok(canonical) = std::fs::canonicalize(&session_dir) {
                let _ = registry.grant_root(&canonical);
            }
        }

        Self {
            registry: Mutex::new(registry),
            jobs: Mutex::new(HashMap::new()),
            session_dir,
            _lease: lease,
            job_counter: AtomicU64::new(0),
        }
    }

    /// Register a file this session produced and return an id for it.
    ///
    /// Separate from the command the renderer calls, because that one exists to
    /// serve files the *user* opened and this one serves files Luma made.
    /// Keeping them apart is what lets [`AppState::user_granted_roots`] tell the
    /// truth about which directories the user chose.
    pub fn register_derived(&self, path: &Path) -> Result<String, MediaError> {
        let mut registry = self.registry.lock().map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The media registry is unavailable, so the result cannot be opened.",
            )
        })?;
        registry.register(path)
    }

    /// Remove only this instance's job files at exit.
    pub fn sweep(&self) {
        if self._lease.is_some() {
            let _ = std::fs::remove_dir_all(&self.session_dir);
        }
    }

    /// A directory inside the session area, created on demand.
    ///
    /// The name is a job id, which is generated here and never comes from the
    /// caller, so it cannot contain a separator or a `..`.
    pub fn job_dir(&self, job_id: &str) -> Result<PathBuf, MediaError> {
        if self._lease.is_none() {
            return Err(MediaError::new(
                RefusalKind::Tool,
                "The conversion cache is unavailable.",
            ));
        }
        let dir = self.session_dir.join(job_id);
        std::fs::create_dir_all(&dir).map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "A working directory for this job could not be created.",
            )
        })?;
        Ok(dir)
    }

    /// Register a job and hand back the id and the switch that stops it.
    ///
    /// Ids are `job-<n>` with `n` monotonic for the process. They are not secret
    /// and do not need to be: a job id is only ever used by the renderer that
    /// asked for the job, over the same channel it asked on, and knowing one
    /// buys nothing but the ability to cancel work you started. That is the
    /// opposite of a media id, which is why [`luma_stream::MediaRegistry`]
    /// mints those from a random seed and this does not.
    pub fn begin_job(&self) -> (String, watch::Receiver<bool>) {
        let id = format!(
            "job-{}",
            self.job_counter.fetch_add(1, Ordering::Relaxed) + 1
        );
        let (tx, rx) = watch::channel(false);
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.insert(id.clone(), tx);
        }
        (id, rx)
    }

    /// Stop a job and drop it from the table. Returns whether it was running.
    ///
    /// The entry is removed here rather than by the job when it finishes, so
    /// that a caller holding an id from a job that has already completed gets
    /// `false` — "there is nothing to cancel" — rather than silently signalling
    /// a channel nobody is reading.
    pub fn cancel_job(&self, id: &str) -> bool {
        let Ok(mut jobs) = self.jobs.lock() else {
            return false;
        };
        match jobs.remove(id) {
            Some(sender) => {
                // A send fails only when the receiver is already gone, which
                // means the job finished between the lookup and here. The
                // removal above is still the right answer.
                let _ = sender.send(true);
                true
            }
            None => false,
        }
    }

    /// Drop a finished job from the table.
    pub fn finish_job(&self, id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.remove(id);
        }
    }

    /// How many jobs are in flight. For diagnostics, not for the UI.
    pub fn running_jobs(&self) -> usize {
        self.jobs.lock().map(|jobs| jobs.len()).unwrap_or(0)
    }

    /// The canonical path behind a media id, or a refusal if it names nothing.
    ///
    /// Every command that touches a file goes through this. The renderer sends
    /// an id it was given; the path is resolved on this side and never travels
    /// back. That is the property that makes the command surface free of path
    /// validation: there is no path in a request to validate.
    pub fn resolve_media(&self, id: &str) -> Result<PathBuf, MediaError> {
        let registry = self.registry.lock().map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The media registry is unavailable, so nothing can be opened.",
            )
        })?;
        registry
            .resolve(id)
            .map(|entry| entry.path.clone())
            .ok_or_else(|| {
                MediaError::new(
                    RefusalKind::Malformed,
                    "That media is not open. It was never registered, or it has been closed since.",
                )
            })
    }

    /// The canonical path behind a media id, checking it is still a file.
    ///
    /// [`AppState::resolve_media`] answers from the registry, which records what
    /// the path was when it was registered. A file can be deleted or replaced in
    /// between — by the user, or by another program — and a job that starts on a
    /// path that no longer exists produces an ffmpeg error naming a file the
    /// user deleted, which is a worse error than "that file is gone".
    pub fn resolve_existing_media(&self, id: &str) -> Result<PathBuf, MediaError> {
        let path = self.resolve_media(id)?;
        if !path.is_file() {
            return Err(
                MediaError::new(RefusalKind::Malformed, "That file is no longer there.")
                    .with_subject(luma_media::redact::redact_path(&path.to_string_lossy())),
            );
        }
        Ok(path)
    }

    /// Every directory the registry will read from, including Luma's own.
    pub fn granted_roots(&self) -> Vec<PathBuf> {
        self.registry
            .lock()
            .map(|registry| registry.roots().to_vec())
            .unwrap_or_default()
    }

    /// The directories the **user** granted, which is what a settings screen
    /// should show.
    ///
    /// Filtered rather than tracked in a second list: the session directory is a
    /// real root and the registry must know it, but "Luma's own cache" is not
    /// something the user added and a list that showed it would be describing
    /// the implementation instead of their library.
    pub fn user_granted_roots(&self) -> Vec<PathBuf> {
        let session = std::fs::canonicalize(&self.session_dir).ok();
        self.granted_roots()
            .into_iter()
            .filter(|root| match &session {
                Some(session) => !root.starts_with(session),
                None => !root.starts_with(&self.session_dir),
            })
            .collect()
    }

    /// Whether a path is inside a directory the **user** granted.
    ///
    /// Canonicalising, like the registry's own check — a lexical test would
    /// accept a symlink pointing out of the tree. Used by the directory walk,
    /// which needs the answer for paths it discovered rather than for a path a
    /// caller named.
    ///
    /// Against [`AppState::user_granted_roots`] and not every root: browsing
    /// Luma's own cache directory is not a feature, and a walk that started
    /// there would list the user's transcodes as though they were library items.
    pub fn is_within_granted_root(&self, path: &Path) -> bool {
        self.user_granted_roots()
            .iter()
            .any(|root| luma_media::path::assert_within_root(root, path).is_ok())
    }

    /// Stop every running job.
    ///
    /// Called when the application is closing. Without it a transcode outlives
    /// the window that started it and keeps writing into a cache directory the
    /// exit sweep is trying to delete.
    pub fn cancel_all(&self) {
        let Ok(mut jobs) = self.jobs.lock() else {
            return;
        };
        for (_, sender) in jobs.drain() {
            let _ = sender.send(true);
        }
    }
}

// A concurrent launch must never delete a movie being played by another window.
// Each session owns its lease file. A crashed process releases the file lock
// automatically. Only a process that holds the lease may remove its directory.
fn claim_session(jobs: &Path) -> (PathBuf, Option<std::fs::File>) {
    use std::fs::{self, File};
    let _ = fs::create_dir_all(jobs);
    if let Ok(entries) = fs::read_dir(jobs) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !entry.file_type().is_ok_and(|kind| kind.is_dir())
                || !entry.file_name().to_string_lossy().starts_with("session-")
            {
                continue;
            }
            let Ok(lease) = File::options().write(true).open(dir.join(".lease")) else {
                continue;
            };
            if lease.try_lock().is_ok() {
                let _ = fs::remove_dir_all(dir);
            }
        }
    }
    static NEXT: AtomicU64 = AtomicU64::new(0);
    loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = jobs.join(format!("session-{}-{id}", std::process::id()));
        if let Err(err) = fs::create_dir(&dir) {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                continue;
            }
            return (dir, None);
        }
        let lease = File::create_new(dir.join(".lease"))
            .ok()
            .filter(|f| f.try_lock().is_ok());
        return (dir, lease);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_second_launch_preserves_live_jobs_and_reclaims_abandoned_sessions() {
        let cache = std::env::temp_dir().join(format!("luma-lease-{}", std::process::id()));
        let first = AppState::new(cache.clone());
        let movie = first.job_dir("job-1").unwrap().join("movie.mp4");
        std::fs::write(&movie, b"movie").unwrap();
        let second = AppState::new(cache.clone());
        assert_ne!(first.session_dir, second.session_dir);
        assert!(first.register_derived(&movie).is_ok());
        second.sweep();
        assert!(movie.is_file());
        drop(first);
        let third = AppState::new(cache.clone());
        assert!(!movie.exists());
        third.sweep();
        let _ = std::fs::remove_dir_all(cache);
    }
}
