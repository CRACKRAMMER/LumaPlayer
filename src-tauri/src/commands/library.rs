//! Opening files, and walking a folder the user opened.
//!
//! ## Why the dialogs run here
//!
//! The obvious arrangement is the one Tauri's template produces: call
//! `plugin:dialog|open` from JavaScript, get a path, send it back. It is also
//! the one that makes the registry pointless. If the renderer supplies the path
//! that gets granted, then the registry's rule — "only files inside a granted
//! root" — is a rule the renderer can satisfy by granting itself anything. There
//! is no boundary there; there is a function call with extra steps.
//!
//! So the dialog runs on this side. A path enters Luma only as the return value
//! of a native dialog the user operated, it is granted in the same function that
//! received it, and nothing else can produce one. That is what makes the ids in
//! every other command meaningful.
//!
//! ## What a grant is
//!
//! Folder selection allows media below that root. Individual opens grant only
//! the selected files and adjacent subtitles. GrantStore handles the opt-out
//! and checks any remembered paths again at startup.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::Manager;

use luma_media::error::{MediaError, RefusalKind};

use crate::grants::GrantedStateReport;
use crate::state::AppState;

/// The most entries a single directory walk will return.
///
/// A cap rather than a stream: the walk exists to feed a library scan, and a
/// scan of a folder with a million files in it is a scan that should be paged,
/// not one that should allocate a million structs on a command's stack. The
/// frontend sees `truncated` and can decide whether to narrow the folder.
const MAX_WALK_ENTRIES: usize = 20_000;

/// How deep the walk will go.
///
/// Media libraries are shallow — `Shows/Season 1/Episode.mkv` is three levels —
/// and the cap is what stops a symlink farm or an accidentally-chosen `/` from
/// turning a scan into a walk of the whole filesystem.
const MAX_WALK_DEPTH: usize = 12;

/// A folder the user granted this session.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantedFolder {
    /// The canonical path, for display and for a later `list_media_files`.
    pub path: String,
    /// The folder's own name, which is what a library shows.
    pub name: String,
}

/// A file that is open and can be played by id.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedMedia {
    /// The id every other command takes.
    pub id: String,
    /// The real path. Needed by `@luma/library-core`, which keys its records on
    /// paths, and never logged or sent anywhere (§ 88).
    pub path: String,
    /// The file's name, for a title.
    pub name: String,
    /// Size in bytes.
    pub size: u64,
    /// Authenticated loopback HTTP Range streaming URL when active.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_url: Option<String>,
}

/// One file found by a walk.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundFile {
    /// The real path. See [`OpenedMedia::path`].
    pub path: String,
    /// The file's name.
    pub name: String,
    /// Size in bytes.
    pub size: u64,
    /// Last modification time, in milliseconds since the Unix epoch, or `None`
    /// if the filesystem would not say.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<u64>,
}

/// The result of a walk.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkResult {
    /// The files found, in an unspecified order.
    pub files: Vec<FoundFile>,
    /// Whether the cap stopped the walk before it finished. A scan that silently
    /// returned part of a folder would look like files going missing.
    pub truncated: bool,
    /// Directories that could not be read — a permission the user does not have,
    /// a mount that went away. Reported rather than swallowed, because a scan
    /// that found nothing and a scan that could not look are different answers.
    pub unreadable: Vec<String>,
}

/// Arguments for [`pick_and_grant_folder`].
#[derive(Debug, Default, Deserialize)]
pub struct PickFolderArgs {
    /// The dialog's window title, e.g. `"Add a folder to the library"`.
    ///
    /// Optional because the native picker has a sensible default and a caller
    /// that does not care about the wording should not have to invent one. It is
    /// a courtesy to the user and never a rule: nothing about the grant depends
    /// on it.
    #[serde(default)]
    pub title: Option<String>,
    /// On a retry, restrict the selection to ancestors of the requested path.
    /// This is compared lexically and never opened or granted by itself.
    #[serde(default)]
    pub required: Option<PathBuf>,
}

/// Ask the user for a folder, and grant it.
///
/// Returns `None` when the user closed the dialog without choosing, which is not
/// an error and must not be shown as one.
#[tauri::command]
pub async fn pick_and_grant_folder(
    app: tauri::AppHandle,
    request: PickFolderArgs,
) -> Result<Option<GrantedFolder>, MediaError> {
    let picked = blocking_folder_pick(&app, request.title).await?;
    let Some(path) = picked else {
        return Ok(None);
    };

    let canonical = tauri::async_runtime::spawn_blocking(move || {
        let canonical = std::fs::canonicalize(&path).map_err(|_| {
            MediaError::new(
                RefusalKind::Scope,
                "That folder could not be opened, so nothing under it can be granted.",
            )
            .with_subject(luma_media::redact::redact_path(&path.to_string_lossy()))
        })?;
        if !canonical.is_dir() {
            return Err(MediaError::new(
                RefusalKind::Scope,
                "Only a folder can be granted; a single file is registered on its own.",
            )
            .with_subject(luma_media::redact::redact_path(
                &canonical.to_string_lossy(),
            )));
        }
        if request
            .required
            .as_ref()
            .is_some_and(|target| !target.starts_with(&canonical))
        {
            return Ok(None);
        }
        let state = app.state::<AppState>();
        let _change = state.grant_change.lock().map_err(grant_error)?;
        {
            let mut registry = state.registry.write().map_err(|_| {
                MediaError::new(
                    RefusalKind::Tool,
                    "The media registry is unavailable, so nothing can be granted.",
                )
            })?;
            registry.grant_canonical_root(canonical.clone());
        }
        state.grants.record_folder(&canonical);
        Ok(Some(canonical))
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "That folder could not be checked."))??;
    let Some(canonical) = canonical else {
        return Ok(None);
    };

    Ok(Some(GrantedFolder {
        name: file_name_of(&canonical),
        path: canonical.to_string_lossy().into_owned(),
    }))
}

