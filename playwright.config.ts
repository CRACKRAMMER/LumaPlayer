import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end configuration.
 *
 * ## What is here and what is not
 *
 * One browser, one viewport, two servers. The suite exists to answer questions
 * the other three layers cannot: does the real application boot in a real
 * browser, does a real file actually play, and does layout happen at all. It is
 * not a second copy of the unit tests — there is no assertion here that a jsdom
 * test could have made, because those run in a quarter of a second and this
 * suite takes a minute.
 *
 * Chromium only, on purpose. § 81 is explicit that a platform the machine cannot
 * exercise is recorded as NOT VERIFIED rather than approximated, and Firefox and
 * WebKit are not installed here. Adding them to this file would produce a suite
 * that fails on the first run for a reason that has nothing to do with Luma.
 * `MEDIA_PIPELINE.md` and `PROJECT_STATUS.md` carry the same statement.
 *
 * ## Why the servers are built, not dev
 *
 * `vite dev` serves unbundled modules with the React refresh runtime attached
 * and a websocket that reconnects — two things that show up as console noise the
 * app did not produce. The suite asserts "no console errors", which is only a
 * meaningful assertion against the artifact users actually get. So the servers
 * are the production build, previewed.
 *
 * `reuseExistingServer` is off for the same reason: a preview server left over
 * from a previous run would be serving a previous build.
 */

const WEB_PORT = 4173;
const SHOWCASE_PORT = 4174;

export default defineConfig({
  testDir: "./e2e",

  // One worker. The specs share two servers and the playback spec drives a real
  // media element; running them in parallel makes a timing failure look like a
  // concurrency failure and vice versa.
  workers: 1,
  fullyParallel: false,

  // A test that has to be retried to pass is a test that is going to fail in CI
  // at the worst moment. Retries are off so that a flake is a failure here.
  retries: 0,

  forbidOnly: true,
  reporter: [["list"]],

  use: {
    ...devices["Desktop Chrome"],
    // Playwright's default viewport is 1280x720, which is what the layout
    // assertions below are written against. Named rather than left implicit.
    viewport: { width: 1280, height: 720 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            /*
             * The one flag the suite needs, and it is a fact about the harness
             * rather than about Luma.
             *
             * Chromium will not start an unmuted `play()` without user
             * activation. A real drop *is* activation — the user's gesture is
             * still inside its window when the drop handler reaches `play()`,
             * even though the call happens after an await. A `dispatchEvent`
             * from `page.evaluate` grants none, so without this every playback
             * test would fail at the first frame for a reason no user would ever
             * hit. Faking the gesture instead is not possible from the driver,
             * which is why the policy is relaxed rather than the gesture
             * synthesised.
             */
            "--autoplay-policy=no-user-gesture-required",
          ],
        },
      },
    },
  ],

  webServer: [
    {
      cwd: "./apps/web",
      command: `./node_modules/.bin/vite build && ./node_modules/.bin/vite preview --port ${String(WEB_PORT)} --strictPort`,
      url: `http://localhost:${String(WEB_PORT)}/`,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
      timeout: 120_000,
    },
    {
      cwd: "./apps/showcase",
      command: `./node_modules/.bin/vite build && ./node_modules/.bin/vite preview --port ${String(SHOWCASE_PORT)} --strictPort`,
      url: `http://localhost:${String(SHOWCASE_PORT)}/`,
      reuseExistingServer: false,
      stdout: "ignore",
      stderr: "pipe",
      timeout: 120_000,
    },
  ],
});

export { WEB_PORT, SHOWCASE_PORT };
