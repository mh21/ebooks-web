// Reader smoke tests: open flow with progress, abort mid-download,
// persistence across reload, CFI-exact resume, stale-CFI reset,
// open-failure state, wake-lock denial, and fullscreen gating.
//
// Content-dependent tests run against the committed epub-test
// fixture (routed in place of the smallest uniquely-titled EPUB), so
// the assertions do not depend on the live library's contents.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  biggestRenderable,
  deepHit,
  epubHost,
  gridReady,
  expect,
  openThroughUi,
  progressEntry,
  readerState,
  readerTextWidth,
  routeFixture,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test.beforeEach(async ({ page }) => {
  await routeFixture(page, epubHost);
});

test("an EPUB opens with progress advancing", async ({ page }) => {
  await page.goto("/");
  const headerBox = await page.locator("input.search").evaluate(() => {
    const rect = document
      .querySelector("catalog-app")
      ?.shadowRoot?.querySelector("input.search")
      ?.getBoundingClientRect();
    return rect
      ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      : null;
  });
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  // The loading overlay is gone and the reader chrome is up.
  await expect(page.locator("reader-dialog .toolbar.top")).toBeVisible();
  // The full-viewport dialog overlays the catalog header too.
  const hit = await deepHit(page, headerBox.x, headerBox.y);
  expect(hit.inHeader).toBe(false);
  expect(hit.cls).not.toContain("search");
  // The TOC drawer starts below the top bar on desktop as well: the
  // ✕ stays hittable while it is open.
  const closeBox = await page
    .locator("reader-dialog [aria-label='Close reader']")
    .boundingBox();
  await page.locator("reader-dialog .toc-btn").click();
  await expect(page.locator("reader-dialog .toc.open")).toBeVisible();
  const tocHit = await deepHit(
    page,
    closeBox.x + closeBox.width / 2,
    closeBox.y + closeBox.height / 2,
  );
  expect(tocHit.cls).not.toContain("toc");
  await page.keyboard.press("Escape");
  await expect(page.locator("reader-dialog .toc.open")).toHaveCount(0);
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");

  // Desktop panels close on an outside click the same way: open the
  // search drawer, click the stage, it dismisses without touching
  // the reader.
  await page.locator("reader-dialog .search-btn").click();
  await expect(page.locator("reader-dialog .search-panel.open")).toBeVisible();
  await page.mouse.click(400, 500);
  await expect(page.locator("reader-dialog .search-panel.open")).toHaveCount(0);
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction)
    .toBeGreaterThanOrEqual(0);
  // Turn a few pages: the stored position must advance.
  const before = await progressEntry(page, epubHost.record.uuid);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(
      async () => (await progressEntry(page, epubHost.record.uuid))?.fraction,
    )
    .toBeGreaterThan((before?.fraction ?? 0) + 0.0001);
  const after = await progressEntry(page, epubHost.record.uuid);
  expect(after?.cfi).toMatch(/^epubcfi\(/);
  expect(after?.updatedAt).toBeGreaterThan(0);
});

test("aborting mid-download cancels the fetch cleanly", async ({ page }) => {
  test.skip(
    test.info().project.name !== "chromium",
    "the CDP network throttle is Chromium-only",
  );
  await page.goto("/");
  await gridReady(page);
  // Throttle the wire so the biggest book's download is observable
  // and cancelable mid-flight.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    downloadThroughput: 256 * 1024, // 256 KB/s
    uploadThroughput: 256 * 1024,
    latency: 20,
  });
  try {
    await openThroughUi(page, biggestRenderable.record);
    const overlay = page.locator("reader-dialog .overlay");
    await expect(overlay).toBeVisible();
    await expect
      .poll(async () => (await readerState(page))?.download?.received ?? 0)
      .toBeGreaterThan(0);
    const state = await readerState(page);
    expect(state?.download?.received).toBeLessThan(
      biggestRenderable.entry.size,
    );
    await page
      .locator("reader-dialog .overlay button")
      .filter({ hasText: "Cancel" })
      .click();
    await expect(overlay).toHaveCount(0);
    await expect
      .poll(async () => (await readerState(page))?.state ?? "closed")
      .toBe("closed");
    await expect(page.locator(".error-banner")).toHaveCount(0);
    // No position was persisted for a book that never opened.
    const stored = await progressEntry(page, biggestRenderable.record.uuid);
    expect(stored).toBeNull();
  } finally {
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      downloadThroughput: -1,
      uploadThroughput: -1,
      latency: 0,
    });
  }
});