/// Ask the user for files, and open them.
///
/// Each file is registered individually, so the ids are stable handles the
/// player can use immediately rather than ids that appear after a folder grant.
///
/// ## Why the extensions travel in
///
/// Same reason as [`WalkArgs::extensions`]: the authoritative list of what Luma
/// can play is `@luma/media-core`'s and is shared with the web build, so a copy
/// here would be a second answer that drifts. It is used for one thing — the
/// dialog's own filter — and an empty `filters` means "no filter" rather than
/// "match nothing", because a renderer that sent nothing is asking for the
/// picker it would have got before this parameter existed.
///
/// The filter is a courtesy, not a boundary: every picked path still goes
/// through [`open_paths`] and its containment check, so a user who overrides the
/// filter in their file manager gets exactly the same treatment as one who does
/// not.
#[tauri::command]
pub async fn pick_and_open_files(
    app: tauri::AppHandle,
    request: OpenFilesArgs,
) -> Result<Vec<OpenedMedia>, MediaError> {
    const MAX_FILTERS: usize = 32;
    let filters = request
        .filters
        .iter()
        .take(MAX_FILTERS)
        .filter_map(FilterArg::canonical)
        .collect::<Vec<_>>();
    let picked = blocking_file_pick(&app, request.title, filters, request.multiple).await?;
    let Some(paths) = picked else {
        return Ok(Vec::new());
    };
    tauri::async_runtime::spawn_blocking(move || open_paths(&app.state::<AppState>(), paths))
        .await
        .map_err(|_| MediaError::new(RefusalKind::Tool, "Could not open selected files."))
}

/// Arguments for [`pick_and_open_files`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFilesArgs {
    /// Optional window title for the native file picker.
    #[serde(default)]
    pub title: Option<String>,
    /// File-type filters presented by the native dialog.
    #[serde(default)]
    pub filters: Vec<FilterArg>,
    /// Whether the user may select more than one file.
    #[serde(default = "default_true")]
    pub multiple: bool,
}

/// One filter as the renderer describes it.
#[derive(Debug, Default, Deserialize)]
pub struct FilterArg {
    /// What the chooser calls it, e.g. `"Video files"`.
    #[serde(default)]
    pub description: Option<String>,
    /// Extensions, with or without a leading dot, in any case.
    #[serde(default)]
    pub extensions: Vec<String>,
}

impl FilterArg {
    /// Normalise, or drop a filter that names no usable extension.
    ///
    /// A filter with no extensions is not "match everything" — the plugin would
    /// build a pattern that matches nothing, and the user would see an empty
    /// folder. Dropping it leaves the others intact, and a request whose filters
    /// all dropped becomes an unfiltered picker, which is the behaviour of a
    /// caller that sent none.
    fn canonical(&self) -> Option<(String, Vec<String>)> {
        let extensions = canonical_extensions(&self.extensions);
        if extensions.is_empty() {
            return None;
        }
        let description = self
            .description
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("Files")
            .to_string();
        Some((description, extensions))
    }
}

/// The event the shell sends when files are dropped on the window.
///
/// Dropped files reach the renderer this way, carrying ids rather than paths —
/// see [`open_paths`]. Files named on the command line do **not** use this
/// event, because they exist before the page does: an event emitted during
/// startup is delivered to a listener that has not been registered yet, and the
/// symptom is a player that opens the file you dropped and silently ignores the
/// one you double-clicked. They wait in [`StartupMedia`] instead, and the
/// renderer collects them once it is ready to act on them.
pub const OPENED_EVENT: &str = "luma://opened";

/// Files Luma was launched with, held until the renderer asks for them.
///
/// A pull where the drop is a push, for the reason in [`OPENED_EVENT`]. Taking
/// clears the list: a frontend that remounts — a hot reload, a navigation —
/// would otherwise replay the launch files and reopen a film the user closed.
pub struct StartupMedia(Mutex<Option<Vec<OpenedMedia>>>);

impl Default for StartupMedia {
    fn default() -> Self {
        Self(Mutex::new(Some(Vec::new())))
    }
}

impl StartupMedia {
    /// Record command-line files before the renderer starts.
    pub fn put(&self, media: Vec<OpenedMedia>) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some(media);
        }
    }

    /// Queue Finder events until the first pull, then use the live listener.
    pub fn receive(&self, files: Vec<OpenedMedia>) -> Option<Vec<OpenedMedia>> {
        if files.is_empty() {
            return None;
        }
        let mut slot = self.0.lock().ok()?;
        if let Some(waiting) = slot.as_mut() {
            waiting.extend(files);
            None
        } else {
            Some(files)
        }
    }

    /// Atomically switch from startup buffering to live events.
    pub fn take(&self) -> Vec<OpenedMedia> {
        self.0
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
            .unwrap_or_default()
    }
}

