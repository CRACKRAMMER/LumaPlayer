/**
 * The workbench's entry point.
 *
 * StrictMode is on and deliberately so: this page exists to be developed
 * against, and the double mount it performs is how a section that subscribes in
 * an effect — or a player built in one — announces itself here rather than in
 * production. `lib/demo-player.ts` is written around that constraint instead of
 * switching StrictMode off to hide it.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) throw new Error("index.html has no #root to mount into");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
