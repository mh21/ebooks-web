// The fixture-free reader floor on every engine: a real library
// EPUB opens, progress advances, and the reader closes. The
// epub-test fixture is Chromium-only (its inline-handler attributes
// wedge the pinned foliate's section round-trip in Firefox — see
// reader.spec.js), but real books open everywhere, so this is the
// reader coverage the Firefox project genuinely verifies.

import {
  epubHost,
  expect,
  gridReady,
  openThroughUi,
  readerState,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test("a real EPUB opens with progress on every engine", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction ?? -1)
    .toBeGreaterThanOrEqual(0);

  // Progress advances on a page turn.
  const before = (await readerState(page))?.location?.fraction ?? 0;
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction ?? 0)
    .toBeGreaterThan(before);

  // The paginator renders text (a book's opening section can be a
  // cover; page forward until text appears — the frame is re-found
  // per poll, since the paginator recreates iframes on turns).
  const hasText = async () => {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith("blob:")) continue;
      const shown = await frame
        .evaluate(() => (document.body?.innerText?.length ?? 0) > 0)
        .catch(() => false);
      if (shown) return true;
    }
    return false;
  };
  let textShown = await hasText();
  for (let attempt = 0; attempt < 6 && !textShown; attempt++) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(800);
    textShown = await hasText();
  }
  expect(textShown).toBe(true);

  // Escape closes it.
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
});
