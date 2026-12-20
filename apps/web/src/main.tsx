/**
 * The web entry point.
 *
 * Two decisions, both made here and nowhere else: which `PlatformAdapter` the
 * app runs on, and what a local file means. On the web the second one is
 * "nothing" — a browser will not open a path, and there is no shell to ask — so
 * no resolver is passed and the engine refuses a `file:` source with a message
 * that says why. That is the honest outcome, not a missing feature: the desktop
 * entry point is the same file with one extra line.
 *
 * Everything else is `mount`, which is shared with the desktop.
 */

import { createWebPlatformAdapter } from "@luma/platform/web";

import "./styles.css";

import { createSession } from "./lib/session";
import { mount } from "./mount";

mount(createSession({ platform: createWebPlatformAdapter() }));