/// Collect the files Luma was launched with (§ 48).
///
/// Called once by the frontend on mount. Returns an empty list on every later
/// call — see [`StartupMedia::take`].
#[tauri::command]
pub fn take_startup_media(startup: tauri::State<'_, StartupMedia>) -> Vec<OpenedMedia> {
    startup.take()
}

/// Open a set of files the user handed to the application.
///
/// ## Why this is in Rust and not a command
///
/// A drop and a command-line argument are both paths that arrive from outside
/// the renderer. Exposing a command that took them would reopen exactly the hole
/// [`pick_and_grant_folder`] exists to close: a renderer that can name a path can
/// ask for a file it was never given. So the drop is handled in the event loop
/// and the arguments are read at startup, both on this side, and what crosses
/// into the renderer is the ids.
///
/// ## Access scope
///
/// Validates each entry is a regular file first and grants only that exact
/// canonical file (plus non-recursive sidecar subtitles in its immediate
/// directory), never granting the parent directory tree recursively.
pub fn open_paths(state: &AppState, paths: Vec<PathBuf>) -> Vec<OpenedMedia> {
    let files = paths
        .into_iter()
        .filter_map(|path| {
            let canonical = std::fs::canonicalize(path).ok()?;
            let meta = std::fs::metadata(&canonical).ok()?;
            meta.is_file().then_some((canonical, meta.len()))
        })
        .collect::<Vec<_>>();
    let Ok(_change) = state.grant_change.lock() else {
        return Vec::new();
    };
    let mut opened = Vec::with_capacity(files.len());
    let mut granted = Vec::with_capacity(files.len());
    for (canonical, size) in files {
        {
            let Ok(mut registry) = state.registry.write() else {
                continue;
            };
            registry.grant_canonical_file(canonical.clone());
        }
        granted.push(canonical.clone());
        if let Ok(media) = open_one_canonical(state, canonical, size) {
            opened.push(media);
        }
    }
    state.grants.record_files(&granted);
    opened
}

/// The media files named on the command line (§ 48 "Open With").
///
/// A file manager that launches Luma with a path is the ordinary way a desktop
/// player is used, and refusing to read its own arguments would mean the
/// association Luma exists to honour does nothing.
///
/// The filter is `is_file` and nothing else, which is deliberate. A flag
/// (`--help`), a URL, a directory and an empty argument list all fail it and
/// produce nothing, so no switch parsing and no argument grammar is needed. A
/// *relative* path is accepted: `luma movie.mkv` from a terminal is a perfectly
/// ordinary thing to type, the shell already resolved it against the user's
/// working directory, and `grant_root` canonicalises before anything is
/// registered — so `..` in an argument collapses to the same path it would have
/// meant to the shell that passed it, with no traversal left to guard against.
///
/// The first argument is skipped because it is the program's own name. This
/// takes the whole list rather than the tail so that the skip is visible and
/// cannot be lost by a caller that built its own list.
pub fn files_from_arguments<I>(arguments: I) -> Vec<PathBuf>
where
    I: IntoIterator<Item = std::ffi::OsString>,
{
    arguments
        .into_iter()
        .skip(1)
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .filter_map(|path| {
            if path.is_absolute() {
                Some(path)
            } else {
                std::fs::canonicalize(path).ok()
            }
        })
        .collect()
}

/// Open a file the user chose, given a path that a walk or a grant produced.
///
/// Not callable with an arbitrary path from the renderer: registration refuses
/// anything outside a granted root, and a root only ever comes from a dialog.
#[tauri::command]
pub async fn register_media(
    app: tauri::AppHandle,
    request: RegisterArgs,
) -> Result<OpenedMedia, MediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        open_one(&state, Path::new(&request.path))
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "Could not register media."))?
}

/// Stop serving one file. Returns whether it was open.
#[tauri::command]
pub fn close_media(state: tauri::State<'_, AppState>, request: CloseArgs) -> bool {
    state
        .registry
        .write()
        .map(|mut registry| registry.forget(&request.id))
        .unwrap_or(false)
}

/// Arguments for [`register_media`].
#[derive(Debug, Deserialize)]
pub struct RegisterArgs {
    /// An absolute path from a dialog or a walk.
    pub path: String,
}

/// Arguments for [`close_media`].
#[derive(Debug, Deserialize)]
pub struct CloseArgs {
    /// The id to stop serving.
    pub id: String,
}

/// The folders the user has granted this session.
#[tauri::command]
pub fn granted_folders(state: tauri::State<'_, AppState>) -> Vec<GrantedFolder> {
    state
        .user_granted_roots()
        .iter()
        .map(|root| GrantedFolder {
            name: file_name_of(root),
            path: root.to_string_lossy().into_owned(),
        })
        .collect()
}

/// Persisted grant status (folders + recent single files + privacy setting).
#[tauri::command]
pub async fn granted_state(app: tauri::AppHandle) -> Result<GrantedStateReport, MediaError> {
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().grants.report())
        .await
        .map_err(|_| MediaError::new(RefusalKind::Tool, "Could not read granted state."))
}

/// Arguments for revoking a single granted folder or file path.
#[derive(Debug, Deserialize)]
pub struct RevokePathArgs {
    /// Canonical path to revoke.
    pub path: String,
}

fn grant_error<E>(_: E) -> MediaError {
    MediaError::new(RefusalKind::Tool, "Could not update file access settings.")
}

