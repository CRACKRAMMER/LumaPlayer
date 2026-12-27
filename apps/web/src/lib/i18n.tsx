import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import type {
  AudioTrackMenuLabels,
  ChapterMenuLabels,
  PlaybackRateMenuLabels,
  PlayerControlLabels,
  PlayerViewportLabels,
  QualityMenuLabels,
  SubtitleLayerControlsLabels,
} from "@luma/media-ui";
import type { SubtitleStylePresetId } from "@luma/subtitles";
import type { DropNoticeMessages } from "./use-drops";

export type Locale = "en" | "zh-CN";

export const LOCALE_STORAGE_KEY = "luma.locale";

export function detectDefaultLocale(): Locale {
  try {
    const stored = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY);
    if (stored === "en" || stored === "zh-CN") return stored;
  } catch {
    // Private browsing or sandboxed storage falls through to navigator language.
  }
  const language = globalThis.navigator?.language?.toLowerCase() ?? "";
  if (language.startsWith("zh")) return "zh-CN";
  return "en";
}

export interface Messages {
  readonly brand: {
    readonly name: string;
    readonly tagline: string;
  };
  readonly nav: {
    readonly skipToMain: string;
    readonly menuToggle: string;
    readonly mobileNavigation: string;
    readonly collapseSidebar: string;
    readonly expandSidebar: string;
    readonly sectionLibrary: string;
    readonly sectionFolders: string;
    readonly sectionWorkspace: string;
    readonly openMenu: string;
    readonly searchPlaceholder: string;
    readonly library: string;
    readonly continueWatching: string;
    readonly favourites: string;
    readonly playlists: string;
    readonly history: string;
    readonly nowPlaying: string;
    readonly settings: string;
    readonly settingsShort: string;
  };
  readonly actions: {
    readonly commandPalette: string;
    readonly openFile: string;
    readonly openUrl: string;
    readonly queue: string;
    readonly alwaysOnTop: string;
    readonly language: string;
    readonly shortcuts: string;
    readonly close: string;
    readonly cancel: string;
    readonly confirm: string;
    readonly undo: string;
    readonly save: string;
    readonly create: string;
    readonly rename: string;
    readonly remove: string;
    readonly delete: string;
    readonly exportLabel: string;
    readonly importLabel: string;
    readonly copyJson: string;
    readonly copied: string;
    readonly dismiss: string;
  };
  readonly theme: {
    readonly groupLabel: string;
    readonly light: string;
    readonly dark: string;
    readonly system: string;
  };
  readonly common: {
    readonly itemsCount: (count: number) => string;
    readonly queueCount: (count: number) => string;
    readonly unknownDuration: string;
    readonly untitled: string;
    readonly browserPlatform: string;
    readonly desktopPlatform: string;
    readonly memoryPlatform: string;
  };
  readonly drop: DropNoticeMessages & {
    readonly overlayTitle: string;
    readonly overlayTitlePlaying: string;
    readonly overlaySubtitle: string;
  };
  readonly library: {
    readonly title: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
    readonly emptyBrowserHint: string;
    readonly emptyFolderTitle: string;
    readonly emptyFolderBody: string;
    readonly addFolder: string;
    readonly scanning: string;
    readonly continueWatchingHeading: string;
    readonly searchPlaceholder: string;
    readonly filterAll: string;
    readonly filterVideo: string;
    readonly filterAudio: string;
    readonly filterImage: string;
    readonly filterFavourites: string;
    readonly clearFilters: string;
    readonly allFolders: string;
    readonly manageFolders: string;
    readonly rescanAll: string;
    readonly removeFolder: string;
    readonly removeFolderConfirm: (name: string) => string;
    readonly folderNeedsPermission: string;
    readonly folderUnavailable: string;
    readonly grantAccess: string;
    readonly reconnectFolder: string;
    readonly watchedBadge: string;
    readonly missingBadge: string;
    readonly folderSessionOnlyNotice: string;
    readonly sortTitle: string;
    readonly sortRecent: string;
    readonly sortAdded: string;
    readonly sortUpdated: string;
    readonly sortDuration: string;
    readonly viewGrid: string;
    readonly viewList: string;
    readonly resume: string;
    readonly play: string;
    readonly playNext: string;
    readonly enqueue: string;
    readonly addFavourite: string;
    readonly removeFavourite: string;
    readonly markWatched: string;
    readonly markUnwatched: string;
    readonly addToPlaylist: string;
    readonly noPlaylistsYet: string;
    readonly revealInFolder: string;
    readonly forgetItem: string;
    readonly itemRemovedNotice: (title: string) => string;
    readonly addedToPlaylistNotice: (playlistName: string) => string;
    readonly addedToQueueNotice: (title: string) => string;
    readonly noMatchesTitle: string;
    readonly noMatchesBody: string;
    readonly openRecentHint: string;
    readonly dropHint: string;
  };
  readonly continueScreen: {
    readonly title: string;
    readonly subtitle: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
  };
  readonly favouritesScreen: {
    readonly title: string;
    readonly subtitle: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
  };
  readonly playlists: {
    readonly title: string;
    readonly subtitle: string;
    readonly createPlaceholder: string;
    readonly createButton: string;
    readonly importM3u: string;
    readonly exportM3u: string;
    readonly renamePrompt: string;
    readonly playAll: string;
    readonly enqueueAll: string;
    readonly moveUp: string;
    readonly moveDown: string;
    readonly removeTrack: string;
    readonly deletePlaylist: string;
    readonly deletePlaylistConfirm: (name: string) => string;
    readonly emptyListTitle: string;
    readonly emptyListBody: string;
    readonly emptyTracksTitle: string;
    readonly emptyTracksBody: string;
    readonly importedNotice: (added: number, skipped: number) => string;
    readonly importRejectedNotice: string;
  };
  readonly history: {
    readonly title: string;
    readonly subtitle: string;
    readonly searchPlaceholder: string;
    readonly clearAll: string;
    readonly clearAllConfirm: string;
    readonly clearEntry: string;
    readonly recordingEnabled: string;
    readonly recordingDisabledHint: string;
    readonly sessionUnavailableHint: string;
    readonly desktopUnavailableHint: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
    readonly sourceFile: string;
    readonly sourceUrl: string;
    readonly sourceLibrary: string;
    readonly completedBadge: string;
    readonly groupToday: string;
    readonly groupYesterday: string;
    readonly groupEarlier: string;
  };
  readonly player: {
    readonly backToLibrary: string;
    readonly videoMode: string;
    readonly musicMode: string;
    readonly imageMode: string;
    readonly hideControls: string;
    readonly showControls: string;
    readonly zoomIn: string;
    readonly zoomOut: string;
    readonly zoomReset: string;
    readonly zoomFit: string;
    readonly saveImage: string;
    readonly enterPageFullscreen: string;
    readonly exitPageFullscreen: string;
    readonly resizeHandleLabel: string;
    readonly resizeHandleHint: string;
    readonly blackScreenTitle: string;
    readonly blackScreenDescription: string;
    readonly playbackErrorTitle: string;
    readonly playbackErrorDescription: string;
    readonly imageErrorTitle: string;
    readonly imageErrorDescription: string;
    readonly recoveryAutoStarting: string;
    readonly dismissRecovery: string;
    readonly openInspectorAction: string;
    readonly desktopFfmpegHint: string;
    readonly showLyrics: string;
    readonly sidePanel: string;
    readonly sidePanelLyrics: string;
    readonly sidePanelQueue: string;
    readonly sidePanelChapters: string;
    readonly noChaptersHint: string;
    readonly audioQualityButton: string;
    readonly displayToolsButton: string;
    readonly videoFitLabel: string;
    readonly fitContain: string;
    readonly fitCover: string;
    readonly fitFill: string;
    readonly rotateLabel: string;
    readonly sleepTimerLabel: string;
    readonly sleepTimerOff: string;
    readonly sleepTimerMinutes: (minutes: number) => string;
    readonly sleepTimerCancel: string;
    readonly volumeOsd: (percent: number) => string;
    readonly subtitlesOnOsd: string;
    readonly subtitlesOffOsd: string;
    readonly moreOptions: string;
    readonly abRepeat: string;
    readonly abSetStart: string;
    readonly abSetEnd: string;
    readonly abClear: string;
    readonly abLabel: (start?: number, end?: number) => string;
    readonly subtitlesButton: string;
    readonly inspectorButton: string;
    readonly queueButton: string;
    readonly stopAndClose: string;
    readonly grantFolderAccess: string;
    readonly folderAccessGranted: string;
    readonly folderAccessDenied: string;
    readonly idleTitle: string;
    readonly idleBody: string;
    readonly idleOpenFile: string;
    readonly idleOpenUrl: string;
    readonly idleBrowseLibrary: string;
    readonly capturedNotice: string;
    readonly captureFailedNotice: string;
    readonly noAudioSubtitles: string;
    readonly lyricsHeading: string;
    readonly noLyricsHint: string;
    readonly loadSubtitleShortcut: string;
    readonly resumeFrom: (formattedTime: string) => string;
    readonly startOver: string;
    readonly dropNoticeDefault: string;
    readonly convertingPill: (percent: number | null) => string;
  };
  readonly subtitles: {
    readonly drawerTitle: string;
    readonly drawerSubtitle: string;
    readonly primaryTab: string;
    readonly secondaryTab: string;
    readonly loadFile: string;
    readonly clearLayer: string;
    readonly loadedFile: (filename: string, count: number) => string;
    readonly engineTrackHint: string;
    readonly parseError: string;
  };
  readonly inspector: {
    readonly title: string;
    readonly subtitle: string;
    readonly statusDirect: string;
    readonly statusConverted: string;
    readonly statusRemux: string;
    readonly statusTranscode: string;
    readonly statusUnsupported: string;
    readonly containerLabel: string;
    readonly engineLabel: string;
    readonly durationLabel: string;
    readonly videoCodecLabel: string;
    readonly audioCodecLabel: string;
    readonly resolutionLabel: string;
    readonly blockersHeading: string;
    readonly suggestionHeading: string;
    readonly remuxToMp4: string;
    readonly transcodeH264: string;
    readonly transcodeSmall: string;
    readonly desktopRequiredNote: string;
    readonly jobProgress: (percent: number) => string;
    readonly jobCompleteNotice: string;
    readonly jobCancelledNotice: string;
    readonly jobFailedNotice: (reason: string) => string;
    readonly cancelJob: string;
  };
  readonly queue: {
    readonly title: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
    readonly shuffle: string;
    readonly repeatOff: string;
    readonly repeatAll: string;
    readonly repeatOne: string;
    readonly clear: string;
    readonly clearConfirm: string;
    readonly saveAsPlaylist: string;
    readonly savedPlaylistNotice: (name: string) => string;
  };
  readonly openUrl: {
    readonly title: string;
    readonly subtitle: string;
    readonly urlLabel: string;
    readonly urlPlaceholder: string;
    readonly titleLabel: string;
    readonly titlePlaceholder: string;
    readonly invalidUrl: string;
    readonly playNow: string;
    readonly enqueue: string;
  };
  readonly shortcuts: {
    readonly title: string;
    readonly subtitle: string;
    readonly sections: {
      readonly transport: string;
      readonly timeline: string;
      readonly subtitlesAndModes: string;
      readonly appNavigation: string;
    };
    readonly items: ReadonlyArray<{
      readonly keys: string;
      readonly description: string;
      readonly section: "transport" | "timeline" | "subtitlesAndModes" | "appNavigation";
    }>;
  };
  readonly commandPalette: {
    readonly placeholder: string;
    readonly empty: string;
    readonly groupNavigation: string;
    readonly groupLibrary: string;
    readonly groupPlaylists: string;
    readonly groupMedia: string;
    readonly groupPlayback: string;
    readonly groupAppearance: string;
    readonly togglePlay: string;
    readonly nextTrack: string;
    readonly previousTrack: string;
    readonly toggleMute: string;
    readonly togglePageFullscreen: string;
    readonly openSubtitles: string;
    readonly openInspector: string;
    readonly toggleAbRepeat: string;
    readonly switchLanguage: string;
    readonly showShortcuts: string;
  };
  readonly settings: {
    readonly title: string;
    readonly subtitle: string;
    readonly sectionAppearance: string;
    readonly sectionLibrary: string;
    readonly sectionPlaybackPrivacy: string;
    readonly sectionWindow: string;
    readonly sectionDiagnostics: string;
    readonly themeLabel: string;
    readonly languageLabel: string;
    readonly foldersLabel: string;
    readonly folderUnavailableWeb: string;
    readonly historyEnabledLabel: string;
    readonly persistGrantsLabel: string;
    readonly persistGrantsDescription: string;
    readonly folderReady: string;
    readonly folderNeedsGrant: string;
    readonly folderMissing: string;
    readonly desktopEngineLabel: string;
    readonly desktopEngineDescription: string;
    readonly desktopEngineMpv: string;
    readonly desktopEngineWebView: string;
    readonly desktopEngineUnavailable: string;
    readonly hwdecLabel: string;
    readonly hwdecDescription: string;
    readonly autoConvertLabel: string;
    readonly autoConvertDescription: string;
    readonly historyRetentionLabel: string;
    readonly completionThresholdLabel: string;
    readonly nearStartLabel: string;
    readonly clearAllData: string;
    readonly clearAllConfirm: string;
    readonly clearAllDescription: string;
    readonly alwaysOnTopLabel: string;
    readonly capabilityColumn: string;
    readonly statusColumn: string;
    readonly supported: string;
    readonly unavailable: string;
    readonly runtimeLabel: string;
    readonly storageKindLabel: string;
    readonly probeEngineLabel: string;
    readonly toolsLabel: string;
    readonly repairWarning: (fields: string) => string;
  };
  readonly contextMenu: {
    readonly playFromHere: string;
    readonly viewMode: string;
    readonly sortBy: string;
    readonly filterBy: string;
    readonly playbackSpeed: string;
    readonly displayAndRotate: string;
    readonly rotate90: string;
    readonly seekBack10: string;
    readonly seekForward10: string;
    readonly toggleHud: string;
    readonly openFolder: string;
    readonly refresh: string;
    readonly toggleTheme: string;
  };
  readonly mediaUi: {
    readonly controls: PlayerControlLabels;
    readonly viewport: PlayerViewportLabels;
    readonly subtitleLayer: SubtitleLayerControlsLabels;
    readonly rateMenu: PlaybackRateMenuLabels;
    readonly audioTrackMenu: AudioTrackMenuLabels;
    readonly chapterMenu: ChapterMenuLabels;
    readonly qualityMenu: QualityMenuLabels;
  };
}

