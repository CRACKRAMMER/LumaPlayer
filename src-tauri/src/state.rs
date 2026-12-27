//! What the application holds between commands.
//!
//! - **The media registry** sits behind a `RwLock` so concurrent HTTP Range and
//!   protocol lookups never block each other, while filesystem `canonicalize`
//!   and `metadata` calls execute **outside** the lock.
//! - **The grant store** persists user-approved folder roots and bounded recent
//!   single-file grants atomically in `<app_local_data_dir>/grants.v1.json`.
//! - **The loopback media server** sits in a lock-free `OnceLock`.
//! - **The job table** maps a job id to the switch that cancels it.
//! - **The session directory** isolates per-instance generated artefacts; stale
//!   abandoned directories are atomically renamed out of the way on startup and
//!   deleted asynchronously so first paint is never delayed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

use luma_media::error::{MediaError, RefusalKind};
use luma_stream::MediaRegistry;
use tokio::sync::watch;

use crate::grants::GrantStore;
use crate::media_server::MediaServerHandle;

/// The running application's shared state.
pub struct AppState {
    /// Which files may be read, addressed by opaque id.
    pub registry: Arc<RwLock<MediaRegistry>>,
    /// Persistent user-approved desktop folder and file grants.
    pub grants: GrantStore,
    /// Order registry mutations with their disk counterpart without blocking
    /// HTTP media readers on file syncs.
    pub grant_change: Mutex<()>,
    /// Authenticated loopback HTTP Range server for streaming local files.
    media_server: OnceLock<MediaServerHandle>,
    /// The jobs that can still be cancelled.
    jobs: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// Where generated files live for this run (canonicalised when available).
    pub session_dir: PathBuf,
    // Keep the session lease until sweep/drop; wrapped in Mutex<Option<File>> so
    // `sweep()` can close the handle before `remove_dir_all` on Windows.
    lease: Mutex<Option<std::fs::File>>,
    /// Source of job ids. Monotonic; see [`AppState::begin_job`].
    job_counter: AtomicU64,
}

/// RAII guard that removes a finished/dropped job from the job table (and
/// optionally deletes its working directory if not kept).
pub struct JobGuard<'a> {
    state: &'a AppState,
    job_id: String,
    remove_dir: bool,
}

impl<'a> JobGuard<'a> {
    /// The job identifier managed by this guard.
    pub fn id(&self) -> &str {
        &self.job_id
    }

    /// Prevent removing the working directory on drop (e.g. when a derived file
    /// was registered and must remain readable for the session).
    pub fn keep_dir(&mut self) {
        self.remove_dir = false;
    }
}

impl Drop for JobGuard<'_> {
    fn drop(&mut self) {
        self.state.finish_job(&self.job_id);
        if self.remove_dir {
            self.state.remove_job_dir(&self.job_id);
        }
    }
}

impl AppState {
    /// Build an isolated state without disk grant persistence (primarily for tests).
    pub fn new(cache_dir: PathBuf) -> Self {
        Self::with_data_dir(cache_dir, None)
    }

    /// Build the state, hydrating persisted grants from `data_dir` and
    /// reclaiming abandoned session directories without blocking startup.
    pub fn with_data_dir(cache_dir: PathBuf, data_dir: Option<PathBuf>) -> Self {
        let jobs_dir = cache_dir.join("jobs");
        let (raw_session_dir, lease) = claim_session(&jobs_dir);
        let session_dir = if lease.is_some() {
            std::fs::canonicalize(&raw_session_dir).unwrap_or(raw_session_dir)
        } else {
            raw_session_dir
        };

        let mut registry = MediaRegistry::new();
        let grants = GrantStore::load_into(data_dir, &mut registry);

        // `session_dir` is deliberately NOT added to `registry.roots()`.
        // Derived artefacts (remux/transcode outputs) are registered exclusively
        // through `register_derived`.
        Self {
            registry: Arc::new(RwLock::new(registry)),
            grants,
            grant_change: Mutex::new(()),
            media_server: OnceLock::new(),
            jobs: Mutex::new(HashMap::new()),
            session_dir,
            lease: Mutex::new(lease),
            job_counter: AtomicU64::new(0),
        }
    }