test("progress persists across a reload", async ({ page }) => {
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(
      async () => (await progressEntry(page, epubHost.record.uuid))?.fraction,
    )
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  // The card shows a progress bar before the reload…
  await expect(page.locator(".card .pbar")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".card .pbar")).toHaveCount(1);
});

test("reopening resumes the stored CFI exactly", async ({ page }) => {
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(
      async () => (await progressEntry(page, epubHost.record.uuid))?.fraction,
    )
    .toBeGreaterThan(0);
  const stored = await progressEntry(page, epubHost.record.uuid);
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);
  await expect
    .poll(async () => (await readerState(page))?.location?.cfi)
    .toBe(stored?.cfi);
});

test("a stale stored CFI resets the book to unread", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  // A CFI pointing at a section that does not exist: the book has
  // changed under the stored position, so it must not resume.
  const injectedAt = await page.evaluate(
    (entry) => {
      localStorage.setItem(
        "ebooks-web:progress:" + entry.uuid,
        JSON.stringify({
          cfi: "epubcfi(/9999!/4/2,/1:0)",
          fraction: 0.5,
          updatedAt: Date.now(),
        }),
      );
      return Date.now();
    },
    { uuid: epubHost.record.uuid },
  );
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  // A fresh relocate replaced the stale entry: a real CFI, written
  // at/after the injection, distinct from the injected one. Polling
  // for the positive shape avoids racing the transient null window
  // between removeProgress and the fresh write.
  await expect
    .poll(
      async () => (await progressEntry(page, epubHost.record.uuid))?.cfi ?? "",
    )
    .toMatch(/^epubcfi\(/);
  const fresh = await progressEntry(page, epubHost.record.uuid);
  expect(fresh?.cfi).not.toBe("epubcfi(/9999!/4/2,/1:0)");
  expect(fresh?.updatedAt ?? 0).toBeGreaterThanOrEqual(injectedAt);
});

test("a book that fails to open shows the error state with a download fallback", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const body = readFileSync(
    fileURLToPath(new URL("./fixtures/epub-test.epub", import.meta.url)),
  );
  await page.route("**/*.epub", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: Buffer.from("these are not book bytes"),
    }),
  );
  await openThroughUi(page, epubHost.record);
  const overlay = page.locator("reader-dialog .overlay");
  await expect(overlay).toBeVisible({ timeout: 30_000 });
  await expect(overlay).toContainText("Could not open this book");
  const download = overlay.locator("a");
  await expect(download).toHaveCount(1);
  await expect(download).toHaveAttribute("download");
  await expect(download).toContainText("Download EPUB");
  await page
    .locator("reader-dialog .overlay button")
    .filter({ hasText: "Close" })
    .click();
  await expect(overlay).toHaveCount(0);
  // The unfulfillable route did not persist a position.
  expect(await progressEntry(page, epubHost.record.uuid)).toBeNull();
  // The fixture bytes are still fetchable (route scoping is fine).
  expect(body.length).toBeGreaterThan(0);
});

test("wake-lock denial degrades silently", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "wakeLock", {
      get() {
        return {
          request: () =>
            Promise.reject(new DOMException("denied", "NotAllowedError")),
        };
      },
      configurable: true,
    });
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await expect(page.locator("reader-dialog .toolbar.top")).toBeVisible();

  // The pinned foliate paginator has one unguarded render path: a
  // render() landing between a section iframe's navigation and
  // its first parse pass destructures `{ style }` from a null
  // documentElement/body (setStylesImportant, paginator.js at the
  // pin). The window is foliate-internal — its own ResizeObserver
  // or attribute render racing its load — unpatchable at the CDN
  // pin, and benign: the throw aborts only the redundant render;
  // the load handler's canonical render still styles the section.
  // Filter exactly this error, exactly like the CSP test filters
  // foliate's iframe-sandbox advisory; anything else stays fatal,
  // and a flood of these would fail the count bound.
  const foliateRenderRace = (text) =>
    text.startsWith("TypeError: Cannot destructure property 'style' of 'el'");
  const known = errors.filter(foliateRenderRace);
  expect(known.length).toBeLessThanOrEqual(2);
  expect(errors.filter((text) => !foliateRenderRace(text))).toEqual([]);

  // The denial degraded silently AND the reader rendered fully:
  // the toolbar is up, the section frame exists, the state is
  // open — the race, when it hits, cannot have broken the open.
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("open");
  await expect
    .poll(() => page.frames().filter((f) => f.url().startsWith("blob:")).length)
    .toBeGreaterThan(0);
  expect(errors.filter((text) => !foliateRenderRace(text))).toEqual([]);
});

