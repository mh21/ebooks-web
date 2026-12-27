// Mobile-viewport smoke pass: tap zones, safe-area setup, the
// bottom-sheet drawer, and the ⋮ control sheet.

import {
  deepHit,
  epubHost,
  gridReady,
  expect,
  readerState,
  readerTextWidth,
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
  await gridReady(page);

  // The viewport meta carries viewport-fit=cover, the safe-area
  // requirement (insets resolve to 0 without device emulation).
  const viewportMeta = await page.evaluate(
    () => document.querySelector('meta[name="viewport"]')?.content,
  );
  expect(viewportMeta).toContain("viewport-fit=cover");

  // The detail drawer is a full-width bottom sheet on this viewport,
  // and it overlays the header — the shadow-pierced hit at the
  // search input's center is the scrim, not the header.
  const inputBox = await page.locator("input.search").boundingBox();
  await page.fill("input.search", epubHost.record.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  const drawer = page.locator(".drawer");
  await expect(drawer).toBeVisible();
  expect((await drawer.boundingBox())?.width).toBe(390);
  const drawerHit = await deepHit(
    page,
    inputBox.x + inputBox.width / 2,
    inputBox.y + inputBox.height / 2,
  );
  expect(drawerHit.cls).toContain("scrim");
  expect(drawerHit.inHeader).toBe(false);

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

  // All top-bar controls share a vertical center: the text-range
  // centers of ✕, the title, and ⋮ sit within 4 px of each other.
  const centers = await page.evaluate(() => {
    const dialog = document
      .querySelector("catalog-app")
      ?.shadowRoot?.querySelector("reader-dialog");
    const root = dialog.shadowRoot;
    const center = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rect = range.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    return {
      close: center(root.querySelector('[aria-label="Close reader"]')),
      title: center(root.querySelector(".toolbar.top .title")),
      more: center(root.querySelector(".more-toggle")),
    };
  });
  expect(Math.abs(centers.close - centers.more)).toBeLessThanOrEqual(4);
  expect(Math.abs(centers.title - centers.more)).toBeLessThanOrEqual(4);
  expect(Math.abs(centers.close - centers.title)).toBeLessThanOrEqual(4);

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

  // Both flows fill the narrow viewport: the measure (34 rem, px)
  // is clamped by the viewport, never parsed as a bare 34 px.
  const paginatedWidth = await readerTextWidth(page);
  expect(paginatedWidth ?? 0).toBeGreaterThanOrEqual(390 * 0.6);
  await page
    .locator("reader-dialog .sheet.open .control")
    .filter({ hasText: "Flow" })
    .click();
  await page.waitForTimeout(1200);
  const scrolledWidth = await readerTextWidth(page);
  expect(scrolledWidth ?? 0).toBeGreaterThanOrEqual(390 * 0.6);
});
