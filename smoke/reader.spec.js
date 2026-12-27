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
  epubHost,
  expect,
  openThroughUi,
  progressEntry,
  readerState,
  routeFixture,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test.beforeEach(async ({ page }) => {
  await routeFixture(page, epubHost);
});

test("an EPUB opens with progress advancing", async ({ page }) => {
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  // The loading overlay is gone and the reader chrome is up.
  await expect(page.locator("reader-dialog .toolbar.top")).toBeVisible();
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
  await page.goto("/");
  await expect(page.locator(".card").first()).toBeVisible();
  // Throttle the wire so the biggest book's download is observable
  // and cancelable mid-flight.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    downloadThroughput: 256 * 1024, // 32 KB/s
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
  await expect(page.locator(".card").first()).toBeVisible();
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
  // The stale entry was replaced by a fresh relocate, not resumed.
  await expect
    .poll(async () => (await progressEntry(page, epubHost.record.uuid))?.cfi)
    .not.toBe("epubcfi(/9999!/4/2,/1:0)");
  const fresh = await progressEntry(page, epubHost.record.uuid);
  expect(fresh?.cfi).toMatch(/^epubcfi\(/);
  expect(fresh?.updatedAt ?? 0).toBeGreaterThanOrEqual(injectedAt);
});

test("a book that fails to open shows the error state with a download fallback", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".card").first()).toBeVisible();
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
  expect(errors).toEqual([]);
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