const ZH_PRESET_LABELS: Record<SubtitleStylePresetId, string> = {
  classic: "经典白字 — 白色文字配柔和深色描边",
  large: "大号清晰 — 放大字号与强化描边，远距观看更清晰",
  "high-contrast": "高对比度 — 高可见度纯白字幕配深色底框",
  minimal: "极简风格 — 轻盈简洁排版，减少画面遮挡",
};

const EN_MESSAGES: Messages = {
  brand: {
    name: "Luma",
    tagline: "Universal Media Workbench",
  },
  nav: {
    skipToMain: "Skip to main content",
    menuToggle: "Toggle navigation",
    mobileNavigation: "Mobile navigation",
    collapseSidebar: "Collapse sidebar",
    expandSidebar: "Expand sidebar",
    sectionLibrary: "Collections",
    sectionFolders: "Folders",
    sectionWorkspace: "Workspace",
    openMenu: "Open",
    searchPlaceholder: "Search...",
    library: "Library",
    continueWatching: "Continue Watching",
    favourites: "Favourites",
    playlists: "Playlists",
    history: "History",
    nowPlaying: "Now Playing",
    settings: "Settings & Diagnostics",
    settingsShort: "Settings",
  },
  actions: {
    commandPalette: "Command Palette",
    openFile: "Open file",
    openUrl: "Open URL",
    queue: "Queue",
    alwaysOnTop: "Always on top",
    language: "Language",
    shortcuts: "Shortcuts",
    close: "Close",
    cancel: "Cancel",
    confirm: "Confirm",
    undo: "Undo",
    save: "Save",
    create: "Create",
    rename: "Rename",
    remove: "Remove",
    delete: "Delete",
    exportLabel: "Export",
    importLabel: "Import",
    copyJson: "Copy diagnostics JSON",
    copied: "Copied",
    dismiss: "Dismiss",
  },
  theme: {
    groupLabel: "Theme",
    light: "Light",
    dark: "Dark",
    system: "System",
  },
  common: {
    itemsCount: (count) => (count === 1 ? "1 item" : `${count} items`),
    queueCount: (count) => (count === 1 ? "1 in queue" : `${count} in queue`),
    unknownDuration: "Unknown",
    untitled: "Untitled",
    browserPlatform: "Web",
    desktopPlatform: "Desktop",
    memoryPlatform: "Memory",
  },
  drop: {
    overlayTitle: "Drop files to play in Luma",
    overlayTitlePlaying: "Drop media to play or subtitles to attach",
    overlaySubtitle: "Supports video, audio, .srt / .vtt / .ass / .lrc subtitles, and playlists",
    unsupportedType: "Luma does not play this kind of file.",
    oversize: "This file is larger than Luma will open.",
    blockedScheme: "Luma only opens http and https links.",
    unreadable: "The file could not be read.",
    playlistDesktopOnly:
      "A playlist of local files needs the desktop build — a browser cannot open a path.",
    subtitleNeedsMedia: "Open something first — a subtitle attaches to what is playing.",
  },
  library: {
    title: "Library",
    emptyTitle: "No library folders yet",
    emptyBody: "Add a folder to scan local media, or open files and network streams right away.",
    emptyBrowserHint: "Choose a song or video on your device, or paste a link.",
    emptyFolderTitle: "This folder has no media yet",
    emptyFolderBody: "Add supported video or audio files to the folder and rescan.",
    addFolder: "Add a folder",
    scanning: "Scanning folders...",
    continueWatchingHeading: "Continue watching",
    searchPlaceholder: "Search titles, codecs, or paths...",
    filterAll: "All",
    filterVideo: "Video",
    filterAudio: "Audio",
    filterImage: "Images",
    filterFavourites: "Favourites",
    clearFilters: "Clear filters",
    allFolders: "All folders",
    manageFolders: "Folders",
    rescanAll: "Rescan",
    removeFolder: "Remove folder",
    removeFolderConfirm: (name) =>
      `Remove "${name}" from your library? Files on disk will not be deleted.`,
    folderNeedsPermission: "Permission needed to access this folder after reload",
    folderUnavailable: "Folder unavailable or drive disconnected",
    grantAccess: "Grant access",
    reconnectFolder: "Reconnect",
    watchedBadge: "Watched",
    missingBadge: "Missing",
    folderSessionOnlyNotice:
      "This browser cannot persist folder handles across reloads. Re-add folders after refreshing if needed.",
    sortTitle: "Title",
    sortRecent: "Recently played",
    sortAdded: "Recently added",
    sortUpdated: "Recently updated",
    sortDuration: "Duration",
    viewGrid: "Grid",
    viewList: "List",
    resume: "Resume",
    play: "Play",
    playNext: "Play next",
    enqueue: "Add to queue",
    addFavourite: "Add to favourites",
    removeFavourite: "Remove favourite",
    markWatched: "Mark as watched",
    markUnwatched: "Mark as unwatched",
    addToPlaylist: "Add to playlist",
    noPlaylistsYet: "Create a playlist first",
    revealInFolder: "Reveal in folder",
    forgetItem: "Remove from library",
    itemRemovedNotice: (title) => `Removed "${title}" from library`,
    addedToPlaylistNotice: (name) => `Added to "${name}"`,
    addedToQueueNotice: (title) => `Added "${title}" to queue`,
    noMatchesTitle: "No matching items",
    noMatchesBody: "Try clearing the search query or switching filters.",
    openRecentHint: "Added to queue",
    dropHint: "Drop media, subtitle files (.srt, .ass, .vtt, .lrc), or folders anywhere",
  },
  continueScreen: {
    title: "Continue Watching",
    subtitle: "Pick up right where you left off across videos and podcasts.",
    emptyTitle: "Nothing in progress",
    emptyBody: "Items appear here once you watch past the opening seconds.",
  },
  favouritesScreen: {
    title: "Favourites",
    subtitle: "Starred films, episodes, and tracks kept close at hand.",
    emptyTitle: "No favourites yet",
    emptyBody: "Use the star action on any media item to pin it here.",
  },
  playlists: {
    title: "Playlists",
    subtitle: "Organize local tracks and streams or import and export M3U playlists.",
    createPlaceholder: "New playlist name...",
    createButton: "New playlist",
    importM3u: "Import M3U",
    exportM3u: "Export M3U",
    renamePrompt: "Rename playlist",
    playAll: "Play all",
    enqueueAll: "Enqueue all",
    moveUp: "Move up",
    moveDown: "Move down",
    removeTrack: "Remove from playlist",
    deletePlaylist: "Delete playlist",
    deletePlaylistConfirm: (name) => `Delete "${name}"? Your media files will be kept.`,
    emptyListTitle: "No playlists yet",
    emptyListBody: "Create a playlist or import an .m3u/.m3u8 file to get started.",
    emptyTracksTitle: "Playlist is empty",
    emptyTracksBody: "Add items from your library or save your active playback queue.",
    importedNotice: (added, skipped) =>
      skipped > 0 ? `Imported ${added} tracks (${skipped} skipped)` : `Imported ${added} tracks`,
    importRejectedNotice: "This playlist could not be imported.",
  },
  history: {
    title: "History",
    subtitle: "Recent local files and network streams played in this session and library.",
    searchPlaceholder: "Filter history...",
    clearAll: "Clear history",
    clearAllConfirm: "Clear all playback history? Resume positions will be kept.",
    clearEntry: "Remove entry",
    recordingEnabled: "Record playback history",
    recordingDisabledHint: "History recording is paused in privacy settings.",
    sessionUnavailableHint: "Temporary browser files cannot be reopened after reloading.",
    desktopUnavailableHint:
      "This older record did not store a file path. Reopen the file once to remember it.",
    emptyTitle: "No playback history yet",
    emptyBody: "Media you play will appear here with timestamps for quick replay.",
    sourceFile: "Local file",
    sourceUrl: "Stream URL",
    sourceLibrary: "Library",
    completedBadge: "Finished",
    groupToday: "Today",
    groupYesterday: "Yesterday",
    groupEarlier: "Earlier",
  },
  player: {
    backToLibrary: "Back to library",
    videoMode: "Video",
    musicMode: "Music",
    imageMode: "Image",
    hideControls: "Hide toolbar (H)",
    showControls: "Show toolbar (H)",
    zoomIn: "Zoom in (+)",
    zoomOut: "Zoom out (-)",
    zoomReset: "Reset zoom (0)",
    zoomFit: "Fit",
    saveImage: "Save as PNG",
    enterPageFullscreen: "Page fullscreen",
    exitPageFullscreen: "Exit page fullscreen",
    resizeHandleLabel: "Resize player and side panel",
    resizeHandleHint: "Drag to resize, double-click to reset",
    blackScreenTitle: "Video track could not be decoded",
    blackScreenDescription:
      "Audio is playing, but this playback engine cannot decode the video codec in this file. Convert it locally to restore picture.",
    playbackErrorTitle: "Unable to play this video directly",
    playbackErrorDescription:
      "This container or codec is not directly supported by the current playback engine. Convert it locally to play smoothly.",
    imageErrorTitle: "Unable to display this image",
    imageErrorDescription:
      "This image file may be damaged, inaccessible, or in an unsupported format.",
    recoveryAutoStarting: "Automatically converting incompatible video…",
    dismissRecovery: "Dismiss",
    openInspectorAction: "Media diagnostics",
    desktopFfmpegHint:
      "Local FFmpeg remux and H.264 transcode recovery are available in the Luma desktop app.",
    showLyrics: "Lyrics panel",
    sidePanel: "Side panel",
    sidePanelLyrics: "Lyrics",
    sidePanelQueue: "Queue",
    sidePanelChapters: "Chapters",
    noChaptersHint: "No chapter markers were found in this media.",
    audioQualityButton: "Audio & Quality",
    displayToolsButton: "Display & Tools",
    videoFitLabel: "Video fit",
    fitContain: "Fit",
    fitCover: "Crop",
    fitFill: "Stretch",
    rotateLabel: "Rotate",
    sleepTimerLabel: "Sleep timer",
    sleepTimerOff: "Off",
    sleepTimerMinutes: (minutes) => `${minutes} min`,
    sleepTimerCancel: "Cancel sleep timer",
    volumeOsd: (percent) => `Volume ${percent}%`,
    subtitlesOnOsd: "Subtitles on",
    subtitlesOffOsd: "Subtitles off",
    moreOptions: "More",
    abRepeat: "A-B",
    abSetStart: "Set A",
    abSetEnd: "Set B",
    abClear: "Clear A-B",
    abLabel: (start, end) => {
      if (start !== undefined && end !== undefined) return "A-B Active";
      if (start !== undefined) return "Set B";
      return "A-B Loop";
    },
    subtitlesButton: "Subtitles",
    inspectorButton: "Inspector",
    queueButton: "Queue",
    stopAndClose: "Stop playback",
    grantFolderAccess: "Grant folder access",
    folderAccessGranted: "Folder access granted. Retrying playback…",
    folderAccessDenied: "Folder access was not granted.",
    idleTitle: "Ready to play",
    idleBody:
      "Open a local video or audio file, paste an HLS or DASH stream URL, or pick an item from your library.",
    idleOpenFile: "Open file",
    idleOpenUrl: "Open URL",
    idleBrowseLibrary: "Browse library",
    capturedNotice: "Screenshot saved as PNG",
    captureFailedNotice: "Could not capture frame from current surface",
    noAudioSubtitles: "No synchronized lyrics or subtitles loaded.",
    lyricsHeading: "Synced lyrics & subtitles",
    noLyricsHint: "Load an .lrc, .srt, .vtt, or .ass subtitle file to view live synced lines.",
    loadSubtitleShortcut: "Load subtitle / LRC",
    resumeFrom: (formattedTime) => `Resume from ${formattedTime}`,
    startOver: "Start over",
    dropNoticeDefault: "Files dropped onto player",
    convertingPill: (percent) =>
      percent === null ? "Converting…" : `Converting ${percent}%`,
  },
  subtitles: {
    drawerTitle: "Dual Subtitle Studio",
    drawerSubtitle: "Configure primary and secondary subtitle layers independently.",
    primaryTab: "Primary layer",
    secondaryTab: "Secondary layer",
    loadFile: "Load subtitle file",
    clearLayer: "Clear cues",
    loadedFile: (filename, count) => `${filename} (${count} cues)`,
    engineTrackHint: "Built-in container subtitle tracks are selectable from the track list.",
    parseError: "Could not parse the selected subtitle file.",
  },
  inspector: {
    title: "Media Inspector & Compatibility",
    subtitle: "Container probe, playback strategy analysis, and desktop conversion.",
    statusDirect: "Direct Play",
    statusConverted: "Converted & Playing",
    statusRemux: "Remux Recommended",
    statusTranscode: "Transcode Recommended",
    statusUnsupported: "Unsupported",
    containerLabel: "Container",
    engineLabel: "Playback engine",
    durationLabel: "Duration",
    videoCodecLabel: "Video codec",
    audioCodecLabel: "Audio codec",
    resolutionLabel: "Resolution",
    blockersHeading: "Detected compatibility blockers",
    suggestionHeading: "Recommended actions",
    remuxToMp4: "Remux to MP4 (Fast, lossless)",
    transcodeH264: "Transcode to H.264 / AAC",
    transcodeSmall: "Transcode compact MP4",
    desktopRequiredNote: "FFmpeg remux and transcode jobs are available in the Luma desktop app.",
    jobProgress: (percent) => `Processing ${percent}%`,
    jobCompleteNotice: "Media conversion finished. Switched playback to converted output.",
    jobCancelledNotice: "Conversion cancelled.",
    jobFailedNotice: (reason) => `Conversion failed: ${reason}`,
    cancelJob: "Cancel job",
  },
  queue: {
    title: "Playback Queue",
    emptyTitle: "Queue is empty",
    emptyBody: "Open multiple files or enqueue items from your library.",
    shuffle: "Shuffle",
    repeatOff: "Repeat off",
    repeatAll: "Repeat all",
    repeatOne: "Repeat one",
    clear: "Clear queue",
    clearConfirm: "Clear all items in the playback queue and stop active playback?",
    saveAsPlaylist: "Save as playlist",
    savedPlaylistNotice: (name) => `Saved queue as "${name}"`,
  },
  openUrl: {
    title: "Open Network Stream or Media URL",
    subtitle: "Supports direct MP4/WebM/MP3 URLs, HLS (.m3u8), and MPEG-DASH (.mpd) manifests.",
    urlLabel: "Media or manifest URL",
    urlPlaceholder: "https://example.com/stream/master.m3u8",
    titleLabel: "Display title (optional)",
    titlePlaceholder: "Leave empty to infer from URL",
    invalidUrl: "Enter a valid http:// or https:// media URL.",
    playNow: "Play now",
    enqueue: "Add to queue",
  },
  shortcuts: {
    title: "Keyboard Shortcuts",
    subtitle: "Quick controls across playback and navigation.",
    sections: {
      transport: "Transport & Volume",
      timeline: "Seeking & Speed",
      subtitlesAndModes: "Workbench",
      appNavigation: "Global Shell",
    },
    items: [
      { keys: "Space / K", description: "Play or pause", section: "transport" },
      { keys: "M", description: "Toggle mute", section: "transport" },
      { keys: "W", description: "Toggle page fullscreen", section: "transport" },
      { keys: "F", description: "Toggle system fullscreen", section: "transport" },
      { keys: "ArrowUp / ArrowDown", description: "Adjust volume", section: "transport" },
      {
        keys: "ArrowLeft / ArrowRight",
        description: "Seek 5 seconds back or forward",
        section: "timeline",
      },
      { keys: "P / N", description: "Previous or next track", section: "transport" },
      { keys: "G / Ctrl + T", description: "Jump to time and bookmarks", section: "timeline" },
      { keys: "J / L", description: "Seek 10 seconds back or forward", section: "timeline" },
      { keys: ". / ,", description: "Step one frame while paused", section: "timeline" },
      { keys: "[ / ]", description: "Decrease or increase playback speed", section: "timeline" },
      { keys: "C", description: "Toggle primary subtitles", section: "subtitlesAndModes" },
      { keys: "H", description: "Hide or show floating toolbar", section: "subtitlesAndModes" },
      { keys: "+ / - / 0", description: "Zoom or reset image view", section: "subtitlesAndModes" },
      { keys: "R", description: "Rotate image 90°", section: "subtitlesAndModes" },
      { keys: "S", description: "Save screenshot / image (PNG)", section: "subtitlesAndModes" },
      { keys: "Ctrl + K / Cmd + K", description: "Open Command Palette", section: "appNavigation" },
      { keys: "?", description: "Show keyboard shortcuts", section: "appNavigation" },
    ],
  },
  commandPalette: {
    placeholder: "Search commands, screens, or actions...",
    empty: "No matching commands.",
    groupNavigation: "Navigation",
    groupLibrary: "Library",
    groupPlaylists: "Playlists",
    groupMedia: "Media & Files",
    groupPlayback: "Playback",
    groupAppearance: "Appearance & Locale",
    togglePlay: "Toggle Play / Pause",
    nextTrack: "Next in Queue",
    previousTrack: "Previous in Queue",
    toggleMute: "Toggle Mute",
    togglePageFullscreen: "Toggle Page Fullscreen",
    openSubtitles: "Open Dual Subtitle Studio",
    openInspector: "Open Media Inspector",
    toggleAbRepeat: "Cycle A-B Loop",
    switchLanguage: "Switch Language (EN / 中文)",
    showShortcuts: "Keyboard Shortcuts",
  },
  settings: {
    title: "Settings & Diagnostics",
    subtitle: "Configure appearance, library rules, privacy, and inspect runtime health.",
    sectionAppearance: "Appearance & Language",
    sectionLibrary: "Library Folders",
    sectionPlaybackPrivacy: "Playback & Privacy",
    sectionWindow: "Desktop Window",
    sectionDiagnostics: "Playback compatibility",
    themeLabel: "Color theme",
    languageLabel: "Interface language",
    foldersLabel: "Watched folders",
    folderUnavailableWeb: "Directory scanning is unavailable in this browser environment.",
    historyEnabledLabel: "Save playback history",
    persistGrantsLabel: "Remember opened folders and files across restarts",
    persistGrantsDescription:
      "Save desktop file & folder access grants locally so library folders and recent files reopen automatically. Turning this off deletes saved grants immediately.",
    folderReady: "Ready",
    folderNeedsGrant: "Needs access",
    folderMissing: "Unavailable",
    desktopEngineLabel: "Desktop playback engine",
    desktopEngineDescription:
      "Select the preferred playback engine for newly opened media. The app uses WebView if native video rendering is unavailable.",
    desktopEngineMpv: "Native libmpv (Recommended)",
    desktopEngineWebView: "System WebView",
    desktopEngineUnavailable: "Native playback is unavailable. Luma will use WebView.",
    hwdecLabel: "Hardware-accelerated decoding",
    hwdecDescription:
      "Use GPU hardware video decoding (auto-safe) in libmpv. Disable if your GPU driver shows glitches.",
    autoConvertLabel: "Auto-convert incompatible local videos",
    autoConvertDescription:
      "Automatically remux or transcode local formats like WMV or unsupported HEVC with FFmpeg when opened.",
    historyRetentionLabel: "History retention limit",
    completionThresholdLabel: "Mark finished threshold (%)",
    nearStartLabel: "Minimum resume position (seconds)",
    clearAllData: "Clear all library data",
    clearAllConfirm: "Clear everything",
    clearAllDescription:
      "Remove all indexed folders, playlists, playback history, and resume positions? Your files on disk will remain untouched.",
    alwaysOnTopLabel: "Keep window always on top",
    capabilityColumn: "Capability",
    statusColumn: "Status",
    supported: "Supported",
    unavailable: "Unavailable",
    runtimeLabel: "Platform & runtime",
    storageKindLabel: "Storage backend",
    probeEngineLabel: "Probe engine",
    toolsLabel: "Bundled tools",
    repairWarning: (fields) => `Coerced invalid settings: ${fields}`,
  },
  contextMenu: {
    playFromHere: "Play from here",
    viewMode: "View mode",
    sortBy: "Sort by",
    filterBy: "Filter",
    playbackSpeed: "Playback speed",
    displayAndRotate: "Display & rotate",
    rotate90: "Rotate 90°",
    seekBack10: "Back 10 seconds",
    seekForward10: "Forward 10 seconds",
    toggleHud: "Show / hide toolbar",
    openFolder: "Open folder",
    refresh: "Refresh",
    toggleTheme: "Theme",
  },
  mediaUi: {
    controls: {
      region: "Player controls",
      play: "Play",
      pause: "Pause",
      previous: "Previous",
      next: "Next",
      stop: "Stop",
      seekBack: "Back 5 seconds",
      seekForward: "Forward 5 seconds",
      timeline: "Playback position",
      live: "Live",
      mute: "Mute",
      unmute: "Unmute",
      volume: "Volume",
      screenshot: "Screenshot",
      screenshotFailed: "Could not capture frame from current surface",
      enterPip: "Picture in picture",
      exitPip: "Exit picture in picture",
      enterPageFullscreen: "Page fullscreen",
      exitPageFullscreen: "Exit page fullscreen",
      enterFullscreen: "Fullscreen",
      exitFullscreen: "Exit fullscreen",
    },
    viewport: {
      loading: "Loading",
      retry: "Try again",
      replay: "Play again",
    },
    subtitleLayer: {},
    rateMenu: {},
    audioTrackMenu: {},
    chapterMenu: {},
    qualityMenu: {},
  },
};

