// U22: multi-author lines render with a visible separator between
// the author links — on tiles, in the drawer, and in the reader's
// ℹ sheet (which shares the drawer component).

import {
  expect,
  gridReady,
  multiAuthorBook,
  openThroughUi,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test.skip(!multiAuthorBook, "library has no multi-author book");

const expectedJoined = multiAuthorBook.authors.join(", ");

test("multi-author tiles and drawer join with a visible separator", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  await page.fill("input.search", multiAuthorBook.title);
  await expect(page.locator(".card")).toHaveCount(1);

  // The tile's author line reads "A, B" with each name a link.
  const tileAuthors = page.locator(".card .authors");
  await expect(tileAuthors).toHaveText(expectedJoined);
  await expect(tileAuthors.locator("a")).toHaveCount(
    multiAuthorBook.authors.length,
  );

  // The drawer's authors line: same text, same link count.
  await page.locator(".card").first().click();
  const drawerAuthors = page.locator(".drawer .authors");
  await expect(drawerAuthors).toHaveText(expectedJoined);
  await expect(drawerAuthors.locator("a")).toHaveCount(
    multiAuthorBook.authors.length,
  );
  // The languages line joins the same way when the book is
  // multi-language; the single-language case has nothing to join.
  const drawerMeta = await page.locator(".drawer .meta").innerText();
  if (multiAuthorBook.languages.length > 1) {
    const joinedLanguages = multiAuthorBook.languages
      .map((code) => {
        try {
          return (
            new Intl.DisplayNames(undefined, { type: "language" }).of(code) ??
            code
          );
        } catch {
          return code;
        }
      })
      .join(", ");
    expect(drawerMeta).toContain(joinedLanguages);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
});

test("the reader's ℹ sheet joins multi-authors identically", async ({
  page,
}) => {
  // The ℹ button is the mobile top-bar control; the sheet shows the
  // open book, so the multi-author book itself must be open in the
  // reader (it needs a renderable format).
  test.skip(
    !multiAuthorBook.formats.some((entry) => entry.renderable),
    "multi-author book has no renderable format",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, multiAuthorBook);
  await waitForReaderOpen(page);
  await page.locator("reader-dialog .info-btn").click();
  const sheetAuthors = page.locator("reader-dialog .drawer .authors");
  await expect(sheetAuthors).toHaveText(expectedJoined);
  await expect(sheetAuthors.locator("a")).toHaveCount(
    multiAuthorBook.authors.length,
  );
});
