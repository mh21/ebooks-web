import { defineConfig } from "@playwright/test";

const LIBRARY = process.env.EBOOKS_LIBRARY ?? "/home/mh21/Documents/Ebooks";
const PORT = 8931;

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
    reuseExistingServer: true,
    stdout: "ignore",
    stderr: "ignore",
  },
});