const ZH_MESSAGES: Messages = {
  brand: {
    name: "Luma",
    tagline: "全能媒体工作台",
  },
  nav: {
    skipToMain: "跳至主内容",
    menuToggle: "切换导航栏",
    mobileNavigation: "手机导航",
    collapseSidebar: "收起侧边栏",
    expandSidebar: "展开侧边栏",
    sectionLibrary: "媒体收藏",
    sectionFolders: "文件夹",
    sectionWorkspace: "工作区",
    openMenu: "打开",
    searchPlaceholder: "搜索...",
    library: "媒体库",
    continueWatching: "继续观看",
    favourites: "我的收藏",
    playlists: "播放列表",
    history: "播放历史",
    nowPlaying: "正在播放",
    settings: "设置与诊断",
    settingsShort: "设置",
  },
  actions: {
    commandPalette: "命令面板",
    openFile: "打开文件",
    openUrl: "打开网络流",
    queue: "播放队列",
    alwaysOnTop: "窗口置顶",
    language: "语言",
    shortcuts: "快捷键",
    close: "关闭",
    cancel: "取消",
    confirm: "确认",
    undo: "撤销",
    save: "保存",
    create: "创建",
    rename: "重命名",
    remove: "移除",
    delete: "删除",
    exportLabel: "导出",
    importLabel: "导入",
    copyJson: "复制诊断 JSON",
    copied: "已复制",
    dismiss: "忽略",
  },
  theme: {
    groupLabel: "主题",
    light: "浅色",
    dark: "深色",
    system: "跟随系统",
  },
  common: {
    itemsCount: (count) => `${count} 项`,
    queueCount: (count) => `队列中 ${count} 项`,
    unknownDuration: "未知",
    untitled: "未命名",
    browserPlatform: "网页端",
    desktopPlatform: "桌面端",
    memoryPlatform: "内存测试",
  },
  drop: {
    overlayTitle: "松开即可在 Luma 中播放",
    overlayTitlePlaying: "松开播放媒体，或为当前影片加载字幕",
    overlaySubtitle: "支持音视频、.srt / .vtt / .ass / .lrc 字幕及播放列表",
    unsupportedType: "Luma 暂不支持播放此类型的文件。",
    oversize: "此文件超出 Luma 允许打开的大小限制。",
    blockedScheme: "Luma 仅支持打开 http 和 https 网络链接。",
    unreadable: "无法读取该文件。",
    playlistDesktopOnly: "本地路径播放列表需要在桌面客户端中打开，浏览器无法直接访问磁盘路径。",
    subtitleNeedsMedia: "请先打开视频或音频文件，字幕将自动挂载到当前播放内容。",
  },
  library: {
    title: "媒体库",
    emptyTitle: "从一首歌或一部电影开始",
    emptyBody: "直接打开文件播放，或添加文件夹来整理音乐和视频。",
    emptyBrowserHint: "选择设备上的音视频文件，或粘贴播放链接。",
    emptyFolderTitle: "此文件夹中还没有媒体文件",
    emptyFolderBody: "向文件夹放入支持的视频或音频文件后重新扫描即可。",
    addFolder: "添加文件夹",
    scanning: "正在扫描媒体文件夹...",
    continueWatchingHeading: "继续观看",
    searchPlaceholder: "搜索标题、编码或路径...",
    filterAll: "全部",
    filterVideo: "视频",
    filterAudio: "音频",
    filterImage: "图片",
    filterFavourites: "已收藏",
    clearFilters: "清除筛选",
    allFolders: "全部文件夹",
    manageFolders: "文件夹",
    rescanAll: "重新扫描",
    removeFolder: "移除文件夹",
    removeFolderConfirm: (name) => `确定从媒体库移除文件夹「${name}」？磁盘上的原始文件不会被删除。`,
    folderNeedsPermission: "页面刷新后需要重新授权以访问此文件夹",
    folderUnavailable: "文件夹不可用或磁盘未挂载",
    grantAccess: "恢复授权",
    reconnectFolder: "重新选择",
    watchedBadge: "已看",
    missingBadge: "缺失",
    folderSessionOnlyNotice: "当前浏览器不支持跨刷新持久化文件夹权限，刷新后如无法播放请重新添加文件夹。",
    sortTitle: "按标题",
    sortRecent: "最近播放",
    sortAdded: "最近添加",
    sortUpdated: "最近更新",
    sortDuration: "按时长",
    viewGrid: "网格",
    viewList: "列表",
    resume: "继续播放",
    play: "播放",
    playNext: "下一首播放",
    enqueue: "加入队列",
    addFavourite: "收藏",
    removeFavourite: "取消收藏",
    markWatched: "标为已看",
    markUnwatched: "标为未看",
    addToPlaylist: "添加到播放列表",
    noPlaylistsYet: "请先创建播放列表",
    revealInFolder: "在文件夹中显示",
    forgetItem: "从媒体库移除",
    itemRemovedNotice: (title) => `已从媒体库移除「${title}」`,
    addedToPlaylistNotice: (name) => `已添加到「${name}」`,
    addedToQueueNotice: (title) => `已将「${title}」加入队列`,
    noMatchesTitle: "没有匹配的项目",
    noMatchesBody: "请尝试清空搜索关键词或切换筛选条件。",
    openRecentHint: "已加入队列",
    dropHint: "支持拖放视频、音频、字幕文件 (.srt/.ass/.vtt/.lrc) 或文件夹",
  },
  continueScreen: {
    title: "继续观看",
    subtitle: "无缝衔接上次观看进度。",
    emptyTitle: "暂无进行中的项目",
    emptyBody: "播放超过片头后，进度会自动保留在此处。",
  },
  favouritesScreen: {
    title: "我的收藏",
    subtitle: "收藏的影片、剧集与无损音乐随时即点即播。",
    emptyTitle: "暂无收藏项目",
    emptyBody: "在媒体卡片或右键菜单中点击星标即可收藏。",
  },
  playlists: {
    title: "播放列表",
    subtitle: "管理自建列表，支持导入与导出标准 M3U 播放列表。",
    createPlaceholder: "输入新列表名称...",
    createButton: "新建列表",
    importM3u: "导入 M3U",
    exportM3u: "导出 M3U",
    renamePrompt: "重命名列表",
    playAll: "全部播放",
    enqueueAll: "全部加入队列",
    moveUp: "上移",
    moveDown: "下移",
    removeTrack: "从列表移除",
    deletePlaylist: "删除列表",
    deletePlaylistConfirm: (name) => `删除播放列表「${name}」？原媒体文件将保留。`,
    emptyListTitle: "暂无播放列表",
    emptyListBody: "创建一个新列表，或导入现有的 .m3u / .m3u8 文件。",
    emptyTracksTitle: "列表为空",
    emptyTracksBody: "从媒体库添加项目，或将当前播放队列保存为列表。",
    importedNotice: (added, skipped) =>
      skipped > 0 ? `已导入 ${added} 项（跳过 ${skipped} 项）` : `已导入 ${added} 项`,
    importRejectedNotice: "无法导入此播放列表，文件格式不受支持或被安全策略拦截。",
  },
  history: {
    title: "播放历史",
    subtitle: "记录本设备近期播放的本地媒体与网络流。",
    searchPlaceholder: "搜索历史记录...",
    clearAll: "清空历史",
    clearAllConfirm: "清除所有播放历史？续播进度将被保留。",
    clearEntry: "删除此条记录",
    recordingEnabled: "记录播放历史",
    recordingDisabledHint: "隐私设置中已暂停记录播放历史。",
    sessionUnavailableHint: "浏览器临时文件刷新后无法直接重播，请重新打开。",
    desktopUnavailableHint: "早期记录未保存文件路径，重新打开一次即可记住。",
    emptyTitle: "暂无播放历史",
    emptyBody: "您播放过的视频与音频会按时间记录在这里。",
    sourceFile: "本地文件",
    sourceUrl: "网络流",
    sourceLibrary: "媒体库",
    completedBadge: "已看完",
    groupToday: "今天",
    groupYesterday: "昨天",
    groupEarlier: "更早",
  },
  player: {
    backToLibrary: "返回媒体库",
    videoMode: "视频模式",
    musicMode: "音乐模式",
    imageMode: "图片",
    hideControls: "隐藏工具栏 (H)",
    showControls: "显示工具栏 (H)",
    zoomIn: "放大 (+)",
    zoomOut: "缩小 (-)",
    zoomReset: "重置缩放 (0)",
    zoomFit: "适应",
    saveImage: "导出为 PNG",
    enterPageFullscreen: "页面全屏",
    exitPageFullscreen: "退出页面全屏",
    resizeHandleLabel: "拖动调整播放器与侧栏比例",
    resizeHandleHint: "拖动调整宽度，双击恢复默认",
    blackScreenTitle: "视频画面无法直接解码",
    blackScreenDescription:
      "当前音频可正常播放，但本机播放引擎不支持该文件的视频编码。可一键调用 FFmpeg 转换后恢复画面。",
    playbackErrorTitle: "当前视频无法直接播放",
    playbackErrorDescription:
      "该视频封装或编码格式无法被当前播放引擎直放，可尝试无损转封装或转码为兼容 MP4。",
    imageErrorTitle: "当前图片无法显示",
    imageErrorDescription: "该图片文件可能已损坏、无读取权限或格式暂不受支持。",
    recoveryAutoStarting: "正在自动转换不兼容的视频…",
    dismissRecovery: "暂不处理",
    openInspectorAction: "查看媒体诊断",
    desktopFfmpegHint: "在桌面端安装 FFmpeg 即可一键无损转封装或转码播放。",
    showLyrics: "歌词面板",
    sidePanel: "侧栏",
    sidePanelLyrics: "歌词",
    sidePanelQueue: "队列",
    sidePanelChapters: "章节",
    noChaptersHint: "当前媒体未包含章节标记。",
    audioQualityButton: "音轨与清晰度",
    displayToolsButton: "画面与工具",
    videoFitLabel: "画面比例",
    fitContain: "等比适应",
    fitCover: "裁剪填充",
    fitFill: "拉伸填充",
    rotateLabel: "画面旋转",
    sleepTimerLabel: "睡眠定时",
    sleepTimerOff: "关闭",
    sleepTimerMinutes: (minutes) => `${minutes} 分钟`,
    sleepTimerCancel: "取消睡眠定时",
    volumeOsd: (percent) => `音量 ${percent}%`,
    subtitlesOnOsd: "主字幕已开启",
    subtitlesOffOsd: "主字幕已关闭",
    moreOptions: "更多",
    abRepeat: "A-B 复读",
    abSetStart: "设 A 点",
    abSetEnd: "设 B 点",
    abClear: "清除复读",
    abLabel: (start, end) => {
      if (start !== undefined && end !== undefined) return "A-B 复读中";
      if (start !== undefined) return "设定 B 点";
      return "A-B 复读";
    },
    subtitlesButton: "字幕",
    inspectorButton: "媒体诊断",
    queueButton: "队列",
    stopAndClose: "停止并关闭迷你栏",
    grantFolderAccess: "恢复文件夹权限",
    folderAccessGranted: "已恢复文件夹权限，正在重试播放…",
    folderAccessDenied: "未授予文件夹读取权限。",
    idleTitle: "准备就绪",
    idleBody: "打开本地音视频文件、粘贴 HLS / DASH 直播与点播地址，或从媒体库选择内容播放。",
    idleOpenFile: "打开文件",
    idleOpenUrl: "打开网络流",
    idleBrowseLibrary: "浏览媒体库",
    capturedNotice: "已保存 PNG 视频截图",
    captureFailedNotice: "当前播放画面暂不支持截图",
    noAudioSubtitles: "尚未加载同步歌词或字幕。",
    lyricsHeading: "同步歌词与字幕",
    noLyricsHint: "加载 .lrc、.srt、.vtt 或 .ass 文件即可跟随播放高亮滚动。",
    loadSubtitleShortcut: "加载字幕 / LRC",
    resumeFrom: (formattedTime) => `从 ${formattedTime} 继续`,
    startOver: "从头播放",
    dropNoticeDefault: "已处理拖放的文件",
    convertingPill: (percent) =>
      percent === null ? "转换中…" : `转换中 ${percent}%`,
  },
  subtitles: {
    drawerTitle: "双语字幕工作台",
    drawerSubtitle: "为主副两条字幕轨道独立调整时间偏移、字号、描边与位置。",
    primaryTab: "主字幕层",
    secondaryTab: "副字幕层",
    loadFile: "加载字幕文件",
    clearLayer: "清空字幕",
    loadedFile: (filename, count) => `${filename}（${count} 条）`,
    engineTrackHint: "视频内置字幕轨可在轨道菜单中直接切换。",
    parseError: "无法解析所选字幕文件。",
  },
  inspector: {
    title: "媒体信息与兼容性诊断",
    subtitle: "自动分析封装格式、编解码支持度，并按需调用桌面端转封装与转码。",
    statusDirect: "原生直出播放",
    statusConverted: "已转换并在播放",
    statusRemux: "建议无损转封装",
    statusTranscode: "建议兼容性转码",
    statusUnsupported: "浏览器暂不支持",
    containerLabel: "容器格式",
    engineLabel: "播放引擎",
    durationLabel: "媒体时长",
    videoCodecLabel: "视频编码",
    audioCodecLabel: "音频编码",
    resolutionLabel: "分辨率",
    blockersHeading: "检测到的兼容性问题",
    suggestionHeading: "推荐处理方案",
    remuxToMp4: "快速转封装为 MP4（无损）",
    transcodeH264: "转码为 H.264 / AAC",
    transcodeSmall: "转码为轻量兼容 MP4",
    desktopRequiredNote: "FFmpeg 后台转封装与转码任务仅在 Luma 桌面客户端提供。",
    jobProgress: (percent) => `处理进度 ${percent}%`,
    jobCompleteNotice: "媒体转换完成，已自动切换至转换后文件播放。",
    jobCancelledNotice: "已取消转换任务。",
    jobFailedNotice: (reason) => `转换失败：${reason}`,
    cancelJob: "取消任务",
  },
  queue: {
    title: "播放队列",
    emptyTitle: "当前队列为空",
    emptyBody: "一次打开多个文件，或在媒体库中添加至队列。",
    shuffle: "随机播放",
    repeatOff: "顺序播放",
    repeatAll: "列表循环",
    repeatOne: "单曲循环",
    clear: "清空队列",
    clearConfirm: "确定清空当前播放队列并停止播放？",
    saveAsPlaylist: "保存为列表",
    savedPlaylistNotice: (name) => `已保存队列为“${name}”`,
  },
  openUrl: {
    title: "打开网络流或在线媒体",
    subtitle: "支持直链 MP4 / WebM / MP3，以及 HLS (.m3u8) 与 MPEG-DASH (.mpd) 列表。",
    urlLabel: "媒体或流媒体地址",
    urlPlaceholder: "https://example.com/stream/master.m3u8",
    titleLabel: "显示名称（可选）",
    titlePlaceholder: "留空则自动从地址解析",
    invalidUrl: "请输入合法的 http:// 或 https:// 媒体地址。",
    playNow: "立即播放",
    enqueue: "加入队列",
  },
  shortcuts: {
    title: "键盘快捷键",
    subtitle: "播放控制与全局效率操作。",
    sections: {
      transport: "播放与音量",
      timeline: "进度与倍速",
      subtitlesAndModes: "工作台操作",
      appNavigation: "全局导航",
    },
    items: [
      { keys: "Space / K", description: "播放或暂停", section: "transport" },
      { keys: "M", description: "静音开关", section: "transport" },
      { keys: "W", description: "切换页面全屏", section: "transport" },
      { keys: "F", description: "切换系统全屏", section: "transport" },
      { keys: "ArrowUp / ArrowDown", description: "调节音量", section: "transport" },
      { keys: "ArrowLeft / ArrowRight", description: "快退或快进 5 秒", section: "timeline" },
      { keys: "P / N", description: "上一项或下一项", section: "transport" },
      { keys: "G / Ctrl + T", description: "跳转时间和书签", section: "timeline" },
      { keys: "J / L", description: "快退或快进 10 秒", section: "timeline" },
      { keys: ". / ,", description: "暂停状态下逐帧步进", section: "timeline" },
      { keys: "[ / ]", description: "减慢或加快播放倍速", section: "timeline" },
      { keys: "C", description: "显示或隐藏主字幕", section: "subtitlesAndModes" },
      { keys: "H", description: "隐藏或显示浮层工具栏", section: "subtitlesAndModes" },
      { keys: "+ / - / 0", description: "看图缩放与重置视图", section: "subtitlesAndModes" },
      { keys: "R", description: "旋转图片 90°", section: "subtitlesAndModes" },
      { keys: "S", description: "保存截图或图片为 PNG", section: "subtitlesAndModes" },
      { keys: "Ctrl + K / Cmd + K", description: "打开全局命令面板", section: "appNavigation" },
      { keys: "?", description: "打开快捷键说明", section: "appNavigation" },
    ],
  },
  commandPalette: {
    placeholder: "搜索命令、页面或操作...",
    empty: "未找到匹配的命令。",
    groupNavigation: "页面导航",
    groupLibrary: "媒体库",
    groupPlaylists: "播放列表",
    groupMedia: "媒体与文件",
    groupPlayback: "播放控制",
    groupAppearance: "外观与语言",
    togglePlay: "播放 / 暂停",
    nextTrack: "下一首",
    previousTrack: "上一首",
    toggleMute: "静音切换",
    togglePageFullscreen: "切换页面全屏",
    openSubtitles: "打开双语字幕工作台",
    openInspector: "打开媒体诊断",
    toggleAbRepeat: "切换 A-B 复读点",
    switchLanguage: "切换界面语言 (中文 / EN)",
    showShortcuts: "查看快捷键",
  },
  settings: {
    title: "设置与诊断",
    subtitle: "管理外观、媒体库和隐私，查看本机播放兼容性。",
    sectionAppearance: "外观与语言",
    sectionLibrary: "媒体库文件夹",
    sectionPlaybackPrivacy: "播放与隐私规则",
    sectionWindow: "桌面窗口",
    sectionDiagnostics: "播放兼容性",
    themeLabel: "界面主题",
    languageLabel: "界面语言",
    foldersLabel: "已监控文件夹",
    folderUnavailableWeb: "当前浏览器环境不支持本地文件夹扫描。",
    historyEnabledLabel: "记录播放历史",
    persistGrantsLabel: "跨重启记住已打开的文件夹和文件",
    persistGrantsDescription:
      "在本地安全保存桌面端文件与目录访问权限，重启后自动恢复媒体库与最近播放记录。关闭将立即删除磁盘上的权限记录。",
    folderReady: "正常",
    folderNeedsGrant: "需授权",
    folderMissing: "不可用",
    desktopEngineLabel: "桌面端播放引擎",
    desktopEngineDescription:
      "设置下次打开媒体时优先使用的引擎。原生视频渲染不可用时自动使用 WebView。",
    desktopEngineMpv: "原生 libmpv（推荐）",
    desktopEngineWebView: "系统 WebView",
    desktopEngineUnavailable: "原生播放不可用，已自动回退至系统 WebView。",
    hwdecLabel: "硬件加速解码",
    hwdecDescription: "在 libmpv 中开启 GPU 安全自动硬解（auto-safe）；如遇显卡驱动异常可关闭切回软解。",
    autoConvertLabel: "自动转换不兼容的本地视频",
    autoConvertDescription:
      "打开 WMV、HEVC 等引擎无法直播的本地视频时，自动调用 FFmpeg 转封装或转码。",
    historyRetentionLabel: "最大历史记录保留条数",
    completionThresholdLabel: "自动标为已看进度阈值 (%)",
    nearStartLabel: "忽略片头续播阈值（秒）",
    clearAllData: "清空全部媒体库数据",
    clearAllConfirm: "确认清空全部数据",
    clearAllDescription:
      "将清空所有已索引文件夹、播放列表、播放历史与续播进度。磁盘上的原始媒体文件不会被删除。",
    alwaysOnTopLabel: "保持窗口总在最前",
    capabilityColumn: "运行能力",
    statusColumn: "状态",
    supported: "支持",
    unavailable: "不可用",
    runtimeLabel: "平台与运行时",
    storageKindLabel: "存储后端",
    probeEngineLabel: "探测引擎",
    toolsLabel: "内置多媒体工具",
    repairWarning: (fields) => `已自动修复无效设置项：${fields}`,
  },
  contextMenu: {
    playFromHere: "从此项开始播放",
    viewMode: "视图模式",
    sortBy: "排序方式",
    filterBy: "筛选类型",
    playbackSpeed: "播放倍速",
    displayAndRotate: "画面与旋转",
    rotate90: "顺时针旋转 90°",
    seekBack10: "快退 10 秒",
    seekForward10: "快进 10 秒",
    toggleHud: "显示 / 隐藏工具栏",
    openFolder: "查看此文件夹",
    refresh: "刷新",
    toggleTheme: "界面主题",
  },
  mediaUi: {
    controls: {
      region: "播放控制栏",
      play: "播放",
      pause: "暂停",
      previous: "上一项",
      next: "下一项",
      stop: "停止",
      seekBack: "快退 5 秒",
      seekForward: "快进 5 秒",
      timeline: "播放进度",
      live: "直播",
      mute: "静音",
      unmute: "取消静音",
      volume: "音量",
      screenshot: "截图",
      screenshotFailed: "当前播放画面暂不支持截图",
      enterPip: "画中画",
      exitPip: "退出画中画",
      enterPageFullscreen: "页面全屏",
      exitPageFullscreen: "退出页面全屏",
      enterFullscreen: "系统全屏",
      exitFullscreen: "退出全屏",
    },
    viewport: {
      loading: "加载中",
      retry: "重试",
      replay: "重新播放",
    },
    subtitleLayer: {
      layerName: (side) => (side === "primary" ? "主字幕" : "副字幕"),
      showLayer: (name) => `显示${name}`,
      track: "字幕轨",
      trackAria: (name) => `${name}轨道`,
      off: "关闭",
      style: "样式预设",
      styleAria: (name) => `${name}样式预设`,
      fileDefault: "跟随文件默认",
      presetLabel: (id, fallbackName, fallbackDescription) =>
        ZH_PRESET_LABELS[id] ?? `${fallbackName} — ${fallbackDescription}`,
      size: "字号",
      sizeReadout: (pct) => `画面高度 ${pct.toFixed(1)}%`,
      background: "背景不透明度",
      colorLegend: "文字颜色",
      colorGroupAria: "字幕颜色",
      colors: {
        fileDefault: "文件默认",
        white: "白色",
        yellow: "黄色",
        green: "绿色",
        blue: "蓝色",
        pink: "粉色",
      },
      position: "对齐位置",
      positionAria: (name) => `${name}位置`,
      alignments: {
        "bottom-left": "左下",
        "bottom-center": "底部居中",
        "bottom-right": "右下",
        "middle-left": "左中",
        "middle-center": "画面居中",
        "middle-right": "右中",
        "top-left": "左上",
        "top-center": "顶部居中",
        "top-right": "右上",
      },
      nudge: "纵向微调",
      nudgeReadout: (pct, edge) =>
        `距${edge === "top" ? "顶部" : edge === "middle" ? "中部" : "底部"} ${pct}%`,
      sync: "时间同步",
      noDelay: "无偏移",
      earlierAria: (name) => `${name}提前显示`,
      laterAria: (name) => `${name}延迟显示`,
      reset: "重置此字幕层",
      resetAria: (name) => `将${name}恢复为文件默认样式`,
    },
    rateMenu: {
      heading: "播放倍速",
      triggerAria: (rate) => `播放倍速：${rate}`,
    },
    audioTrackMenu: {
      heading: "音轨",
      triggerFallback: "音轨",
      defaultOption: "默认 — 按文件指定音轨",
      defaultTag: "默认",
      triggerAria: (label) => `音轨：${label}`,
    },
    chapterMenu: {
      heading: "章节",
      emptyAria: "章节：当前媒体无章节",
      triggerAria: (label) => `章节：${label}`,
    },
    qualityMenu: {
      heading: "清晰度",
      auto: "自动",
      autoDescription: "根据当前带宽自动选择清晰度。",
      emptyAria: "清晰度：暂无可选清晰度",
      triggerAria: (label) => `清晰度：${label}`,
    },
  },
};

const DICTIONARIES: Record<Locale, Messages> = {
  en: EN_MESSAGES,
  "zh-CN": ZH_MESSAGES,
};

export function createTranslator(locale: Locale): Messages {
  return DICTIONARIES[locale];
}

export interface I18nContextValue {
  readonly locale: Locale;
  readonly setLocale: (locale: Locale) => void;
  readonly t: Messages;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  readonly initialLocale?: Locale;
  readonly children: ReactNode;
}

export function I18nProvider({ initialLocale, children }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? detectDefaultLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Storage disabled — runtime switch still applies in memory.
    }
  }, []);

  useEffect(() => {
    const doc = globalThis.document?.documentElement;
    if (doc) doc.lang = locale;
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: DICTIONARIES[locale],
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (ctx === null) {
    return {
      locale: "en",
      setLocale: () => {},
      t: EN_MESSAGES,
    };
  }
  return ctx;
}
