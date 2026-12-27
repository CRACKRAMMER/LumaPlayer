//! Persistent user-approved desktop folder and single-file grants.
//!
//! Stores canonical paths granted by native dialogs, OS drag-and-drop, and CLI
//! launches in `<app_local_data_dir>/grants.v1.json` with atomic writes and
//! symlink-drift verification at startup.
//!
//! ## Security invariants
//!
//! - **Rust is the sole writer.** The renderer can never supply an arbitrary
//!   path to persist; grants enter only through OS dialogs, drops, and launch
//!   arguments.
//! - **No symlink escalation across restarts.** Every persisted path is
//!   re-canonicalised on startup; if the canonical target no longer equals the
//!   stored canonical path (e.g. a directory was replaced by a symlink), it is
//!   refused rather than silently granted.
//! - **Graceful missing-volume handling.** Unplugged drives or temporarily
//!   unavailable folders do not crash startup and are not destructively erased;
//!   they are tracked with `available = false` so the UI can show reconnect or
//!   remove actions.
//! - **Privacy switch.** Only the opt-out survives a restart. Grants made
//!   while disabled stay session-only even when the user opts back in.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use luma_stream::MediaRegistry;
use serde::{Deserialize, Serialize};

use crate::protocol::open_regular_nofollow;

const GRANTS_VERSION: u32 = 1;
const GRANTS_FILENAME: &str = "grants.v1.json";
const MAX_PERSISTED_FOLDERS: usize = 128;
const MAX_PERSISTED_FILES: usize = 500;
const MAX_GRANTS_FILE_BYTES: u64 = 1024 * 1024;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedEntry {
    path: String,
    #[serde(default)]
    granted_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedGrantsFile {
    version: u32,
    #[serde(default = "default_true")]
    persist_grants: bool,
    #[serde(default)]
    folders: Vec<PersistedEntry>,
    #[serde(default)]
    files: Vec<PersistedEntry>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone)]
struct TrackedGrant {
    remember: bool,
    path: String,
    granted_at_ms: u64,
    available: bool,
}

/// One persisted or active granted path reported to the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantedPathStatus {
    /// Canonical path.
    pub path: String,
    /// Display name (leaf folder or file name).
    pub name: String,
    /// Whether the path was verified available and is active in `MediaRegistry`.
    pub available: bool,
    /// Epoch milliseconds when this grant was most recently approved.
    pub granted_at_ms: u64,
}

/// Snapshot of desktop grant persistence and active/missing grants.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantedStateReport {
    /// Whether newly granted folders and opened files are remembered across launches.
    pub persist_grants: bool,
    /// Remembered or active library folders.
    pub folders: Vec<GrantedPathStatus>,
    /// Remembered or active recent single files.
    pub files: Vec<GrantedPathStatus>,
}

#[derive(Debug, Clone)]
struct StoreInner {
    persist_grants: bool,
    folders: Vec<TrackedGrant>,
    files: Vec<TrackedGrant>,
}

/// Manages disk persistence for user-granted folders and single files.
pub struct GrantStore {
    file_path: Option<PathBuf>,
    inner: Mutex<StoreInner>,
}

impl GrantStore {
    /// Create an in-memory-only grant store (used by unit tests).
    pub fn ephemeral() -> Self {
        Self {
            file_path: None,
            inner: Mutex::new(StoreInner {
                persist_grants: true,
                folders: Vec::new(),
                files: Vec::new(),
            }),
        }
    }