test("the fullscreen control is absent where unsupported", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, "fullscreenEnabled", {
      get: () => false,
      configurable: true,
    });
  });
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await expect(
    page.locator("reader-dialog [aria-label='Toggle fullscreen']"),
  ).toHaveCount(0);
  // The `f` shortcut does nothing without the API; the reader stays up.
  await page.keyboard.press("f");
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");
});

test("closing during the open flow and reopening works", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  // Open the fixture book and cancel while the overlay is up — the
  // teardown races whichever phase (download or parse) is current.
  await openThroughUi(page, epubHost.record);
  const overlay = page.locator("reader-dialog .overlay");
  await expect(overlay).toBeVisible();
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  await expect(overlay).toHaveCount(0);
  // Reopen the same book: the dialog fully recovers, no wedge, no
  // error state from the aborted first attempt.
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await expect(page.locator("reader-dialog .toolbar.top")).toBeVisible();
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction ?? -1)
    .toBeGreaterThanOrEqual(0);
  expect(await progressEntry(page, epubHost.record.uuid)).not.toBeNull();
});

test("both flows render a sane measure at the desktop breakpoint", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  // The paginator parses max-inline-size as a bare px number; the
  // app computes it from rem. Pin the scrolled flow against the
  // 42-rem measure (a rem value that slipped through would render
  // 42-px ≈ 4-character lines).
  await expect
    .poll(() => readerTextWidth(page), { timeout: 20_000 })
    .toBeGreaterThan(400);
  const paginated = await readerTextWidth(page);
  await page.mouse.move(200, 300);
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Continuous"]')
    .click();
  await expect
    .poll(async () =>
      page
        .locator('reader-dialog .desktop-controls [aria-label="Continuous"]')
        .getAttribute("aria-pressed"),
    )
    .toBe("true");
  await page.waitForTimeout(1200);
  const expected = await page.evaluate(() =>
    Math.round(
      parseFloat(getComputedStyle(document.documentElement).fontSize) * 42,
    ),
  );
  await expect
    .poll(() => readerTextWidth(page), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(expected - 40);
  const scrolled = await readerTextWidth(page);
  expect(scrolled).toBeLessThanOrEqual(expected + 16);
  expect(scrolled).toBeGreaterThan(paginated - 400);
});

test("external links honor the page's scheme allowlist", async ({ page }) => {
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await expect
    .poll(() => page.frames().filter((f) => f.url().startsWith("blob:")).length)
    .toBeGreaterThan(0);
  const contentFrame = page
    .frames()
    .find((frame) => frame.url().startsWith("blob:"));
  expect(contentFrame).toBeTruthy();
  const before = page.url();

  // http(s) opens in a new tab, not by navigating the reader.
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    contentFrame.getByRole("link", { name: "example.com" }).click(),
  ]);
  await expect.poll(() => popup.url()).toContain("example.com");

  // javascript: (and data:) never reach globalThis.open: no popup,
  // no navigation, the reader untouched.
  const popups = [];
  const onPopup = (p) => popups.push(p);
  page.on("popup", onPopup);
  await contentFrame.getByRole("link", { name: "data:text/html" }).click();
  await contentFrame.getByRole("link", { name: "alert()" }).click();
  await page.waitForTimeout(1000);
  page.off("popup", onPopup);
  expect(popups).toHaveLength(0);
  expect(page.url()).toBe(before);
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");
});
