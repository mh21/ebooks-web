import { defineConfig } from "@playwright/test";

const LIBRARY = process.env.EBOOKS_LIBRARY ?? "/home/mh21/Documents/Ebooks";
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
});
