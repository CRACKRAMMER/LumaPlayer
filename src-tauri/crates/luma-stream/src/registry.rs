//! The opaque-id registry: how a local file reaches the player without the
//! WebView ever being told where it is (§ 66 "File URL exposure").
//!
//! ## The design, and the alternative it rejects
//!
//! The obvious way to play a local file in a WebView is to hand it a
//! `file:///home/ana/movie.mkv`. That URL is resolved by the WebView in *its*
//! security context, against *its* rules, and the app cannot see or bound what
//! it read. § 67 asks for dangerous `file:` behaviour to be prevented, and the
//! only way to prevent a whole class is to never emit one.
//!
//! So local media is addressed by an opaque id. The renderer asks for
//! `<scheme>://media/<id>` or the authenticated loopback range server, this
//! registry turns the id back into the canonical path it registered, and the
//! bytes are read by the process that already has the user's authority. The
//! renderer never holds a path in media URLs and cannot register arbitrary
//! non-media files inside a granted folder.
//!
//! ## Cryptographic session IDs
//!
//! Each registration receives a 128-bit OS CSPRNG token (`getrandom`) plus a
//! monotonic counter, formatted as `m<32-hex><8-hex>`. IDs are unpredictable
//! across registrations and across sessions, safe for use over the loopback
//! range server as well as custom URI schemes.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use luma_media::error::{MediaError, RefusalKind};
use luma_media::path::assert_within_root;
use luma_media::redact::redact_path;

/// Sidecar text subtitle extensions allowed non-recursively beside a single
/// opened file without granting its parent folder recursively.
const SIDECAR_SUBTITLE_EXTENSIONS: [&str; 6] = ["srt", "vtt", "ass", "ssa", "lrc", "sub"];

/// Extensions permitted when registering a file discovered inside a recursively
/// granted folder root. Blocking arbitrary non-media files (`.env`, `.git/config`,
/// SSH keys, JSON configs) prevents a compromised renderer from exfiltrating
/// secrets that happen to share a folder tree with media.
const ALLOWED_ROOT_MEDIA_EXTENSIONS: &[&str] = &[
    // Video
    "mp4", "m4v", "mkv", "webm", "mov", "avi", "wmv", "asf", "flv", "f4v", "ts", "m2ts", "mts",
    "mpg", "mpeg", "mpe", "vob", "ogv", "3gp", "3g2", "rm", "rmvb", "divx", "mxf", "nut",
    // Audio
    "mp3", "m4a", "m4b", "aac", "flac", "wav", "ogg", "oga", "opus", "wma", "aif", "aiff", "alac",
    "ape", "wv", "mka", "ac3", "dts", // Images / artwork
    "jpg", "jpeg", "png", "webp", "gif", "avif", "bmp", // Subtitles & playlists
    "srt", "vtt", "ass", "ssa", "lrc", "sub", "m3u", "m3u8", "pls",
];

fn extension_lower(path: &Path) -> Option<String> {
    path.extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
}

fn is_sidecar_subtitle(path: &Path) -> bool {
    extension_lower(path).is_some_and(|ext| SIDECAR_SUBTITLE_EXTENSIONS.contains(&ext.as_str()))
}

/// Whether `path` carries a known media, image, subtitle, or playlist extension.
pub fn is_allowed_root_media_extension(path: &Path) -> bool {
    extension_lower(path).is_some_and(|ext| ALLOWED_ROOT_MEDIA_EXTENSIONS.contains(&ext.as_str()))
}

/// How a canonical path was authorized within the user's scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScopeGrant {
    /// Inside a recursively granted library folder root.
    FolderRoot,
    /// Explicitly granted as an exact single file by user gesture.
    ExactFile,
    /// Non-recursive sidecar subtitle adjacent to a granted single file.
    SidecarSubtitle,
}

/// A file the app has made readable, and the length it had when it was.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaEntry {
    /// Canonical path. Never leaves this process except as bytes on a stream.
    pub path: PathBuf,
    /// Size in bytes at registration.
    pub length: u64,
}

