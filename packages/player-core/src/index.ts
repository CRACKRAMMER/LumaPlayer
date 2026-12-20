/**
 * `@luma/player-core` — headless playback.
 *
 * No React, no DOM UI, no platform SDK. Everything here runs in Node, in a
 * worker, and in a test, which is what lets the same player logic drive a
 * browser `<video>`, an HLS engine inside a Tauri WebView, and the fake in the
 * controller's test suite.
 *
 * ## The shape
 *
 *     UI  →  PlayerController  →  PlaybackEngine
 *
 * `PlayerController` is the single object a UI talks to. Below it,
 * `PlaybackEngine` is the seam to whatever actually decodes bytes; above it,
 * `PlayerEvents` is the only vocabulary the UI hears. Nothing above the
 * controller touches an engine, and nothing below it knows a queue exists.
 *
 * ## What is at the root, and what has its own subpath
 *
 * The root re-exports the modules a player is *made of*: the state machine, the
 * engine contract, the event vocabulary, the queue, the controller, and the
 * capability record.
 *
 * The three pure rule modules the controller is *built from* — `ab-repeat`,
 * `history`, `resume` — are exported as namespaces rather than flattened,
 * because their names are deliberately generic (`advance`, `clear`, `remove`,
 * `decideResume`) and flattening them would bury the root namespace in verbs
 * that mean nothing without the noun. `resume.decideResume` says what it is;
 * a bare `decideResume` next to a bare `advance` does not.
 *
 * `./engines/web` is re-exported for convenience — nothing in it touches the
 * DOM at module scope, so importing this barrel in Node is safe. `./engines/hls`
 * and `./engines/dash` are *not*: they exist as subpaths only, because a caller
 * that wants them is a caller that already imports a streaming library and has
 * an opinion about which.
 *
 * ## What is deliberately absent
 *
 * No `createPlayer()` facade. A facade would have to decide where the engine
 * comes from, and that decision is platform-specific — the web app builds a
 * `WebPlaybackEngine`, the desktop app builds one over a localhost stream, and
 * the showcase builds a fake. A facade in this package would either encode the
 * web platform into a headless package or need a factory parameter that makes
 * it not a facade. Constructing the engine is the app's job; the controller is
 * the only thing this package insists on owning.
 */

export * from "./state";
export * from "./engine";
export * from "./events";
export * from "./queue";
export * from "./capabilities";
export * from "./controller";
export * from "./engines/web";

export * as abRepeat from "./controller/ab-repeat";
export * as history from "./controller/history";
export * as resume from "./controller/resume";
export { mediaControls } from "./controller/media-controls";
