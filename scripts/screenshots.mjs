// Capture the README screenshot gallery against the locally built
// example library (make example first; make screenshots runs both).
// The committed PNGs are generated UI artifacts of this app; this
// script is the recipe — regenerate on UI change.
//
// Patterns mirror the smoke suite: the example library is served
// read-only by python3 -m http.server, the three app files come
// from the working tree via pathname route interception, and every
// wait is generous. Fixed viewports at device scale 2.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";
import { chromium } from "@playwright/test";
import { buildRecords } from "../query.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const example = join(root, "example");
const outDir = join(root, "docs", "screenshots");
const PORT = 8940;
const BASE = `http://localhost:${PORT}`;

mkdirSync(outDir, { recursive: true });

const SQL = await initSqlJs();
const records = buildRecords(
  new SQL.Database(readFileSync(join(example, "metadata.db"))),
);
const byTitle = (needle) =>
  records.find((record) => record.title.includes(needle));

// Serve the example library read-only; the app files are routed
// from the working tree below.
const server = spawn(
  "python3",
  ["-m", "http.server", String(PORT), "--directory", example],
  {
    stdio: "ignore",
  },
);
const browser = await chromium.launch();
let failed = false;

try {
  await waitForServer();
  const shots = [
    desktopBrowsing,
    desktopReading,
    mobileBrowsing,
    mobileReading,
  ];
  for (const shot of shots) await shot();
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await browser.close().catch(() => {});
  server.kill();
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(`${BASE}/metadata.db`, { method: "HEAD" });
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`example-library server did not come up on ${PORT}`);
}

/**
 * Keep the committed PNGs small: 256-color quantization for the
 * UI chrome, plus a downscale to logical resolution when the
 * photo-heavy content (the cover grid) still exceeds the budget.
 * ImageMagick is a local regeneration dependency — the committed
 * PNGs are the artifact, so CI never runs this script.
 * @param {string} file
 * @param {{width?: number}} [options]
 */
function compress(file, options = {}) {
  const args = ["-strip"];
  if (options.width) args.push("-resize", `${options.width}x`);
  args.push("-colors", "256");
  const result = spawnSync("magick", [file, ...args, file]);
  if (result.status !== 0) {
    console.warn(
      `magick unavailable or failed for ${file} (${result.status}); raw capture kept`,
    );
  }
}

async function newPage({
  viewport,
  isMobile = false,
  theme = "light",
  seeds = [],
}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile,
    hasTouch: isMobile,
  });
  const page = await context.newPage();
  const serve = (file, contentType) => (route) =>
    route.fulfill({
      contentType,
      body: readFileSync(join(root, file)),
    });
  for (const [file, contentType, pathname] of [
    ["index.html", "text/html", "/"],
    ["app.js", "text/javascript", "/app.js"],
    ["query.js", "text/javascript", "/query.js"],
  ]) {
    await context.route(
      (url) => url.origin === BASE && url.pathname === pathname,
      serve(file, contentType),
    );
  }
  await page.addInitScript(
    ({ theme, seeds }) => {
      localStorage.setItem("ebooks-web:theme", theme);
      for (const seed of seeds) {
        localStorage.setItem(
          `ebooks-web:progress:${seed.uuid}`,
          JSON.stringify({
            cfi: seed.cfi,
            fraction: seed.fraction,
            updatedAt: Date.now() - seed.ageHours * 3600_000,
          }),
        );
      }
    },
    { theme, seeds },
  );
  await page.goto(`${BASE}/`);
  return { context, page };
}

async function gridReady(page) {
  for (let i = 0; i < 100; i++) {
    if ((await page.locator(".card").count()) > 0) return;
    await page.waitForTimeout(200);
  }
  throw new Error("grid never rendered");
}

async function openBook(page, needle) {
  const record = byTitle(needle);
  await page.fill("input.search", record.title);
  for (let i = 0; i < 50; i++) {
    if ((await page.locator(".card").count()) === 1) break;
    await page.waitForTimeout(200);
  }
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  for (let i = 0; i < 150; i++) {
    const state = await page.evaluate(() => {
      const dialog = document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelector("reader-dialog");
      return dialog?.state;
    });
    if (state === "open") return record;
    await page.waitForTimeout(200);
  }
  throw new Error(`reader never opened for ${needle}`);
}

