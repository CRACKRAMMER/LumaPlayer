import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * No node imports here on purpose: this file is type-checked with the app's own
 * `tsconfig.json`, which carries `vite/client` types and not `@types/node`, so a
 * path built with `fileURLToPath` would not compile. Everything Vite needs is
 * resolvable without one.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],

  build: {
    // The desktop shell is a WebView the app ships with, and the web target is
    // an evergreen browser: both handle ES2022 and neither needs the downlevelling.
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
    port: 5173,
  },
});
