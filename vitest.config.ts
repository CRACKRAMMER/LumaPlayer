import { defineConfig } from "vitest/config";

/**
 * Vitest 5 root config.
 *
 * The work is split into explicit projects (rather than one globbed config) so
 * that React component tests opt into jsdom while the pure-logic core packages
 * keep the faster `node` environment. Adding a package means adding it to the
 * project it belongs to — the layout is intentional, not incidental.
 *
 * Run one project with:  vitest run --project ui
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "core",
          environment: "node",
          include: [
            "packages/shared/src/**/*.test.ts",
            "packages/tokens/src/**/*.test.ts",
            "packages/media-core/src/**/*.test.ts",
            "packages/player-core/src/**/*.test.ts",
            "packages/subtitles/src/**/*.test.ts",
            "packages/library-core/src/**/*.test.ts",
          ],
        },
      },
      {
        /**
         * The lint config is itself testable, and it needs testing: the
         * dependency-direction rules are the only automated defence against the
         * package layering rotting, and they have silently stopped applying
         * twice — once from a parser that could not read TypeScript, once from
         * a later config block replacing an earlier one. Neither failure
         * produced an error anywhere. `tests/architecture` asserts each
         * boundary actually fires, and that it does not fire on the imports the
         * package is supposed to be allowed.
         */
        test: {
          name: "architecture",
          environment: "node",
          include: ["tests/architecture/**/*.test.ts"],
        },
      },
      {
        /**
         * `@luma/platform` gets its own project rather than sitting in `core`,
         * because the package's whole job is the browser an adapter runs in.
         * jsdom, not node: the web adapter is the default one, and it is written
         * against IndexedDB, the File System Access API and `matchMedia`, none of
         * which exist in node. Its own setup file adds the one that jsdom lacks.
         */
        test: {
          name: "platform",
          environment: "jsdom",
          setupFiles: ["./scripts/test-setup.ts", "./scripts/platform-test-setup.ts"],
          include: ["packages/platform/src/**/*.test.{ts,tsx}"],
        },
      },
      {
        test: {
          name: "ui",
          environment: "jsdom",
          setupFiles: ["./scripts/test-setup.ts"],
          // `.ts` as well as `.tsx`: hooks, the class-name helper and the
          // stylesheet bridge are all tested without rendering anything, and
          // they belong to the same package and the same environment.
          include: [
            "packages/ui/src/**/*.test.{ts,tsx}",
            "packages/media-ui/src/**/*.test.{ts,tsx}",
          ],
        },
      },
      {
        /**
         * The applications.
         *
         * jsdom, because every file under an app's `src` above the entry point
         * is either a hook or a component. The entry points themselves are not
         * covered here — they need a real browser, and that is what
         * `pnpm test:e2e` is for.
         *
         * Tests live beside the code they cover rather than in `tests/`, which
         * is the opposite of the convention above and is deliberate: what is
         * tested here is one app's own wiring, and a test in a shared directory
         * invites the next person to import it from the other app.
         */
        test: {
          name: "apps",
          environment: "jsdom",
          setupFiles: ["./scripts/test-setup.ts"],
          include: ["apps/*/src/**/*.test.{ts,tsx}"],
        },
      },
      {
        test: {
          name: "integration",
          environment: "jsdom",
          setupFiles: ["./scripts/test-setup.ts"],
          include: ["tests/integration/**/*.test.{ts,tsx}"],
        },
      },
    ],
  },
});