    /// Load persisted grants from `<data_dir>/grants.v1.json`, verify each
    /// entry against the live filesystem, and hydrate `registry`.
    pub fn load_into(data_dir: Option<PathBuf>, registry: &mut MediaRegistry) -> Self {
        let Some(dir) = data_dir else {
            return Self::ephemeral();
        };
        let file_path = dir.join(GRANTS_FILENAME);
        let parsed = read_grants_file(&file_path);

        let Some(doc) = parsed else {
            return Self {
                file_path: Some(file_path),
                inner: Mutex::new(StoreInner {
                    persist_grants: true,
                    folders: Vec::new(),
                    files: Vec::new(),
                }),
            };
        };

        if !doc.persist_grants {
            return Self {
                file_path: Some(file_path),
                inner: Mutex::new(StoreInner {
                    persist_grants: false,
                    folders: Vec::new(),
                    files: Vec::new(),
                }),
            };
        }

        let mut folders = Vec::new();
        for entry in doc.folders.into_iter().take(MAX_PERSISTED_FOLDERS) {
            if entry.path.is_empty()
                || folders
                    .iter()
                    .any(|existing: &TrackedGrant| existing.path == entry.path)
            {
                continue;
            }
            let p = Path::new(&entry.path);
            match std::fs::canonicalize(p) {
                Ok(canonical) if canonical.is_dir() => {
                    if canonical == p {
                        registry.grant_canonical_root(canonical);
                        folders.push(TrackedGrant {
                            remember: true,
                            path: entry.path,
                            granted_at_ms: entry.granted_at_ms,
                            available: true,
                        });
                    }
                    // Symlink drift (`canonical != stored`): silently refuse.
                }
                Ok(_) => {
                    // Path now points to a non-directory; do not grant.
                }
                Err(_) => {
                    // Missing/unmounted drive: remember as unavailable without granting.
                    folders.push(TrackedGrant {
                        remember: true,
                        path: entry.path,
                        granted_at_ms: entry.granted_at_ms,
                        available: false,
                    });
                }
            }
        }

        let mut files = Vec::new();
        for entry in doc.files.into_iter().take(MAX_PERSISTED_FILES) {
            if entry.path.is_empty()
                || files
                    .iter()
                    .any(|existing: &TrackedGrant| existing.path == entry.path)
            {
                continue;
            }
            let p = Path::new(&entry.path);
            match std::fs::canonicalize(p) {
                Ok(canonical) if canonical.is_file() => {
                    if canonical == p {
                        registry.grant_canonical_file(canonical);
                        files.push(TrackedGrant {
                            remember: true,
                            path: entry.path,
                            granted_at_ms: entry.granted_at_ms,
                            available: true,
                        });
                    }
                }
                Ok(_) => {}
                Err(_) => {
                    files.push(TrackedGrant {
                        remember: true,
                        path: entry.path,
                        granted_at_ms: entry.granted_at_ms,
                        available: false,
                    });
                }
            }
        }

        Self {
            file_path: Some(file_path),
            inner: Mutex::new(StoreInner {
                persist_grants: true,
                folders,
                files,
            }),
        }
    }

    /// Keep the mutation and its atomic replacement in a single critical
    /// section. A delayed writer must never restore paths after a revocation.
    fn update<T>(&self, change: impl FnOnce(&mut StoreInner) -> T) -> std::io::Result<T> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| std::io::Error::other("Grant store unavailable"))?;
        let mut next = inner.clone();
        let value = change(&mut next);
        if let Some(path) = &self.file_path {
            if next.persist_grants || inner.persist_grants {
                atomic_write_json(path, &serialize_inner(&next))?;
            }
        }
        *inner = next;
        Ok(value)
    }

    /// Batch a multiple-file selection into one durable write. A read-only
    /// data directory must not prevent opening media for this session.
    pub fn record_files(&self, paths: &[PathBuf]) {
        self.record(paths, false);
    }

    /// Record a canonical folder returned by the native picker.
    pub fn record_folder(&self, canonical: &Path) {
        self.record(&[canonical.to_path_buf()], true);
    }

    fn record(&self, paths: &[PathBuf], folder: bool) {
        if paths.is_empty() {
            return;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        let remember = inner.persist_grants;
        let (entries, limit) = if folder {
            (&mut inner.folders, MAX_PERSISTED_FOLDERS)
        } else {
            (&mut inner.files, MAX_PERSISTED_FILES)
        };
        let now = now_ms();
        for path in paths {
            // A lossy UTF-8 path could grant a *different* file on restart.
            let Some(key) = path.to_str() else {
                continue;
            };
            entries.retain(|entry| entry.path != key);
            entries.push(TrackedGrant {
                path: key.to_owned(),
                granted_at_ms: now,
                available: true,
                remember,
            });
            if entries.len() > limit {
                entries.remove(0);
            }
        }
        if remember {
            if let Some(path) = &self.file_path {
                if let Err(err) = atomic_write_json(path, &serialize_inner(&inner)) {
                    eprintln!("Luma could not persist grants: {}", err.kind());
                }
            }
        }
    }

    /// Remove an entry even if the original volume is currently unavailable.
    pub fn remove(&self, path: &Path, folder: bool) -> std::io::Result<bool> {
        let canonical = std::fs::canonicalize(path).ok();
        self.update(|inner| {
            let entries = if folder {
                &mut inner.folders
            } else {
                &mut inner.files
            };
            let before = entries.len();
            entries.retain(|entry| {
                let candidate = Path::new(&entry.path);
                candidate != path && canonical.as_deref() != Some(candidate)
            });
            entries.len() != before
        })
    }

    /// Clear all tracked paths, preserving the user's opt-out.
    pub fn clear(&self) -> std::io::Result<()> {
        self.update(|inner| {
            inner.folders.clear();
            inner.files.clear();
        })
    }

    /// Replace the persisted grants with a path-free opt-out on disable.
    pub fn set_persist_grants(&self, enabled: bool) -> std::io::Result<()> {
        self.update(|inner| {
            inner.persist_grants = enabled;
            if !enabled {
                for grant in inner.folders.iter_mut().chain(&mut inner.files) {
                    grant.remember = false;
                }
            }
        })
    }

    /// Current persistence setting and tracked folders/files.
    pub fn report(&self) -> GrantedStateReport {
        let Ok(inner) = self.inner.lock() else {
            return GrantedStateReport {
                persist_grants: true,
                folders: Vec::new(),
                files: Vec::new(),
            };
        };
        GrantedStateReport {
            persist_grants: inner.persist_grants,
            folders: inner
                .folders
                .iter()
                .map(|entry| GrantedPathStatus {
                    name: leaf_name(&entry.path),
                    path: entry.path.clone(),
                    available: entry.available,
                    granted_at_ms: entry.granted_at_ms,
                })
                .collect(),
            files: inner
                .files
                .iter()
                .rev()
                .map(|entry| GrantedPathStatus {
                    name: leaf_name(&entry.path),
                    path: entry.path.clone(),
                    available: entry.available,
                    granted_at_ms: entry.granted_at_ms,
                })
                .collect(),
        }
    }
}