/** Navigate until a real illustration is visible in the book frame. */
async function navigateToArtwork(page, maxTurns = 15) {
  const frameOf = () => page.frames().find((f) => f.url().startsWith("blob:"));
  for (let turn = 0; turn < maxTurns; turn++) {
    const frame = frameOf();
    if (frame) {
      const visible = await frame.evaluate(() => {
        for (const img of document.querySelectorAll("img")) {
          const rect = img.getBoundingClientRect();
          if (
            rect.width > 100 &&
            rect.height > 100 &&
            img.naturalWidth > 40 &&
            rect.bottom > 0 &&
            rect.top < innerHeight
          )
            return true;
        }
        return false;
      });
      if (visible) return;
    }
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(700);
  }
  throw new Error("no artwork came into view");
}

async function desktopBrowsing() {
  const candide = byTitle("Candide");
  const earnest = byTitle("Earnest");
  const { context, page } = await newPage({
    viewport: { width: 1280, height: 800 },
    seeds: [
      {
        uuid: candide.uuid,
        cfi: "epubcfi(/6/4!/4,/2)",
        fraction: 0.42,
        ageHours: 3,
      },
      {
        uuid: earnest.uuid,
        cfi: "epubcfi(/6/4!/4,/2)",
        fraction: 0.71,
        ageHours: 26,
      },
    ],
  });
  await gridReady(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(outDir, "desktop-browsing.png") });
  compress(join(outDir, "desktop-browsing.png"), { width: 1280 });
  console.log(
    "desktop-browsing.png: shelf with two progress bars over the date-sorted grid",
  );
  await context.close();
}

async function desktopReading() {
  const { context, page } = await newPage({
    viewport: { width: 1280, height: 800 },
  });
  await gridReady(page);
  await openBook(page, "Three Men in a Boat");
  await page.locator("reader-dialog .search-btn").click();
  await page.locator("reader-dialog .search-panel input").fill("boat");
  for (let i = 0; i < 60; i++) {
    const hits = await page.evaluate(() => {
      const dialog = document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelector("reader-dialog");
      return dialog?.shadowRoot?.querySelectorAll(".search-panel .hit").length;
    });
    if ((hits ?? 0) >= 3) break;
    await page.waitForTimeout(300);
  }
  await page.mouse.move(640, 20);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(outDir, "desktop-reading.png") });
  compress(join(outDir, "desktop-reading.png"), { width: 1280 });
  console.log(
    "desktop-reading.png: Three Men in a Boat, toolbar + search drawer with boat hits",
  );
  await context.close();
}

async function mobileBrowsing() {
  const alice = byTitle("Alice");
  const { context, page } = await newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  await gridReady(page);
  await page.fill("input.search", alice.title);
  for (let i = 0; i < 50; i++) {
    if ((await page.locator(".card").count()) === 1) break;
    await page.waitForTimeout(200);
  }
  await page.locator(".card").first().click();
  await page.locator(".drawer").waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(outDir, "mobile-browsing.png") });
  compress(join(outDir, "mobile-browsing.png"), { width: 780 });
  console.log(
    "mobile-browsing.png: Alice detail sheet with blurb, tags, and Read button",
  );
  await context.close();
}

async function mobileReading() {
  const { context, page } = await newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    theme: "dark",
  });
  await gridReady(page);
  await openBook(page, "Alice");
  await navigateToArtwork(page);
  // Bring the chrome back for the shot; the artwork stays true-color.
  await page.locator("reader-dialog [data-tapzone='center']").tap();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, "mobile-reading.png") });
  compress(join(outDir, "mobile-reading.png"), { width: 780 });
  console.log("mobile-reading.png: Alice artwork true-color inside dark mode");
  await context.close();
}

process.exit(failed ? 1 : 0);