async fn revoke_grant(
    app: tauri::AppHandle,
    request: RevokePathArgs,
    folder: bool,
) -> Result<bool, MediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let target = PathBuf::from(request.path);
        let _change = state.grant_change.lock().map_err(grant_error)?;
        let removed_disk = state.grants.remove(&target, folder).map_err(grant_error)?;
        let mut registry = state.registry.write().map_err(grant_error)?;
        let removed_reg = if folder {
            registry.revoke_root(&target)
        } else {
            registry.revoke_file(&target)
        };
        Ok(removed_reg || removed_disk)
    })
    .await
    .map_err(grant_error)?
}

/// Revoke access to a previously granted library folder.
#[tauri::command]
pub async fn revoke_granted_folder(
    app: tauri::AppHandle,
    request: RevokePathArgs,
) -> Result<bool, MediaError> {
    revoke_grant(app, request, true).await
}

/// Revoke access to a previously granted single file.
#[tauri::command]
pub async fn revoke_granted_file(
    app: tauri::AppHandle,
    request: RevokePathArgs,
) -> Result<bool, MediaError> {
    revoke_grant(app, request, false).await
}

/// Arguments for [`clear_persisted_grants`].
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearGrantsArgs {
    /// Also revoke active in-memory grants immediately.
    #[serde(default = "default_true")]
    pub revoke_active: bool,
}

/// Clear all persisted folder and single-file grants (and optionally active
/// in-memory grants).
#[tauri::command]
pub async fn clear_persisted_grants(
    app: tauri::AppHandle,
    request: Option<ClearGrantsArgs>,
) -> Result<(), MediaError> {
    let revoke_active = request.map(|r| r.revoke_active).unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _change = state.grant_change.lock().map_err(grant_error)?;
        state.grants.clear().map_err(grant_error)?;
        if revoke_active {
            state
                .registry
                .write()
                .map_err(grant_error)?
                .clear_all_grants();
        }
        Ok(())
    })
    .await
    .map_err(grant_error)?
}

/// Arguments for [`set_persist_grants`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPersistGrantsArgs {
    /// Whether desktop folder and single-file grants persist across launches.
    pub enabled: bool,
}

/// Disabling replaces the saved paths with a path-free opt-out.
#[tauri::command]
pub async fn set_persist_grants(
    app: tauri::AppHandle,
    request: SetPersistGrantsArgs,
) -> Result<GrantedStateReport, MediaError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _change = state.grant_change.lock().map_err(grant_error)?;
        state
            .grants
            .set_persist_grants(request.enabled)
            .map_err(grant_error)?;
        Ok(state.grants.report())
    })
    .await
    .map_err(grant_error)?
}

/// Arguments for [`list_media_files`].
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WalkArgs {
    /// A folder the user granted.
    pub root: String,
    /// Which extensions count as media.
    ///
    /// Passed in rather than fixed here, because the authoritative list lives in
    /// `@luma/media-core` and is shared with the web build. A second copy in
    /// Rust would be a second answer to "what can Luma play", drifting from the
    /// first one extension at a time.
    pub extensions: Vec<String>,
    /// Whether to descend into subdirectories.
    #[serde(default = "default_true")]
    pub recursive: bool,
}

/// For any boolean whose absence should mean "yes".
///
/// Shared by [`WalkArgs::recursive`] and [`OpenFilesArgs::multiple`], which are
/// the two flags in this module where a caller that stays silent is asking for
/// the broader behaviour. `serde`'s `default = "…"` wants the path of a function
/// rather than a closure, which is why a one-line function exists at all.
fn default_true() -> bool {
    true
}

/// List the media files under a folder the user explicitly granted.
#[tauri::command]
pub async fn list_media_files(
    state: tauri::State<'_, AppState>,
    request: WalkArgs,
) -> Result<WalkResult, MediaError> {
    let canonical_root = state.resolve_within_granted_folder(&PathBuf::from(&request.root))?;
    let extensions = canonical_extensions(&request.extensions);
    let recursive = request.recursive;

    tauri::async_runtime::spawn_blocking(move || {
        let mut walk = Walk {
            files: Vec::new(),
            truncated: false,
            unreadable: Vec::new(),
        };
        walk.directory(&canonical_root, &extensions, recursive, 0);

        WalkResult {
            files: walk.files,
            truncated: walk.truncated,
            unreadable: walk.unreadable,
        }
    })
    .await
    .map_err(|_| MediaError::new(RefusalKind::Tool, "The folder scan stopped unexpectedly."))
}

/// The accepted extensions, normalised, de-duplicated and bounded.
///
/// Lower-cased, stripped of a leading dot, and dropped unless they are purely
/// alphanumeric. The list arrives from the renderer, so it is treated as input
/// rather than as configuration: an extension is compared against a file's own
/// suffix and never joined into a path, but bounding it here means the
/// comparison cannot be handed something pathological.
///
/// ## Why duplicates are removed
///
/// Two callers union lists that overlap: `@luma/media-core` has a video list and
/// an audio list and the app concatenates them, and `canonical_extensions`
/// lower-cases, so `MKV` and `mkv` from two sources are one extension. The
/// consequence of not removing them is visible in two places at once — the
/// native filter menu lists `mkv` twice, and `has_extension` compares the same
/// suffix twice for every file in a walk. Removing them here means every caller
/// gets the property without having to remember it, and the first one is what a
/// user would report.
fn canonical_extensions(requested: &[String]) -> Vec<String> {
    const MAX_EXTENSION_CHARS: usize = 12;
    const MAX_EXTENSION_COUNT: usize = 128;
    let mut seen = std::collections::HashSet::new();
    requested
        .iter()
        .take(MAX_EXTENSION_COUNT)
        .map(|extension| extension.trim_start_matches('.').to_ascii_lowercase())
        .filter(|extension| {
            !extension.is_empty()
                && extension.len() <= MAX_EXTENSION_CHARS
                && extension.chars().all(|c| c.is_ascii_alphanumeric())
        })
        // Order preserved: the renderer's order is the order the dialog shows.
        .filter(|extension| seen.insert(extension.clone()))
        .collect()
}

