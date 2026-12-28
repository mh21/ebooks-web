// U33: the drawer's format rows pair each Read button with an
// icon-only download anchor (the aria-label carries format and
// size); download-only rows carry the icon alone. Identifier
// values are the alias links with a ↗ affordance; the types stay
// plain labels, and unmapped types render fully plain.

import {
  bookHref,
  epubHost,
  expect,
  gridReady,
  linkedIdentifierBook,
  mixedFormatsBook,
  openThroughUi,
  plainIdentifierBook,
  test,
  waitForReaderOpen,
} from "./helpers.js";

const openDrawer = async (page, book) => {
  await page.goto("/");
  await gridReady(page);
  await page.fill("input.search", book.title);
  // Let the search debounce settle the grid before clicking: a
  // click dispatched mid-re-render can land at coordinates the
  // reflowed grid no longer covers, and the drawer never opens
  // (the recurring drawer-formats flake — root-caused here).
  await page.waitForTimeout(400);
  await page.locator(".card", { hasText: book.title }).first().click();
  const drawer = page.locator(".drawer");
  await expect(drawer).toBeVisible();
  return drawer;
};

test("each format row pairs the primary control with an icon download", async ({
  page,
}) => {
  test.skip(!mixedFormatsBook, "library has no mixed-format book");
  const drawer = await openDrawer(page, mixedFormatsBook);
  for (const entry of mixedFormatsBook.formats) {
    const row = drawer.locator(".format-row").filter({
      has: page.locator(`a.download[aria-label^="Download ${entry.format}"]`),
    });
    await expect(row).toHaveCount(1);
    const download = row.locator("a.download");
    // The anchor carries the format href and the download hint.
    const href = await download.evaluate((a) => a.href);
    expect(href).toBe(bookHref({ record: mixedFormatsBook, entry }));
    await expect(download).toHaveAttribute("download", "");
    // Icon-only visually, never semantically: the label carries the
    // format and the size.
    await expect(download).toHaveAttribute(
      "aria-label",
      new RegExp(`^Download ${entry.format}( · [\\d.]+ [KMGT]?B)?$`),
    );
    if (entry.renderable) {
      await expect(row.locator("button.primary")).toHaveCount(1);
      await expect(row.locator("button.primary")).toContainText(entry.format);
    } else {
      await expect(row.locator("button")).toHaveCount(0);
    }
  }
});

test("identifier values are the alias links; types stay plain", async ({
  page,
}) => {
  test.skip(!linkedIdentifierBook, "library has no alias-mapped identifiers");
  const drawer = await openDrawer(page, linkedIdentifierBook);
  const templates = {
    isbn: (v) => `https://openlibrary.org/isbn/${encodeURIComponent(v)}`,
    "isbn-10": (v) => `https://openlibrary.org/isbn/${encodeURIComponent(v)}`,
    "isbn-13": (v) => `https://openlibrary.org/isbn/${encodeURIComponent(v)}`,
    google: (v) => `https://books.google.com/books?id=${encodeURIComponent(v)}`,
    amazon: (v) => `https://www.amazon.com/dp/${encodeURIComponent(v)}`,
    "mobi-asin": (v) => `https://www.amazon.com/dp/${encodeURIComponent(v)}`,
    asin: (v) => `https://www.amazon.com/dp/${encodeURIComponent(v)}`,
    amazon_uk: (v) => `https://www.amazon.co.uk/dp/${encodeURIComponent(v)}`,
    goodreads: (v) =>
      `https://www.goodreads.com/book/show/${encodeURIComponent(v)}`,
  };
  for (const [type, value] of Object.entries(
    linkedIdentifierBook.identifiers,
  )) {
    const row = drawer.locator(".identifier").filter({ hasText: value });
    await expect(row.locator("span.type")).toHaveText(type);
    const template = templates[type];
    if (template) {
      // The value carries the link and the external affordance; the
      // type is a plain label.
      await expect(row.locator("a.value")).toHaveCount(1);
      await expect(row.locator("a.value")).toHaveAttribute(
        "href",
        template(value),
      );
      await expect(row.locator("a.value")).toContainText(value);
      await expect(row.locator("a.value [aria-hidden='true']")).toContainText(
        "↗",
      );
    } else {
      await expect(row.locator("a")).toHaveCount(0);
      await expect(row.locator("span.value")).toHaveText(value);
    }
  }

  // U51: labels keep natural width and never wrap — the value
  // wraps (overflow-wrap: anywhere), never the label. At the
  // narrowest breakpoint every type still renders on one line.
  const types = drawer.locator(".identifier .type");
  const count = await types.count();
  expect(count).toBe(Object.keys(linkedIdentifierBook.identifiers).length);
  for (let i = 0; i < count; i++) {
    await expect(types.nth(i)).toHaveCSS("white-space", "nowrap");
    await expect(types.nth(i)).toHaveCSS("flex-grow", "0");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(drawer).toBeVisible();
  for (let i = 0; i < count; i++) {
    const box = await types.nth(i).boundingBox();
    const line = await types
      .nth(i)
      .evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 20);
    expect(box?.height ?? 0).toBeLessThanOrEqual(line + 1.5);
  }
});

test("unmapped identifier types render fully plain", async ({ page }) => {
  test.skip(!plainIdentifierBook, "library has no unmapped identifiers");
  const drawer = await openDrawer(page, plainIdentifierBook);
  for (const [type, value] of Object.entries(plainIdentifierBook.identifiers)) {
    const row = drawer.locator(".identifier").filter({ hasText: value });
    await expect(row.locator("span.type")).toHaveText(type);
    await expect(row.locator("a")).toHaveCount(0);
    await expect(row.locator("span.value")).toHaveText(value);
  }
});

test("the reader's ℹ sheet shares the drawer's format rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.locator("reader-dialog .info-btn").click();
  const sheet = page.locator("reader-dialog .drawer");
  await expect(sheet).toBeVisible();
  // The same component: one row per format, each with the download
  // anchor alongside the primary control.
  const rows = sheet.locator(".format-row");
  await expect(rows).toHaveCount(epubHost.record.formats.length);
  for (let i = 0; i < epubHost.record.formats.length; i++) {
    await expect(rows.nth(i).locator("a.download")).toHaveAttribute(
      "aria-label",
      new RegExp("^Download "),
    );
  }
});
