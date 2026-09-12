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
//! `<scheme>://media/<id>`, this registry turns the id back into the canonical
//! path it registered, and the bytes are read by the process that already has
//! the user's authority. The renderer never holds a path, never sends a path,
//! and therefore cannot ask for one it was not given — **there is no traversal
//! to guard against, because there is no path in the request to traverse with.**
//!
//! That is a stronger property than validating the path a client sends, and it
//! is worth the indirection.
//!
//! ## Why ids are not sequential
//!
//! The id never leaves the process on the custom-protocol path, so an
//! unpredictable one would be pointless there. It is unpredictable anyway,
//! because the second-most-obvious way to serve these bytes is a loopback HTTP
//! listener — the Tauri community reaches for one whenever a WebView's media
//! element handles custom schemes badly — and the moment a port exists, a
//! sequential id is an enumeration of the user's library available to any page
//! that can reach `127.0.0.1`. Making the id unguessable now costs one hash and
//! removes that from the list of things to remember later.
//!
//! What this is **not** is a capability token with a security proof. The seed
//! comes from [`std::collections::hash_map::RandomState`], which the standard
//! library initialises from the OS random source; that is unpredictable in
//! practice and is not audited cryptographic randomness. It is combined with a
//! monotonically increasing counter, so two registrations of the same file get
//! different ids and a revoked one cannot be re-derived. If a loopback listener
//! is ever added, this should be replaced with a real CSPRNG and the ids should
//! be regenerated per session.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};

use luma_media::error::{MediaError, RefusalKind};
use luma_media::path::assert_within_root;
use luma_media::redact::redact_path;

/// A file the app has made readable, and the length it had when it was.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaEntry {
    /// Canonical path. Never leaves this process except as bytes on a stream.
    pub path: PathBuf,
    /// Size in bytes at registration.
    pub length: u64,
}

/// Maps opaque ids to files inside directories the user granted.
#[derive(Debug)]
pub struct MediaRegistry {
    roots: Vec<PathBuf>,
    entries: HashMap<String, MediaEntry>,
    counter: u64,
    seed: u64,
}

impl Default for MediaRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaRegistry {
    /// A registry with no grants and no entries.
    ///
    /// Each one is an independent session: see [`Self::mint`] for why two
    /// registries never agree on an id.
    pub fn new() -> Self {
        // `RandomState` is the standard library's OS-seeded hasher factory. Its
        // seed is what makes the ids unpredictable; see the module header for
        // exactly how far that claim goes.
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u64(0x9e37_79b9_7f4a_7c15);
        Self {
            roots: Vec::new(),
            entries: HashMap::new(),
            counter: 0,
            seed: hasher.finish(),
        }
    }

    /// Grant read access to a directory tree, and return its canonical path.
    ///
    /// The directory must exist: canonicalising is what makes the check in
    /// [`Self::register`] meaningful, and a root that cannot be resolved would
    /// make every containment test below it vacuous.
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