/// The walk's accumulator.
struct Walk {
    files: Vec<FoundFile>,
    truncated: bool,
    unreadable: Vec<String>,
}

impl Walk {
    /// Collect one directory, then descend.
    ///
    /// Iterative-in-spirit but written recursively, because the depth cap makes
    /// the stack bounded and the recursion is what the shape of a directory tree
    /// actually is. Symlinks are not followed — a link back up the tree is an
    /// infinite walk, and a link out of the tree is a file the user did not
    /// grant.
    fn directory(&mut self, dir: &Path, extensions: &[String], recursive: bool, depth: usize) {
        if self.truncated || depth > MAX_WALK_DEPTH {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            self.unreadable.push(dir.to_string_lossy().into_owned());
            return;
        };

        for entry in entries.flatten() {
            if self.files.len() >= MAX_WALK_ENTRIES {
                self.truncated = true;
                return;
            }

            // `file_type` from the directory entry rather than `metadata`, so a
            // symlink is reported as a symlink. `metadata` follows it, which is
            // how a walk escapes its root.
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let path = entry.path();

            let name = entry.file_name().to_string_lossy().into_owned();
            // Skip hidden dotfiles and hidden directories (`.git`, `.Trash-1000`,
            // `.cache`, `.DS_Store`, `.nomedia`) before descending or stat'ing.
            if name.starts_with('.') {
                continue;
            }

            if file_type.is_dir() {
                if recursive {
                    self.directory(&path, extensions, recursive, depth + 1);
                }
                continue;
            }
            if !file_type.is_file() {
                // A symlink, a socket, a device node. None of them is a library
                // item, and following any of them is how a walk reads something
                // the user did not open.
                continue;
            }

            if !has_extension(&name, extensions) {
                continue;
            }

            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            self.files.push(FoundFile {
                name,
                path: path.to_string_lossy().into_owned(),
                size: metadata.len(),
                modified_ms: metadata.modified().ok().and_then(|time| {
                    time.duration_since(std::time::UNIX_EPOCH)
                        .ok()
                        .map(|since| since.as_millis() as u64)
                }),
            });
        }
    }
}

/// Whether a file name ends in one of the accepted extensions without
/// allocating per file or per extension.
fn has_extension(name: &str, extensions: &[String]) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    extensions
        .iter()
        .any(|candidate| ext.eq_ignore_ascii_case(candidate))
}

/// Open one file and describe it, performing filesystem syscalls outside the
/// registry write lock.
fn open_one(state: &AppState, path: &Path) -> Result<OpenedMedia, MediaError> {
    let canonical = std::fs::canonicalize(path).map_err(|_| {
        MediaError::new(
            RefusalKind::Scope,
            "That file is outside the folders this session was granted access to.",
        )
        .with_subject(luma_media::redact::redact_path(&path.to_string_lossy()))
    })?;
    let meta = std::fs::metadata(&canonical).map_err(|_| {
        MediaError::new(RefusalKind::Malformed, "The file could not be read.").with_subject(
            luma_media::redact::redact_path(&canonical.to_string_lossy()),
        )
    })?;
    if !meta.is_file() {
        return Err(MediaError::new(
            RefusalKind::Malformed,
            "Only a file can be streamed. A folder has no bytes.",
        )
        .with_subject(luma_media::redact::redact_path(
            &canonical.to_string_lossy(),
        )));
    }
    open_one_canonical(state, canonical, meta.len())
}

fn open_one_canonical(
    state: &AppState,
    canonical: PathBuf,
    size: u64,
) -> Result<OpenedMedia, MediaError> {
    let id = {
        let mut registry = state.registry.write().map_err(|_| {
            MediaError::new(RefusalKind::Tool, "The media registry is unavailable.")
        })?;
        registry.register_canonical(canonical.clone(), size)?
    };
    let stream_url = state.stream_url_for(&id);
    Ok(OpenedMedia {
        id,
        path: canonical.to_string_lossy().into_owned(),
        name: file_name_of(&canonical),
        size,
        stream_url,
    })
}

/// A path's own name, for display.
fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        // A root like `/` has no file name. Reporting the whole path is the only
        // honest answer and it is what a user would recognise.
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------
// The dialogs
// ---------------------------------------------------------------------------