    /// Attach the running loopback HTTP Range media server to this state.
    pub fn attach_media_server(&self, server: MediaServerHandle) {
        let _ = self.media_server.set(server);
    }

    /// Authenticated loopback streaming URL for `id`, when the media server is active.
    pub fn stream_url_for(&self, id: &str) -> Option<String> {
        self.media_server.get().map(|server| server.url_for(id))
    }

    /// Whether this instance owns a live session cache directory.
    fn has_lease(&self) -> bool {
        self.lease
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    /// Register a file this session produced and return an id for it.
    pub fn register_derived(&self, path: &Path) -> Result<String, MediaError> {
        if !self.has_lease() {
            return Err(MediaError::new(
                RefusalKind::Tool,
                "The conversion cache is unavailable.",
            ));
        }
        let mut registry = self.registry.write().map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The media registry is unavailable, so the result cannot be opened.",
            )
        })?;
        registry.register_derived(&self.session_dir, path)
    }

    /// Remove only this instance's job files at exit.
    pub fn sweep(&self) {
        if let Some(server) = self.media_server.get() {
            server.stop();
        }
        let held = self.lease.lock().ok().and_then(|mut guard| guard.take());
        if let Some(file) = held {
            drop(file);
            let _ = std::fs::remove_dir_all(&self.session_dir);
        }
    }

    /// A directory inside the session area, created on demand.
    pub fn job_dir(&self, job_id: &str) -> Result<PathBuf, MediaError> {
        if !self.has_lease() {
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

    /// Best-effort removal of a single job's working directory.
    pub fn remove_job_dir(&self, job_id: &str) {
        if self.has_lease() {
            let _ = std::fs::remove_dir_all(self.session_dir.join(job_id));
        }
    }

    /// Register a job and hand back the id and the switch that stops it.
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

    /// Register a job with an RAII cleanup guard so dropped futures cannot leak
    /// job entries or temporary working directories.
    pub fn begin_job_guarded(&self, remove_dir: bool) -> (JobGuard<'_>, watch::Receiver<bool>) {
        let (job_id, rx) = self.begin_job();
        (
            JobGuard {
                state: self,
                job_id,
                remove_dir,
            },
            rx,
        )
    }

    /// Stop a job and drop it from the table. Returns whether it was running.
    pub fn cancel_job(&self, id: &str) -> bool {
        let Ok(mut jobs) = self.jobs.lock() else {
            return false;
        };
        match jobs.remove(id) {
            Some(sender) => {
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
    pub fn resolve_media(&self, id: &str) -> Result<PathBuf, MediaError> {
        let registry = self.registry.read().map_err(|_| {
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

    /// Every directory the registry will read from.
    pub fn granted_roots(&self) -> Vec<PathBuf> {
        self.registry
            .read()
            .map(|registry| registry.roots().to_vec())
            .unwrap_or_default()
    }

    /// The directories the **user** explicitly granted as library folders.
    pub fn user_granted_roots(&self) -> Vec<PathBuf> {
        self.granted_roots()
    }

    /// Resolve `path` and return its single canonical path if it lies inside an
    /// explicit user-granted folder root, matches an exact granted file, or is
    /// a non-recursive sidecar subtitle beside a granted file.
    ///
    /// Performs filesystem `canonicalize` outside the registry lock so slow
    /// network shares cannot stall media streaming lookups.
    pub fn resolve_within_granted_root(&self, path: &Path) -> Result<PathBuf, MediaError> {
        let canonical = std::fs::canonicalize(path).map_err(|_| {
            MediaError::new(
                RefusalKind::Scope,
                "That file is outside the folders this session was granted access to.",
            )
            .with_subject(luma_media::redact::redact_path(&path.to_string_lossy()))
        })?;
        let registry = self.registry.read().map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The media registry is unavailable, so nothing can be opened.",
            )
        })?;
        registry.check_canonical_in_scope(&canonical)?;
        Ok(canonical)
    }

    /// Resolve `path` strictly within explicitly granted folder roots (used by
    /// directory walks like `list_media_files`, which must not walk single-file
    /// parent directories).
    pub fn resolve_within_granted_folder(&self, path: &Path) -> Result<PathBuf, MediaError> {
        let canonical = std::fs::canonicalize(path).map_err(|_| {
            MediaError::new(
                RefusalKind::Scope,
                "That folder has not been opened, so it cannot be listed.",
            )
            .with_subject(luma_media::redact::redact_path(&path.to_string_lossy()))
        })?;
        let allowed = self
            .registry
            .read()
            .map(|registry| registry.is_canonical_within_folder_root(&canonical))
            .unwrap_or(false);
        if allowed {
            return Ok(canonical);
        }
        Err(MediaError::new(
            RefusalKind::Scope,
            "That folder has not been opened, so it cannot be listed.",
        )
        .with_subject(luma_media::redact::redact_path(&path.to_string_lossy())))
    }

    /// Whether a path is inside a user-granted scope.
    pub fn is_within_granted_root(&self, path: &Path) -> bool {
        self.resolve_within_granted_root(path).is_ok()
    }

    /// Stop every running job.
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
// New sessions create and lock `.lease` inside a `.tmp-session-*` staging dir
// before atomically renaming to `session-*`, closing the create-then-lock race.
// Abandoned sessions are atomically renamed to `stale-*` and removed off the
// startup path so multi-GB leftover transcodes never delay first paint.
fn claim_session(jobs: &Path) -> (PathBuf, Option<std::fs::File>) {
    use std::fs::{self, File};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    let _ = fs::create_dir_all(jobs);
    let mut to_reap: Vec<PathBuf> = Vec::new();
    if let Ok(entries) = fs::read_dir(jobs) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("stale-") {
                to_reap.push(dir);
                continue;
            }
            if !name.starts_with("session-") {
                continue;
            }
            let Ok(lease) = File::options().write(true).open(dir.join(".lease")) else {
                continue;
            };
            if lease.try_lock().is_ok() {
                // Rename while holding lock (or release right before rename on Windows)
                // so no concurrent instance can reclaim or confuse this directory.
                let stale = jobs.join(format!(
                    "stale-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::Relaxed)
                ));
                #[cfg(windows)]
                drop(lease);
                let renamed = fs::rename(&dir, &stale).is_ok();
                #[cfg(not(windows))]
                drop(lease);
                if renamed {
                    to_reap.push(stale);
                } else {
                    to_reap.push(dir);
                }
            }
        }
    }

    if !to_reap.is_empty() {
        #[cfg(test)]
        for dir in to_reap {
            let _ = fs::remove_dir_all(dir);
        }
        #[cfg(not(test))]
        std::thread::spawn(move || {
            for dir in to_reap {
                let _ = fs::remove_dir_all(dir);
            }
        });
    }

    loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let staging = jobs.join(format!(".tmp-session-{}-{id}", std::process::id()));
        let final_dir = jobs.join(format!("session-{}-{id}", std::process::id()));
        if let Err(err) = fs::create_dir(&staging) {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                continue;
            }
            return (final_dir, None);
        }
        let lease = File::create_new(staging.join(".lease"))
            .ok()
            .filter(|f| f.try_lock().is_ok());
        if lease.is_none() {
            let _ = fs::remove_dir_all(&staging);
            return (final_dir, None);
        }
        // On Windows a locked handle inside staging prevents renaming the dir,
        // so fall back to direct creation of final_dir there.
        #[cfg(windows)]
        {
            drop(lease);
            let _ = fs::remove_dir_all(&staging);
            if let Err(err) = fs::create_dir(&final_dir) {
                if err.kind() == std::io::ErrorKind::AlreadyExists {
                    continue;
                }
                return (final_dir, None);
            }
            let win_lease = File::create_new(final_dir.join(".lease"))
                .ok()
                .filter(|f| f.try_lock().is_ok());
            return (final_dir, win_lease);
        }
        #[cfg(not(windows))]
        {
            if fs::rename(&staging, &final_dir).is_ok() {
                return (final_dir, lease);
            }
            drop(lease);
            let _ = fs::remove_dir_all(&staging);
        }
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