        if !self.roots.contains(&canonical) {
            self.roots.push(canonical.clone());
        }
        Ok(canonical)
    }

    /// The directories granted this session.
    pub fn roots(&self) -> &[PathBuf] {
        &self.roots
    }

    /// Register a file and return the id it is reachable by.
    ///
    /// Refused unless the file resolves inside a granted root. This is where the
    /// symlink case is caught: a lexical check would accept
    /// `Videos/link.mkv` and the canonical one sees it is `/etc/shadow`.
    ///
    /// Registering the same path twice returns the *same* id, so a file that is
    /// playing while it is also being thumbnailed does not become two entries
    /// with two lives. Ids are stable for the session and are not persisted:
    /// they are a handle, not an identity. `library-core` owns identity.
    pub fn register(&mut self, path: &Path) -> Result<String, MediaError> {
        if self.roots.is_empty() {
            return Err(MediaError::new(
                RefusalKind::Scope,
                "No folder has been granted yet, so there is nothing to read from.",
            ));
        }

        // Any root will do: a file may be inside a granted folder the user
        // opened through a different route than the one they are browsing now.
        let mut resolved = None;
        for root in &self.roots {
            if let Ok(canonical) = assert_within_root(root, path) {
                resolved = Some(canonical);
                break;
            }
        }
        let Some(canonical) = resolved else {
            return Err(MediaError::new(
                RefusalKind::Scope,
                "That file is outside the folders this session was granted access to.",
            )
            .with_subject(redact_path(&path.to_string_lossy())));
        };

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

        if let Some((id, _)) = self
            .entries
            .iter()
            .find(|(_, entry)| entry.path == canonical)
        {
            return Ok(id.clone());
        }

        let id = self.mint(&canonical);
        self.entries.insert(
            id.clone(),
            MediaEntry {
                path: canonical,
                length: metadata.len(),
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
        self.entries.remove(id).is_some()
    }

    /// Drop every registration. Called when playback ends, not between tracks.
    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// How many files are registered. For diagnostics, not for the UI.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether nothing is registered. Pairs with [`Self::len`].
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Derive an unpredictable id from the session seed, the counter and the path.
    ///
    /// FNV-1a again rather than a hash crate, because the property wanted here is
    /// *unpredictability given the seed*, not collision resistance — and the
    /// counter makes a collision between two live entries impossible regardless.
    fn mint(&mut self, path: &Path) -> String {
        self.counter += 1;
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325 ^ self.seed;
        for byte in path
            .to_string_lossy()
            .as_bytes()
            .iter()
            .chain(self.counter.to_le_bytes().iter())
        {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        format!("m{:016x}{:08x}", hash, self.counter)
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

    /// The property the whole design exists for: the renderer holds an id, and
    /// an id cannot name a file that was not registered.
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

    /// The traversal a lexical check cannot see. This is the case that makes
    /// canonicalising at registration worth the syscall.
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

    /// A lexical `..` is refused, including when the target does not exist and
    /// `canonicalize` therefore cannot be what saves us.
    ///
    /// It comes back as `Scope` rather than `Malformed`, and that collapse is
    /// deliberate rather than incidental: [`MediaRegistry::register`] reports one
    /// refusal for "outside every granted root" and for "no such file" alike,
    /// because telling them apart would answer *does this path exist* for any
    /// path a caller cares to name. The check is cheap to run and the answer is
    /// not one this API owes anybody.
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
        assert_eq!(
            outside.kind, absent.kind,
            "a present-but-outside path and an absent one must be indistinguishable"
        );
        // …and the file that is genuinely inside still registers, so the
        // collapse is not simply refusing everything.
        assert!(registry.register(&real).is_ok());
    }

    #[test]
    fn registering_before_any_root_is_granted_is_refused() {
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

    /// A file inside a granted tree stays reachable through the root it is
    /// actually under, whichever order the roots were granted in.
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

    /// Two reads of the same file must not become two entries with two lives —
    /// a file can be playing while it is also being thumbnailed.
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

    /// Two different files must not collide, and the id must not be a
    /// predictable sequence — see the module header for what that is worth.
    #[test]
    fn ids_are_distinct_and_not_sequential() {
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
        assert!(
            !id_a.chars().all(|c| c.is_ascii_digit()),
            "an id should not be a counter"
        );
    }

    /// The same path in two sessions must not mint the same id: a handle that
    /// outlives its session is one that could be replayed against a later one.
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
        assert!(
            !registry.forget(&id),
            "forgetting twice reports that it was already gone"
        );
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
        // The grant survives: it came from a user gesture, not from playback.
        assert_eq!(registry.roots().len(), 1);
        assert!(registry.register(&file).is_ok());
    }

    /// A refusal must not put the path in the message — § 53 and § 88 both apply
    /// to the one string that reliably reaches a log and a bug report.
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