/// Maps opaque ids to files inside directories or exact files the user granted.
#[derive(Debug)]
pub struct MediaRegistry {
    /// Explicitly granted canonical recursive folder roots.
    roots: Vec<PathBuf>,
    /// Exact canonical files granted via single-file picks, drops, or CLI args.
    granted_files: HashSet<PathBuf>,
    /// Parent directories of single opened files where ONLY non-recursive
    /// sidecar subtitle files may be read/registered.
    sidecar_dirs: HashSet<PathBuf>,
    entries: HashMap<String, MediaEntry>,
    path_to_id: HashMap<PathBuf, String>,
    counter: u64,
}

impl Default for MediaRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaRegistry {
    /// A registry with no grants and no entries.
    pub fn new() -> Self {
        Self {
            roots: Vec::new(),
            granted_files: HashSet::new(),
            sidecar_dirs: HashSet::new(),
            entries: HashMap::new(),
            path_to_id: HashMap::new(),
            counter: 0,
        }
    }

    /// Grant read access to a directory tree, and return its canonical path.
    pub fn grant_root(&mut self, root: &Path) -> Result<PathBuf, MediaError> {
        let canonical = std::fs::canonicalize(root).map_err(|_| {
            MediaError::new(
                RefusalKind::Scope,
                "That folder could not be opened, so nothing under it can be granted.",
            )
            .with_subject(redact_path(&root.to_string_lossy()))
        })?;

        if !canonical.is_dir() {
            return Err(MediaError::new(
                RefusalKind::Scope,
                "Only a folder can be granted; a single file is registered on its own.",
            )
            .with_subject(redact_path(&canonical.to_string_lossy())));
        }

        self.grant_canonical_root(canonical.clone());
        Ok(canonical)
    }

    /// Insert an already-canonicalized, verified folder root without doing disk
    /// I/O under the registry lock.
    pub fn grant_canonical_root(&mut self, canonical: PathBuf) {
        if !self.roots.contains(&canonical) {
            self.roots.push(canonical);
        }
    }

    /// The directories granted this session.
    pub fn roots(&self) -> &[PathBuf] {
        &self.roots
    }

    /// Exact single files granted this session.
    pub fn granted_files(&self) -> Vec<PathBuf> {
        self.granted_files.iter().cloned().collect()
    }

    /// Grant access to one exact regular file (and non-recursive sidecar
    /// subtitles in its immediate parent directory) without granting the parent
    /// folder tree recursively.
    pub fn grant_file(&mut self, path: &Path) -> Result<PathBuf, MediaError> {
        let canonical = std::fs::canonicalize(path).map_err(|_| {
            MediaError::new(RefusalKind::Malformed, "The file could not be found.")
                .with_subject(redact_path(&path.to_string_lossy()))
        })?;
        let metadata = std::fs::metadata(&canonical).map_err(|_| {
            MediaError::new(RefusalKind::Malformed, "The file could not be read.")
                .with_subject(redact_path(&canonical.to_string_lossy()))
        })?;
        if !metadata.is_file() {
            return Err(MediaError::new(
                RefusalKind::Malformed,
                "Only a file can be opened directly.",
            )
            .with_subject(redact_path(&canonical.to_string_lossy())));
        }
        self.grant_canonical_file(canonical.clone());
        Ok(canonical)
    }

    /// Insert an already-canonicalized, verified regular file grant without
    /// doing disk I/O under the registry lock.
    pub fn grant_canonical_file(&mut self, canonical: PathBuf) {
        if let Some(parent) = canonical.parent() {
            self.sidecar_dirs.insert(parent.to_path_buf());
        }
        self.granted_files.insert(canonical);
    }

    /// Revoke a previously granted folder root and drop any active entries no
    /// longer covered by another root or exact file grant.
    pub fn revoke_root(&mut self, root: &Path) -> bool {
        let canonical = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let before = self.roots.len();
        self.roots.retain(|r| r != &canonical && r != root);
        let removed = self.roots.len() != before;
        if removed {
            self.prune_revoked_entries();
        }
        removed
    }

