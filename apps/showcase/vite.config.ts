import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The workbench's dev server, on its own port.
 *
 * It runs alongside `pnpm dev` rather than behind it, which is the point: the
 * showcase exists to render a component in isolation, and a workbench that could
 * only be opened by first navigating through the app it is meant to be
 * independent of would be measuring the app rather than the component.
 *
 * No node imports here on purpose, for the same reason as the web app's: this
 * file is checked with the app's `tsconfig.json`, which carries `vite/client`
 * types and not `@types/node`.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],

  build: {
    target: "es2022",
    sourcemap: true,
  },

  server: {
    port: 5175,
    strictPort: true,
  },
});