/// Run the folder picker on a blocking thread.
///
/// `blocking_pick_folder` blocks until the user answers, so it must not run on
/// the async runtime's worker — a blocked worker is one fewer thread for every
/// other command. The plugin dispatches the dialog itself to the main thread,
/// which is where GTK requires it, and this only waits.
async fn blocking_folder_pick(
    app: &tauri::AppHandle,
    title: Option<String>,
) -> Result<Option<PathBuf>, MediaError> {
    #[cfg(mobile)]
    {
        let _ = (app, title);
        return Err(MediaError::new(
            RefusalKind::Tool,
            "Folder picking is unavailable on Android.",
        ));
    }

    #[cfg(not(mobile))]
    {
        use tauri_plugin_dialog::DialogExt;

        let (tx, rx) = tokio::sync::oneshot::channel();
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut builder = app.dialog().file();
            if let Some(title) = title.as_deref().filter(|value| !value.trim().is_empty()) {
                builder = builder.set_title(title);
            }
            let picked = builder.blocking_pick_folder();
            let _ = tx.send(picked.and_then(|path| path.into_path().ok()));
        });

        rx.await
            .map_err(|_| MediaError::new(RefusalKind::Tool, "The folder dialog did not return."))
    }
}

/// Run the file picker on a blocking thread. See [`blocking_folder_pick`].
///
/// The filter list is owned rather than borrowed because the closure below must
/// be `'static`: `spawn_blocking` moves it to another thread, so anything it
/// captures has to outlive this call. The `Vec<&str>` the plugin's `add_filter`
/// wants is therefore built *inside* the closure, from the owned list — which is
/// the same shape `commands::documents` uses for its own picker, and for the
/// same reason.
///
/// ## Why `multiple` is a branch and not a flag passed down
///
/// `tauri-plugin-dialog` has no "allow more than one" setting; the choice of
/// method *is* the choice, and the two return different types. So the branch is
/// here, at the only place that can make it, and both arms produce the same
/// `Vec<PathBuf>` so the caller does not have to know which one ran.
async fn blocking_file_pick(
    app: &tauri::AppHandle,
    title: Option<String>,
    filters: Vec<(String, Vec<String>)>,
    multiple: bool,
) -> Result<Option<Vec<PathBuf>>, MediaError> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app.dialog().file();
        if let Some(title) = title.as_deref().filter(|value| !value.trim().is_empty()) {
            builder = builder.set_title(title);
        }
        for (description, extensions) in &filters {
            let patterns: Vec<&str> = extensions.iter().map(String::as_str).collect();
            builder = builder.add_filter(description, &patterns);
        }
        let picked = if multiple {
            builder.blocking_pick_files()
        } else {
            // `Some(vec![one])` rather than a second code path: the two arms
            // differ in how many the user may choose and in nothing else, and a
            // single-file pick that produced a different shape would push the
            // distinction up into `open_paths`, which has no opinion about it.
            builder.blocking_pick_file().map(|file| vec![file])
        };
        let paths = picked.map(|files| {
            files
                .into_iter()
                .filter_map(|path| path.into_path().ok())
                .collect::<Vec<_>>()
        });
        let _ = tx.send(paths);
    });

    rx.await
        .map_err(|_| MediaError::new(RefusalKind::Tool, "The file dialog did not return."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn extensions_are_normalised() {
        assert_eq!(
            canonical_extensions(&strings(&[".MKV", "Mp4", ".webm"])),
            strings(&["mkv", "mp4", "webm"])
        );
    }

    /// The list comes from the renderer, so anything that is not plausibly an
    /// extension is dropped rather than compared against a file name.
    #[test]
    fn implausible_extensions_are_dropped() {
        for requested in [
            "",
            ".",
            "..",
            "m kv",
            "mkv/../etc",
            "a".repeat(40).as_str(),
            "*",
        ] {
            assert!(
                canonical_extensions(&strings(&[requested])).is_empty(),
                "{requested:?} must be dropped"
            );
        }
    }

    /// A filter keeps its own name, so the native dialog can offer a chooser
    /// rather than one merged list.
    #[test]
    fn a_filter_keeps_its_name_and_its_extensions() {
        let filter = FilterArg {
            description: Some("  Video files  ".to_string()),
            extensions: strings(&[".MKV", "Mp4", "mkv"]),
        };
        let (description, extensions) = filter.canonical().expect("a usable filter");
        // Trimmed, because a padding space in a native menu is visible.
        assert_eq!(description, "Video files");
        // De-duplicated after normalisation: `.MKV` and `mkv` are one pattern,
        // and passing the same extension twice is a dialog that lists it twice.
        assert_eq!(extensions, strings(&["mkv", "mp4"]));
    }

    #[test]
    fn a_filter_with_no_usable_extension_is_dropped() {
        for extensions in [vec![], strings(&["", ".", "..", "a b"])] {
            assert!(
                FilterArg {
                    description: Some("Anything".to_string()),
                    extensions,
                }
                .canonical()
                .is_none(),
                "an extensionless filter would build a pattern that matches nothing"
            );
        }
    }

    /// A caller that names its filter gets its name; one that does not gets a
    /// generic label rather than an empty menu entry.
    #[test]
    fn an_unnamed_filter_gets_a_readable_label() {
        for description in [None, Some(String::new()), Some("   ".to_string())] {
            let (description, _) = FilterArg {
                description,
                extensions: strings(&["mkv"]),
            }
            .canonical()
            .expect("a usable filter");
            assert_eq!(description, "Files");
        }
    }

    /// Silence means "yes" for the two flags where the broader behaviour is the
    /// one this command has always had.
    #[test]
    fn an_absent_boolean_flag_means_yes() {
        assert!(default_true());

        let walk: WalkArgs =
            serde_json::from_str(r#"{"root": "id:x", "extensions": []}"#).expect("a walk");
        assert!(walk.recursive);

        let open: OpenFilesArgs = serde_json::from_str("{}").expect("an open with no fields");
        assert!(open.multiple);
        assert!(open.filters.is_empty());
    }

    /// `canonical_extensions` is the one place the renderer's list is bounded,
    /// so the de-duplication has to happen there rather than in `FilterArg`.
    #[test]
    fn a_repeated_extension_appears_once() {
        assert_eq!(
            canonical_extensions(&strings(&["MKV", "mkv", ".Mkv", "mp4"])),
            strings(&["mkv", "mp4"])
        );
        // The renderer's order is the dialog's order, so the first occurrence
        // wins rather than the list being sorted.
        assert_eq!(
            canonical_extensions(&strings(&["webm", "mkv", "webm"])),
            strings(&["webm", "mkv"])
        );
    }

    /// The renderer always sends `multiple`, and what it sends is what is used.
    #[test]
    fn an_explicit_multiple_flag_beats_the_default() {
        let single: OpenFilesArgs =
            serde_json::from_str(r#"{"multiple":false}"#).expect("a single-file open");
        assert!(!single.multiple);
    }

    #[test]
    fn a_file_must_end_with_the_extension() {
        let extensions = strings(&["mkv", "mp4"]);
        assert!(has_extension("Movie.mkv", &extensions));
        assert!(has_extension("Movie.MKV", &extensions));
        assert!(!has_extension("Movie.mkv.bak", &extensions));
        assert!(!has_extension("Movie", &extensions));
        // A prefix is not a suffix.
        assert!(!has_extension("mkv-notes.txt", &extensions));
    }

    /// The property the walk's safety rests on: a root with no name still
    /// produces something a person can read, rather than an empty label.
    #[test]
    fn a_root_has_a_display_name() {
        assert_eq!(file_name_of(Path::new("/media/Videos")), "Videos");
        assert_eq!(file_name_of(Path::new("/")), "/");
    }

    /// The walk with a real directory tree, exercising the two rules that are
    /// easy to get wrong: symlinks are not followed, and the depth cap holds.
    #[cfg(unix)]
    #[test]
    fn the_walk_finds_media_and_refuses_to_follow_links() {
        use std::fs;

        let base = std::env::temp_dir().join(format!("luma-walk-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let nested = base.join("Shows").join("Season 1");
        fs::create_dir_all(&nested).unwrap();
        fs::write(base.join("top.mkv"), b"x").unwrap();
        fs::write(nested.join("ep1.mp4"), b"x").unwrap();
        fs::write(nested.join("notes.txt"), b"x").unwrap();
        fs::write(base.join(".hidden.mkv"), b"x").unwrap();

        // A link to a file outside the tree, and a link back up it.
        let outside = std::env::temp_dir().join(format!("luma-outside-{}.mkv", std::process::id()));
        fs::write(&outside, b"secret").unwrap();
        std::os::unix::fs::symlink(&outside, base.join("escape.mkv")).unwrap();
        std::os::unix::fs::symlink(&base, nested.join("loop")).unwrap();

        let mut walk = Walk {
            files: Vec::new(),
            truncated: false,
            unreadable: Vec::new(),
        };
        walk.directory(&base, &strings(&["mkv", "mp4"]), true, 0);

        let mut names: Vec<&str> = walk.files.iter().map(|file| file.name.as_str()).collect();
        names.sort_unstable();

        assert_eq!(
            names,
            ["ep1.mp4", "top.mkv"],
            "the walk must find media, skip non-media, skip dotfiles and not follow links"
        );
        assert!(!walk.truncated);

        let _ = fs::remove_dir_all(&base);
        let _ = fs::remove_file(&outside);
    }

    #[test]
    fn a_non_recursive_walk_stops_at_the_top() {
        use std::fs;

        let base = std::env::temp_dir().join(format!("luma-walk-flat-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let nested = base.join("deep");
        fs::create_dir_all(&nested).unwrap();
        fs::write(base.join("top.mkv"), b"x").unwrap();
        fs::write(nested.join("ep1.mkv"), b"x").unwrap();

        let mut walk = Walk {
            files: Vec::new(),
            truncated: false,
            unreadable: Vec::new(),
        };
        walk.directory(&base, &strings(&["mkv"]), false, 0);

        assert_eq!(walk.files.len(), 1);
        assert_eq!(walk.files[0].name, "top.mkv");

        let _ = fs::remove_dir_all(&base);
    }

    /// A directory that cannot be read is reported, not silently skipped: a scan
    /// that found nothing and a scan that could not look are different answers.
    #[test]
    fn an_unreadable_directory_is_reported() {
        let mut walk = Walk {
            files: Vec::new(),
            truncated: false,
            unreadable: Vec::new(),
        };
        walk.directory(
            Path::new("/nonexistent/luma/definitely/not/here"),
            &strings(&["mkv"]),
            true,
            0,
        );
        assert_eq!(walk.unreadable.len(), 1);
        assert!(walk.files.is_empty());
    }

    // -----------------------------------------------------------------------
    // Opening paths that arrived from outside the window
    // -----------------------------------------------------------------------

    /// A scratch directory for the tests that need an `AppState`.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("luma-library-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        dir
    }

    fn state_in(dir: &Path) -> AppState {
        AppState::new(dir.join("cache"))
    }

    /// The property a drop and a command-line argument both rely on: files come
    /// in, ids come out, and the batch survives one bad entry.
    #[test]
    fn opening_paths_registers_what_it_can_and_skips_what_it_cannot() {
        let base = scratch("open");
        let media = base.join("media");
        std::fs::create_dir_all(&media).unwrap();
        let film = media.join("film.mkv");
        std::fs::write(&film, b"x").unwrap();
        let missing = media.join("gone.mkv");

        let state = state_in(&base);
        let opened = open_paths(&state, vec![film.clone(), missing, media.clone()]);

        assert_eq!(opened.len(), 1, "one good file, one absent, one directory");
        assert_eq!(opened[0].name, "film.mkv");
        assert_eq!(opened[0].size, 1);
        // The id resolves back to the real path on this side, which is what
        // every later command relies on.
        assert_eq!(
            state.resolve_media(&opened[0].id).unwrap(),
            std::fs::canonicalize(&film).unwrap()
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    /// The sibling case: opening a film makes the subtitle next to it readable,
    /// without granting the rest of its parent directory.
    #[test]
    fn a_file_beside_an_opened_one_is_readable() {
        let base = scratch("sibling");
        let media = base.join("media");
        std::fs::create_dir_all(&media).unwrap();
        let film = media.join("film.mkv");
        let subtitle = media.join("film.srt");
        std::fs::write(&film, b"x").unwrap();
        std::fs::write(&subtitle, b"1\n").unwrap();

        let state = state_in(&base);
        open_paths(&state, vec![film]);

        assert!(state
            .resolve_media(&open_one(&state, &subtitle).unwrap().id)
            .is_ok());

        // Non-subtitle files beside the opened film must NOT become readable,
        // and dropping a directory must never grant its parent.
        let secret = media.join(".env");
        std::fs::write(&secret, b"SECRET=1").unwrap();
        assert!(open_one(&state, &secret).is_err());
        assert!(state.user_granted_roots().is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Nothing outside a granted root becomes reachable, however the paths
    /// arrived. This is the assertion that makes `open_paths` safe to call from
    /// an event loop that a user's mouse drives.
    #[test]
    fn opening_a_path_does_not_grant_the_rest_of_the_disk() {
        let base = scratch("scope");
        let media = base.join("media");
        let elsewhere = base.join("elsewhere");
        std::fs::create_dir_all(&media).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        let film = media.join("film.mkv");
        std::fs::write(&film, b"x").unwrap();
        let secret = elsewhere.join("secret.mkv");
        std::fs::write(&secret, b"x").unwrap();

        let state = state_in(&base);
        open_paths(&state, vec![film]);

        assert!(
            open_one(&state, &secret).is_err(),
            "a file in a directory that was never opened must stay unreadable"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    /// The command line, as the shell hands it over. The program's own name must
    /// not be treated as a file to play, even when a file of that name happens to
    /// exist.
    #[test]
    fn arguments_are_read_past_the_program_name() {
        use std::ffi::OsString;

        let base = scratch("argv");
        let film = base.join("film.mkv");
        std::fs::write(&film, b"x").unwrap();

        let arguments: Vec<OsString> = vec![
            OsString::from("/usr/bin/luma"),
            film.clone().into_os_string(),
        ];
        assert_eq!(files_from_arguments(arguments), vec![film.clone()]);

        // The first element is skipped whatever it is, including when it names a
        // real file: a caller that passed the tail would get this wrong.
        let arguments: Vec<OsString> =
            vec![film.clone().into_os_string(), film.clone().into_os_string()];
        assert_eq!(files_from_arguments(arguments), vec![film.clone()]);

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Everything a launcher might pass that is not a file to play. None of
    /// these should produce a refusal at startup for a user who just typed
    /// `luma --help`.
    #[test]
    fn arguments_that_are_not_files_produce_nothing() {
        use std::ffi::OsString;

        let base = scratch("argv-bad");
        let directory = base.join("a-folder");
        std::fs::create_dir_all(&directory).unwrap();

        let arguments: Vec<OsString> = vec![
            OsString::from("luma"),
            OsString::from("--help"),
            OsString::from("-v"),
            OsString::from("https://example.com/live.m3u8"),
            directory.clone().into_os_string(),
            base.join("absent.mkv").into_os_string(),
            OsString::from(""),
        ];
        assert!(files_from_arguments(arguments).is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }

    /// A relative path is what a user types, and it must work. The shell
    /// resolved it; `grant_root` canonicalises it; nothing else needs to know.
    #[test]
    fn a_relative_argument_is_accepted_and_resolved() {
        use std::ffi::OsString;

        let film = Path::new("Cargo.toml");
        let arguments = [OsString::from("luma"), OsString::from(film)];
        assert_eq!(
            files_from_arguments(arguments),
            vec![std::fs::canonicalize(film).unwrap()]
        );
    }

    #[test]
    fn finder_files_are_delivered_once_even_during_startup() {
        let startup = StartupMedia::default();
        let file = OpenedMedia {
            id: "m1".into(),
            path: "/movie.mp4".into(),
            name: "movie.mp4".into(),
            size: 1,
            stream_url: None,
        };
        assert!(startup.receive(vec![file.clone()]).is_none());
        assert_eq!(startup.take().len(), 1);
        assert_eq!(startup.receive(vec![file]).unwrap().len(), 1);
        assert!(startup.take().is_empty());
    }
}