    /// Revoke a previously granted single file, recompute sidecar directories,
    /// and drop its active entry unless covered by a granted folder root.
    pub fn revoke_file(&mut self, path: &Path) -> bool {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let removed = self.granted_files.remove(&canonical) || self.granted_files.remove(path);
        if removed {
            self.recompute_sidecar_dirs();
            self.prune_revoked_entries();
        }
        removed
    }

    /// Revoke all granted roots, granted files, and active registrations.
    pub fn clear_all_grants(&mut self) {
        self.roots.clear();
        self.granted_files.clear();
        self.sidecar_dirs.clear();
        self.entries.clear();
        self.path_to_id.clear();
    }

    fn recompute_sidecar_dirs(&mut self) {
        self.sidecar_dirs.clear();
        for file in &self.granted_files {
            if let Some(parent) = file.parent() {
                self.sidecar_dirs.insert(parent.to_path_buf());
            }
        }
    }

    fn prune_revoked_entries(&mut self) {
        let to_remove: Vec<(String, PathBuf)> = self
            .entries
            .iter()
            .filter(|(_, entry)| self.classify_canonical(&entry.path).is_none())
            .map(|(id, entry)| (id.clone(), entry.path.clone()))
            .collect();
        for (id, path) in to_remove {
            self.entries.remove(&id);
            self.path_to_id.remove(&path);
        }
    }

    /// Pure in-memory scope classification on an already-canonical path (zero
    /// filesystem syscalls).
    pub fn classify_canonical(&self, canonical: &Path) -> Option<ScopeGrant> {
        if self.granted_files.contains(canonical) {
            return Some(ScopeGrant::ExactFile);
        }
        if self.roots.iter().any(|root| canonical.starts_with(root)) {
            return Some(ScopeGrant::FolderRoot);
        }
        if is_sidecar_subtitle(canonical)
            && canonical
                .parent()
                .is_some_and(|parent| self.sidecar_dirs.contains(parent))
        {
            return Some(ScopeGrant::SidecarSubtitle);
        }
        None
    }

    /// Check whether an already-canonical path lies inside an explicit folder
    /// root (for directory listing, which must not walk single-file parents).
    pub fn is_canonical_within_folder_root(&self, canonical: &Path) -> bool {
        self.roots.iter().any(|root| canonical.starts_with(root))
    }

    /// Verify an already-canonical path is within user scope, refusing outside
    /// paths with `RefusalKind::Scope`.
    pub fn check_canonical_in_scope(&self, canonical: &Path) -> Result<ScopeGrant, MediaError> {
        self.classify_canonical(canonical).ok_or_else(|| {
            MediaError::new(
                RefusalKind::Scope,
                "That file is outside the folders this session was granted access to.",
            )
            .with_subject(redact_path(&canonical.to_string_lossy()))
        })
    }

    /// Resolve `path` and verify it lies inside an explicit user folder root,
    /// matches an exact granted file, or is a non-recursive sidecar subtitle in
    /// the immediate directory of a granted file.
    ///
    /// Canonicalises `path` once against the already-canonical stored roots
    /// rather than re-canonicalising every root on each lookup.
    pub fn resolve_within_user_scope(&self, path: &Path) -> Result<PathBuf, MediaError> {
        let canonical = std::fs::canonicalize(path).map_err(|_| {
            MediaError::new(
                RefusalKind::Scope,
                "That file is outside the folders this session was granted access to.",
            )
            .with_subject(redact_path(&path.to_string_lossy()))
        })?;
        self.check_canonical_in_scope(&canonical)?;
        Ok(canonical)
    }

    /// Register a file created by Luma itself inside `session_dir`.
    ///
    /// Keeps `session_dir` completely outside user-reachable `roots`, so
    /// renderer calls to `register_media` cannot register `.lease` or internal
    /// cache artefacts.
    pub fn register_derived(
        &mut self,
        session_dir: &Path,
        path: &Path,
    ) -> Result<String, MediaError> {
        let canonical = assert_within_root(session_dir, path)?;
        let metadata = std::fs::metadata(&canonical).map_err(|_| {
            MediaError::new(RefusalKind::Malformed, "The file could not be read.")
                .with_subject(redact_path(&canonical.to_string_lossy()))
        })?;
        if !metadata.is_file() {
            return Err(MediaError::new(
                RefusalKind::Malformed,
                "Only a file can be streamed. A folder has no bytes.",
            )
            .with_subject(redact_path(&canonical.to_string_lossy())));
        }
        self.insert_canonical_verified(canonical, metadata.len())
    }