fn serialize_inner(inner: &StoreInner) -> PersistedGrantsFile {
    PersistedGrantsFile {
        version: GRANTS_VERSION,
        persist_grants: inner.persist_grants,
        folders: inner
            .folders
            .iter()
            .filter(|entry| inner.persist_grants && entry.remember)
            .map(|entry| PersistedEntry {
                path: entry.path.clone(),
                granted_at_ms: entry.granted_at_ms,
            })
            .collect(),
        files: inner
            .files
            .iter()
            .filter(|entry| inner.persist_grants && entry.remember)
            .map(|entry| PersistedEntry {
                path: entry.path.clone(),
                granted_at_ms: entry.granted_at_ms,
            })
            .collect(),
    }
}

fn read_grants_file(path: &Path) -> Option<PersistedGrantsFile> {
    let file = open_regular_nofollow(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_GRANTS_FILE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_GRANTS_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_GRANTS_FILE_BYTES {
        return None;
    }
    let parsed: PersistedGrantsFile = serde_json::from_slice(&bytes).ok()?;
    if parsed.version != GRANTS_VERSION {
        return None;
    }
    Some(parsed)
}

fn atomic_write_json(target: &Path, doc: &PersistedGrantsFile) -> std::io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "grants path has no parent",
        )
    })?;
    std::fs::create_dir_all(parent)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
    }

    let bytes = serde_json::to_vec_pretty(doc)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;

    if bytes.len() as u64 > MAX_GRANTS_FILE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Grant file is too large",
        ));
    }
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(
        "{GRANTS_FILENAME}.tmp.{}.{seq}",
        std::process::id()
    ));

    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let mut file = options.open(&tmp)?;
    let write_res = (|| -> std::io::Result<()> {
        file.write_all(&bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    drop(file);

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }

    if let Err(err) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn leaf_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("luma-grants-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    #[test]
    fn persists_and_hydrates_folders_and_files_across_restarts() {
        let base = scratch("roundtrip");
        let data = base.join("data");
        let videos = base.join("Videos");
        let clip = base.join("clip.mp4");
        std::fs::create_dir_all(&videos).unwrap();
        std::fs::write(&clip, b"video").unwrap();

        let mut reg1 = MediaRegistry::new();
        let store1 = GrantStore::load_into(Some(data.clone()), &mut reg1);
        let canon_videos = reg1.grant_root(&videos).unwrap();
        store1.record_folder(&canon_videos);
        let canon_clip = reg1.grant_file(&clip).unwrap();
        store1.record_files(&[canon_clip]);
        assert!(data.join(GRANTS_FILENAME).is_file());

        // Simulate restart: brand-new MediaRegistry hydrated from disk.
        let mut reg2 = MediaRegistry::new();
        let store2 = GrantStore::load_into(Some(data.clone()), &mut reg2);
        assert_eq!(reg2.roots(), std::slice::from_ref(&canon_videos));
        assert!(reg2.register(&clip).is_ok());

        let report = store2.report();
        assert!(report.persist_grants);
        assert_eq!(report.folders.len(), 1);
        assert!(report.folders[0].available);
        assert_eq!(report.files.len(), 1);
        assert!(report.files[0].available);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn missing_folder_is_tracked_as_unavailable_without_crashing_or_granting() {
        let base = scratch("missing");
        let data = base.join("data");
        let videos = base.join("ExternalDrive");
        std::fs::create_dir_all(&videos).unwrap();

        let mut reg1 = MediaRegistry::new();
        let store1 = GrantStore::load_into(Some(data.clone()), &mut reg1);
        let canon = reg1.grant_root(&videos).unwrap();
        store1.record_folder(&canon);

        // Simulate drive unplugged before next launch.
        std::fs::remove_dir_all(&videos).unwrap();

        let mut reg2 = MediaRegistry::new();
        let store2 = GrantStore::load_into(Some(data.clone()), &mut reg2);
        assert!(reg2.roots().is_empty());
        let report = store2.report();
        assert_eq!(report.folders.len(), 1);
        assert!(!report.folders[0].available);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_redirected_folder_is_refused_on_restart() {
        let base = scratch("symlink-drift");
        let data = base.join("data");
        let videos = base.join("Videos");
        let secret = base.join("Secret");
        std::fs::create_dir_all(&videos).unwrap();
        std::fs::create_dir_all(&secret).unwrap();

        let mut reg1 = MediaRegistry::new();
        let store1 = GrantStore::load_into(Some(data.clone()), &mut reg1);
        let canon = reg1.grant_root(&videos).unwrap();
        store1.record_folder(&canon);

        // Replace directory with a symlink pointing elsewhere before restart.
        std::fs::remove_dir_all(&videos).unwrap();
        std::os::unix::fs::symlink(&secret, &videos).unwrap();

        let mut reg2 = MediaRegistry::new();
        let store2 = GrantStore::load_into(Some(data.clone()), &mut reg2);
        assert!(reg2.roots().is_empty());
        assert!(store2.report().folders.is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn disabling_persistence_erases_paths_and_survives_clear_and_restart() {
        let base = scratch("privacy");
        let data = base.join("data");
        let videos = base.join("Videos");
        std::fs::create_dir_all(&videos).unwrap();

        let mut reg = MediaRegistry::new();
        let store = GrantStore::load_into(Some(data.clone()), &mut reg);
        let canon = reg.grant_root(&videos).unwrap();
        store.record_folder(&canon);
        assert!(data.join(GRANTS_FILENAME).exists());

        store.set_persist_grants(false).unwrap();
        assert!(!store.report().persist_grants);
        assert_eq!(store.report().folders.len(), 1);
        let clip = base.join("private.mp4");
        std::fs::write(&clip, b"video").unwrap();
        store.record_files(std::slice::from_ref(&clip));
        let marker = read_grants_file(&data.join(GRANTS_FILENAME)).unwrap();
        assert!(!marker.persist_grants);
        assert!(marker.files.is_empty() && marker.folders.is_empty());
        let mut next_reg = MediaRegistry::new();
        let next = GrantStore::load_into(Some(data.clone()), &mut next_reg);
        assert!(!next.report().persist_grants);
        assert!(next_reg.roots().is_empty() && next_reg.granted_files().is_empty());
        next.record_files(std::slice::from_ref(&clip));
        next.clear().unwrap();
        let reloaded = GrantStore::load_into(Some(data.clone()), &mut MediaRegistry::new());
        assert!(!reloaded.report().persist_grants);
        reloaded.record_files(std::slice::from_ref(&clip));
        reloaded.set_persist_grants(true).unwrap();
        reloaded.record_folder(&canon);
        let final_doc = read_grants_file(&data.join(GRANTS_FILENAME)).unwrap();
        assert!(final_doc.persist_grants && final_doc.files.is_empty());
        assert_eq!(final_doc.folders.len(), 1);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn failed_updates_are_reported_and_remain_retryable() {
        let base = scratch("write-failure");
        let target = base.join(GRANTS_FILENAME);
        let store = GrantStore::load_into(Some(base.clone()), &mut MediaRegistry::new());
        store.record_folder(&base);
        std::fs::remove_file(&target).unwrap();
        std::fs::create_dir(&target).unwrap();
        assert!(store.set_persist_grants(false).is_err());
        assert!(store.remove(&base, true).is_err());
        assert!(store.clear().is_err());
        assert!(store.report().persist_grants);
        assert_eq!(store.report().folders.len(), 1);
        std::fs::remove_dir(&target).unwrap();
        assert!(store.remove(&base, true).unwrap());
        assert!(read_grants_file(&target).unwrap().folders.is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_grants_never_turn_into_a_different_path() {
        use std::os::unix::ffi::OsStringExt;
        let base = scratch("utf8");
        let store = GrantStore::load_into(Some(base.clone()), &mut MediaRegistry::new());
        store.record_files(&[base.join(std::ffi::OsString::from_vec(vec![0xff]))]);
        assert!(store.report().files.is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }
}
