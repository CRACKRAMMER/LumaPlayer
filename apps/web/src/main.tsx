/**
 * The web entry point.
 */

import { createWebPlatformAdapter } from "@luma/platform/web";

import "./styles.css";

import { createSession } from "./lib/session";
import { createWebLocalSourceResolver } from "./lib/web-local-source";
import { mount } from "./mount";

const platform = createWebPlatformAdapter();
const session = createSession({
  platform,
  resolveLocalSource: createWebLocalSourceResolver(platform),
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    void session.player.controller.flushCurrentProgress();
  }
});

window.addEventListener("pagehide", (event) => {
  void session.player.controller.flushCurrentProgress();
  if (!event.persisted) {
    void session.dispose();
  }
});

mount(session);
