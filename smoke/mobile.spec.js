// Mobile-viewport smoke pass: tap zones, safe-area setup, the
// bottom-sheet drawer, and the ⋮ control sheet.

import {
  epubHost,
  expect,
  readerState,
  routeFixture,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("mobile viewport: tap zones, safe areas, and the collapsed chrome", async ({
  page,
}) => {
  await routeFixture(page, epubHost);
  await page.goto("/");
  await expect(page.locator(".card").first()).toBeVisible();

  // The viewport meta carries viewport-fit=cover, the safe-area
  // requirement (insets resolve to 0 without device emulation).
  const viewportMeta = await page.evaluate(
    () => document.querySelector('meta[name="viewport"]')?.content,
  );
  expect(viewportMeta).toContain("viewport-fit=cover");

  // The detail drawer is a full-width bottom sheet on this viewport.
  await page.fill("input.search", epubHost.record.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  const drawer = page.locator(".drawer");
  await expect(drawer).toBeVisible();
  expect((await drawer.boundingBox())?.width).toBe(390);

  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);

  // Tap zones exist; sides are active, center is inert while the
  // chrome is visible (book links stay tappable).
  expect((await readerState(page))?.coarse).toBe(true);
  await expect(page.locator('[data-tapzone="left"]')).toHaveAttribute(
    "data-active",
  );
  await expect(page.locator('[data-tapzone="right"]')).toHaveAttribute(
    "data-active",
  );
  await expect(page.locator('[data-tapzone="center"]')).not.toHaveAttribute(
    "data-active",
  );

  // After idle, the chrome auto-hides and the center zone arms.
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(false);
  await expect(page.locator('[data-tapzone="center"]')).toHaveAttribute(
    "data-active",
  );

  // A right-zone tap turns the page (the CFI moves).
  const cfiBefore = (await readerState(page))?.location?.cfi;
  await page.locator('[data-tapzone="right"]').tap();
  await expect
    .poll(async () => (await readerState(page))?.location?.cfi)
    .not.toBe(cfiBefore);

  // A center tap brings the chrome back.
  await page.locator('[data-tapzone="center"]').tap();
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(true);

  // The ⋮ sheet carries the collapsed controls (typography for
  // reflowable books, theme), and the desktop control strip is
  // display:none on this viewport.
  await page.locator("reader-dialog .more-toggle").click();
  await expect(
    page.locator("reader-dialog .sheet.open button", { hasText: "A+" }),
  ).toBeVisible();
  const desktopControls = page.locator("reader-dialog .desktop-controls");
  expect(
    await desktopControls.evaluate((el) => getComputedStyle(el).display),
  ).toBe("none");
});