    /// Register an already-canonicalized, regular file (whose size was read
    /// outside the registry lock). Enforces user scope and, for files accessed
    /// via a recursive folder root, requires a known media/subtitle/playlist
    /// extension.
    pub fn register_canonical(
        &mut self,
        canonical: PathBuf,
        length: u64,
    ) -> Result<String, MediaError> {
        if self.roots.is_empty() && self.granted_files.is_empty() {
            return Err(MediaError::new(
                RefusalKind::Scope,
                "No folder has been granted yet, so there is nothing to read from.",
            ));
        }

        let grant = self.check_canonical_in_scope(&canonical)?;
        if grant == ScopeGrant::FolderRoot && !is_allowed_root_media_extension(&canonical) {
            return Err(MediaError::new(
                RefusalKind::Unsupported,
                "Only media, subtitle, and playlist files inside a library folder can be opened.",
            )
            .with_subject(redact_path(&canonical.to_string_lossy())));
        }

        self.insert_canonical_verified(canonical, length)
    }

    /// Register a file and return the id it is reachable by.
    pub fn register(&mut self, path: &Path) -> Result<String, MediaError> {
        if self.roots.is_empty() && self.granted_files.is_empty() {
            return Err(MediaError::new(
                RefusalKind::Scope,
                "No folder has been granted yet, so there is nothing to read from.",
            ));
        }

        let canonical = self.resolve_within_user_scope(path)?;
        let metadata = std::fs::metadata(&canonical).map_err(|_| {
            MediaError::new(RefusalKind::Malformed, "The file could not be read.")
                .with_subject(redact_path(&canonical.to_string_lossy()))
        })?;
        if !metadata.is_file() {
            return Err(MediaError::new(
                RefusalKind::Malformed,
                "Only a file can be streamed. A folder has no bytes.",
            )
            .with_subject(redact_path(&canonical.to_string_lossy())));
        }
        self.register_canonical(canonical, metadata.len())
    }

    fn insert_canonical_verified(
        &mut self,
        canonical: PathBuf,
        length: u64,
    ) -> Result<String, MediaError> {
        if let Some(id) = self.path_to_id.get(&canonical) {
            return Ok(id.clone());
        }

        let id = self.mint()?;
        self.path_to_id.insert(canonical.clone(), id.clone());
        self.entries.insert(
            id.clone(),
            MediaEntry {
                path: canonical,
                length,
            },
        );
        Ok(id)
    }

    /// The file an id refers to, if it is still registered.
    pub fn resolve(&self, id: &str) -> Option<&MediaEntry> {
        self.entries.get(id)
    }

    /// Stop serving an id. Returns whether it was there.
    pub fn forget(&mut self, id: &str) -> bool {
        if let Some(entry) = self.entries.remove(id) {
            self.path_to_id.remove(&entry.path);
            true
        } else {
            false
        }
    }

