import { defineConfig } from "@playwright/test";

const ENV_HINT =
  "EBOOKS_LIBRARY is not set — copy .envrc.example to .envrc (direnv) or export it";
const LIBRARY = process.env.EBOOKS_LIBRARY;
if (!LIBRARY) throw new Error(ENV_HINT);
// Overridable so concurrent runs (review panels, CI) never share a
// server: EBOOKS_PORT picks the port for both the server and the
// suite, and a stale server on the port is an error, not a reuse.
const PORT = Number(process.env.EBOOKS_PORT ?? 8931);

export default defineConfig({
  testDir: "./smoke",
  timeout: 90_000,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}` },
  // The library is served read-only; the three app files come from
  // the working tree via route interception (see smoke/helpers.js).
  webServer: {
    command: `python3 -m http.server ${PORT} --directory "${LIBRARY}"`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "ignore",
  },
  // Three standing engines. The Firefox project exists for exactly the
  // class of bugs Chromium cannot show (the phantom scroll that
  // became the modal lock; the first-press long-press of U31).
  // WebKit exists as the closest CI approximation of Safari's
  // engine family (the user reads on iPad): desktop WebKit ≈
  // Safari's engine, not iOS Safari's device behaviors — the
  // human pass stays final. workers: 1 runs the projects
  // sequentially against one server. testIgnore scopes what each
  // engine cannot genuinely drive: the mobile suite (isMobile
  // emulation and touchscreen taps are Chromium-only; WebKit
  // supports hasTouch but not isMobile, so the mobile specs stay
  // Chromium's), the per-book example audit (the Chromium sweep),
  // and — for WebKit — the long-press suite (its gesture
  // synthesis is Chromium-CDP/Firefox-pointer specific; the
  // reader-cross-engine spec is the floor).
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    {
      name: "firefox",
      use: { browserName: "firefox" },
      testIgnore: ["**/mobile.spec.js", "**/example-audit.spec.js"],
    },
    {
      name: "webkit",
      use: { browserName: "webkit" },
      testIgnore: [
        "**/mobile.spec.js",
        "**/example-audit.spec.js",
        "**/longpress.spec.js",
      ],
    },
  ],
});
