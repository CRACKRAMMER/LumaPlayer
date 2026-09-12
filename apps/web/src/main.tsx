import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./styles.css";

import { App } from "./app";

/**
 * The app's entry, and nothing else.
 *
 * There is deliberately no theme boot here: `index.html` has already written the
 * attribute by the time this module runs, and writing it again would only risk
 * disagreeing with it. `useTheme` takes over from there.
 */
const container = document.getElementById("root");

if (container === null) {
  // A missing mount point is a broken build, not a runtime condition to recover
  // from: rendering an error into nothing is not a fallback.
  throw new Error("index.html has no #root element for the app to mount into.");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
