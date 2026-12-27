import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The desktop app's bundler config, and the three ways it differs from web's.
 *
 * `apps/web/vite.config.ts` sets a target and a port. This one adds
 * `clearScreen` and the watch ignore, which exist for reasons that only apply
 * inside `tauri dev`, and `strictPort`, which exists because of
 * `src-tauri/tauri.conf.json`.
 *
 * ## Why the port is pinned and `strictPort` is on
 *
 * The shell loads `http://localhost:5174` — a URL written in `tauri.conf.json`,
 * which the frontend cannot adapt at runtime. Vite's default behaviour when its
 * port is taken is to take the next one, so with `strictPort` off a second
 * `pnpm dev` would serve the app on 5175 while the Tauri window pointed at 5174
 * and showed whatever was there. Pinning means the second run fails loudly with
 * "Port 5174 is already in use", which is a sentence that names the problem.
 *
 * ## Why `clearScreen` is off and `src-tauri` is not watched
 *
 * `tauri dev` owns the terminal: it prints the Rust compiler's output, and Vite
 * clearing the screen would erase it on every frontend rebuild. And Vite watches
 * the project root, which includes `src-tauri/` — so `cargo build` writing
 * `target/` would trigger a frontend HMR cycle for a change the frontend cannot
 * see, in a loop, on every Rust rebuild.
 *
 * No node imports here, for the same reason as `apps/web/vite.config.ts`: this
 * file is type-checked with the app's own config, which carries `vite/client`
 * types and not `@types/node`.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],

  // The Rust side's output is the interesting half of `tauri dev`; see above.
  clearScreen: false,

  build: {
    // A WebView the app ships with, not a browser: WebKitGTK on Linux, WKWebView
    // on macOS, WebView2 on Windows. ES2022 is the floor all three clear on the
    // versions Tauri 2 supports, and the same target the web build uses, so a
    // module that compiles for one compiles for the other.
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom") || id.includes("node_modules/scheduler")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/@radix-ui")) {
            return "vendor-radix";
          }
          if (id.includes("node_modules/lucide-react")) {
            return "vendor-icons";
          }
          if (
            id.includes("/packages/media-core/") ||
            id.includes("/packages/player-core/") ||
            id.includes("/packages/library-core/")
          ) {
            return "luma-core";
          }
          return undefined;
        },
      },
    },
  },

  server: {
    // Must match `devUrl` in `src-tauri/tauri.conf.json`. Nothing derives one
    // from the other, so `tests/architecture/tauri-config.test.ts` asserts they
    // agree — the failure it prevents is a Tauri window showing a blank page
    // while the frontend is perfectly healthy on another port.
    port: 5174,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