    /// Drop every registration. Called when playback ends, not between tracks.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.path_to_id.clear();
    }

    /// How many files are registered. For diagnostics, not for the UI.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether nothing is registered. Pairs with [`Self::len`].
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Mint a 128-bit OS-CSPRNG opaque id plus a monotonic counter.
    fn mint(&mut self) -> Result<String, MediaError> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| {
            MediaError::new(
                RefusalKind::Tool,
                "The operating system random generator is unavailable.",
            )
        })?;
        self.counter = self.counter.wrapping_add(1);
        let mut out = String::with_capacity(1 + 32 + 8);
        out.push('m');
        for byte in random {
            use std::fmt::Write;
            let _ = write!(&mut out, "{byte:02x}");
        }
        use std::fmt::Write;
        let _ = write!(&mut out, "{:08x}", self.counter as u32);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("luma-registry-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(&dir).unwrap()
    }

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn a_registered_file_resolves_back_to_its_canonical_path() {
        let root = scratch("basic");
        let file = write(&root, "movie.mkv", b"0123456789");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        let id = registry.register(&file).unwrap();

        let entry = registry.resolve(&id).expect("the id should resolve");
        assert_eq!(entry.path, fs::canonicalize(&file).unwrap());
        assert_eq!(entry.length, 10);
        assert_eq!(registry.len(), 1);
    }

    #[test]
    fn an_unregistered_id_resolves_to_nothing() {
        let root = scratch("unknown");
        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();

        assert!(registry.resolve("m0000000000000000deadbeef").is_none());
        assert!(registry.resolve("").is_none());
        assert!(registry.resolve("../etc/passwd").is_none());
    }

    #[test]
    fn registering_outside_every_root_is_refused() {
        let root = scratch("inside");
        let outside = scratch("outside");
        let file = write(&outside, "secret.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();

        let err = registry.register(&file).unwrap_err();
        assert_eq!(err.kind, RefusalKind::Scope);
        assert_eq!(registry.len(), 0, "a refused file must not be registered");
    }

    #[test]
    fn non_media_files_inside_a_granted_folder_cannot_be_registered() {
        let root = scratch("non-media");
        let env_file = write(&root, ".env", b"API_KEY=secret");
        let key_file = write(&root, "id_rsa", b"PRIVATE KEY");
        let txt_file = write(&root, "notes.txt", b"hello");
        let sub_file = write(
            &root,
            "caption.srt",
            b"1\n00:00:00,000 --> 00:00:01,000\nHi\n",
        );

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();

        for secret in [&env_file, &key_file, &txt_file] {
            let err = registry.register(secret).unwrap_err();
            assert_eq!(
                err.kind,
                RefusalKind::Unsupported,
                "{secret:?} must not be registerable from a folder root"
            );
        }
        assert!(registry.register(&sub_file).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_root_cannot_be_registered() {
        let root = scratch("link-root");
        let outside = scratch("link-outside");
        let secret = write(&outside, "secret.mkv", b"x");
        let link = root.join("innocent.mkv");
        std::os::unix::fs::symlink(&secret, &link).unwrap();

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();

        let err = registry.register(&link).unwrap_err();
        assert_eq!(err.kind, RefusalKind::Scope);
    }

    #[test]
    fn a_relative_traversal_is_refused_without_revealing_whether_it_exists() {
        let root = scratch("dotdot");
        write(&root, "real.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();

        let escaping = root.join("..").join("elsewhere.mkv");
        let missing = root.join("no-such-file.mkv");
        let real = root.join("real.mkv");

        let outside = registry.register(&escaping).unwrap_err();
        let absent = registry.register(&missing).unwrap_err();

        assert_eq!(outside.kind, RefusalKind::Scope);
        assert_eq!(outside.kind, absent.kind);
        assert!(registry.register(&real).is_ok());
    }

    #[test]
    fn registering_before_any_root_is_refused() {
        let root = scratch("nogrant");
        let file = write(&root, "movie.mkv", b"x");

        let mut registry = MediaRegistry::new();
        assert_eq!(
            registry.register(&file).unwrap_err().kind,
            RefusalKind::Scope
        );
    }

    #[test]
    fn a_folder_cannot_be_registered_as_media() {
        let root = scratch("folder");
        let nested = root.join("sub");
        fs::create_dir_all(&nested).unwrap();

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        assert_eq!(
            registry.register(&nested).unwrap_err().kind,
            RefusalKind::Malformed
        );
    }

    #[test]
    fn granting_a_file_rather_than_a_folder_is_refused() {
        let root = scratch("grantfile");
        let file = write(&root, "movie.mkv", b"x");

        let mut registry = MediaRegistry::new();
        assert_eq!(
            registry.grant_root(&file).unwrap_err().kind,
            RefusalKind::Scope
        );
    }

    #[test]
    fn a_missing_root_is_refused_rather_than_granted() {
        let mut registry = MediaRegistry::new();
        let missing = std::env::temp_dir().join("luma-does-not-exist-9d2f");
        assert_eq!(
            registry.grant_root(&missing).unwrap_err().kind,
            RefusalKind::Scope
        );
        assert!(registry.roots().is_empty());
    }

    #[test]
    fn a_file_may_be_registered_through_any_granted_root() {
        let outer = scratch("nested-outer");
        let inner = outer.join("inner");
        fs::create_dir_all(&inner).unwrap();
        let file = write(&inner, "movie.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&outer).unwrap();
        registry.grant_root(&inner).unwrap();
        assert!(registry.register(&file).is_ok());
    }

    #[test]
    fn granting_the_same_root_twice_keeps_one_copy() {
        let root = scratch("dupe");
        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        registry.grant_root(&root).unwrap();
        assert_eq!(registry.roots().len(), 1);
    }

    #[test]
    fn revoking_a_root_or_file_drops_active_registrations() {
        let root = scratch("revoke");
        let file = write(&root, "movie.mkv", b"x");
        let sub = write(&root, "movie.srt", b"1\n");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        let id = registry.register(&file).unwrap();
        assert!(registry.revoke_root(&root));
        assert!(registry.resolve(&id).is_none());
        assert!(registry.register(&file).is_err());

        registry.grant_file(&file).unwrap();
        let file_id = registry.register(&file).unwrap();
        let sub_id = registry.register(&sub).unwrap();
        assert!(registry.revoke_file(&file));
        assert!(registry.resolve(&file_id).is_none());
        assert!(registry.resolve(&sub_id).is_none());
        assert!(registry.register(&sub).is_err());
    }

    #[test]
    fn registering_the_same_file_twice_returns_the_same_id() {
        let root = scratch("stable");
        let file = write(&root, "movie.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        let first = registry.register(&file).unwrap();
        let second = registry.register(&file).unwrap();

        assert_eq!(first, second);
        assert_eq!(registry.len(), 1);
    }

    #[test]
    fn ids_are_distinct_csprng_tokens_and_not_sequential() {
        let root = scratch("ids");
        let a = write(&root, "a.mkv", b"x");
        let b = write(&root, "b.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        let (id_a, id_b) = (
            registry.register(&a).unwrap(),
            registry.register(&b).unwrap(),
        );

        assert_ne!(id_a, id_b);
        assert_eq!(id_a.len(), 41);
        assert!(id_a.starts_with('m'));
        assert!(id_a[1..]
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn ids_differ_between_sessions() {
        let root = scratch("sessions");
        let file = write(&root, "movie.mkv", b"x");

        let mut first = MediaRegistry::new();
        first.grant_root(&root).unwrap();
        let mut second = MediaRegistry::new();
        second.grant_root(&root).unwrap();

        assert_ne!(
            first.register(&file).unwrap(),
            second.register(&file).unwrap()
        );
    }

    #[test]
    fn forgetting_an_id_stops_it_resolving() {
        let root = scratch("forget");
        let file = write(&root, "movie.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        let id = registry.register(&file).unwrap();

        assert!(registry.forget(&id));
        assert!(registry.resolve(&id).is_none());
        assert!(!registry.forget(&id));
    }

    #[test]
    fn clearing_drops_every_registration_but_keeps_the_grants() {
        let root = scratch("clear");
        let file = write(&root, "movie.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        registry.register(&file).unwrap();

        registry.clear();
        assert!(registry.is_empty());
        assert!(registry.resolve("anything").is_none());
        assert_eq!(registry.roots().len(), 1);
        assert!(registry.register(&file).is_ok());
    }

    #[test]
    fn a_refusal_names_no_path() {
        let root = scratch("redact");
        let outside = scratch("redact-outside");
        let file = write(&outside, "confidential-holiday.mkv", b"x");

        let mut registry = MediaRegistry::new();
        registry.grant_root(&root).unwrap();
        let err = registry.register(&file).unwrap_err();

        let rendered = err.to_string();
        assert!(!rendered.contains("confidential"), "{rendered}");
        assert!(!rendered.contains("holiday"), "{rendered}");
        assert!(
            !rendered.contains(&outside.to_string_lossy().to_string()),
            "{rendered}"
        );
        assert!(err.subject.as_deref().unwrap().starts_with("media#"));
    }
}
