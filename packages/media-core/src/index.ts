/**
 * `@luma/media-core` — the headless media domain model.
 *
 * This package answers "what is this media, and can we play it?" and nothing
 * else. It has no React, no DOM assumptions beyond optional feature detection,
 * no filesystem, no database and no Tauri. Everything it exports is either a
 * value type, a pure function over one, or a small state machine that a platform
 * adapter drives.
 *
 * The layers above depend on it in one direction only:
 *
 *     media-core → player-core → platform adapters → apps
 *
 * so a change here is felt by every surface — web, desktop, showcase — which is
 * exactly why the domain types live here rather than in any one app.
 */

export * from "./errors";
export * from "./source";
export * from "./tracks";
export * from "./container";
export * from "./metadata";
export * from "./capabilities";
export * from "./playback-plan";
export * from "./chapters";
export * from "./playlist";
export * from "./time";
export * from "./probe";
