// Catalog smoke tests: the page boots under the CSP, the db loads,
// the grid count matches, search filters, and the db-error banner
// appears with a working retry.

import {
  conjunctiveAuthor,
  deepHit,
  epubHost,
  expect,
  gridReady,
  newestFirst,
  openThroughUi,
  progressEntry,
  readerState,
  records,
  searchCount,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test("boots under the CSP with no violations", async ({ page }) => {
  const problems = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(String(error)));
  await page.goto("/");
  await gridReady(page);
  // Filter exactly foliate's known iframe-sandbox advisory (it
  // always pairs allow-scripts with allow-same-origin by design);
  // anything else — including a real sandbox violation — fails.
  expect(
    problems.filter(
      (text) => !text.includes("allow-scripts and allow-same-origin"),
    ),
  ).toEqual([]);
});

test("keyboard activation opens the detail drawer from a card", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const card = page.locator(".card").first();
  await card.focus();
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".drawer h2")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toBeHidden();
  await page.locator(".card").first().focus();
  await page.keyboard.press(" ");
  await expect(page.locator(".drawer")).toBeVisible();
});

test("db loads and the grid shows every book", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".card")).toHaveCount(records.length, {
    timeout: 30_000,
  });
});

test("the detail drawer overlays the header, dimming everything behind it", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const box = await page.locator("input.search").boundingBox();
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  // The sticky header must sit BELOW the overlay: the shadow-pierced
  // hit at the search input's center is the scrim, not the header.
  const hit = await deepHit(
    page,
    box.x + box.width / 2,
    box.y + box.height / 2,
  );
  expect(hit.cls).toContain("scrim");
  expect(hit.inHeader).toBe(false);
});

test("search filters the grid", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  // An author present in the library: filter by surname and compare
  // against the db-derived count.
  const author = records.find((r) => r.authors.length > 0).authors[0];
  const surname = author.split(" ").pop();
  await page.fill("input.search", surname);
  await page.waitForTimeout(500);
  const expected = searchCount(surname);
  expect(expected).toBeGreaterThan(0);
  expect(expected).toBeLessThan(records.length);
  await expect(page.locator(".card")).toHaveCount(expected);
  const countLine = await page.locator(".count").innerText();
  expect(countLine).toContain(String(expected));
});

test("facet options are conjunctive: other facets narrow each list", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  await page
    .locator("select.facet")
    .nth(0)
    .selectOption(conjunctiveAuthor.name);
  await page.waitForTimeout(400);
  const optionsOf = (index) =>
    page.evaluate((i) => {
      const selects = document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelectorAll("select.facet");
      const select = selects?.[i];
      return select
        ? [...select.options].map((o) => o.value).filter(Boolean)
        : [];
    }, index);

  // With the author facet active, the series and format dropdowns
  // list exactly that author's values — an empty combination is
  // unreachable through the dropdowns.
  const series = await optionsOf(1);
  expect(new Set(series)).toEqual(new Set([...conjunctiveAuthor.series]));
  const formats = await optionsOf(3);
  expect(new Set(formats)).toEqual(new Set([...conjunctiveAuthor.formats]));

  // Combining the author with one of their formats keeps the grid
  // exactly the author's books in that format.
  const format = [...conjunctiveAuthor.formats].sort()[0];
  await page.locator("select.facet").nth(3).selectOption(format);
  const expected = records.filter(
    (record) =>
      record.authors.includes(conjunctiveAuthor.name) &&
      record.formats.some((entry) => entry.format === format),
  ).length;
  await expect(page.locator(".card")).toHaveCount(expected);
});

test("a conflicting search shows the empty state with a clear action", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  await page
    .locator("select.facet")
    .nth(0)
    .selectOption(conjunctiveAuthor.name);
  await page.fill("input.search", "zzzqqqxxx");
  await page.waitForTimeout(400);
  await expect(page.locator(".card")).toHaveCount(0);
  await expect(page.locator(".empty-state")).toBeVisible();
  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await expect(page.locator(".empty-state")).toHaveCount(0);
  await expect(page.locator(".card").first()).toBeVisible();
  const url = new URL(page.url());
  expect(url.searchParams.get("author")).toBeNull();
  expect(url.searchParams.get("q")).toBeNull();
});

test("a bare load sorts by date added, newest first", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  const expected = newestFirst();
  await expect(page.locator(".card .title").first()).toHaveText(expected.title);
  // The default sort is not serialized into the URL.
  expect(new URL(page.url()).searchParams.get("sort")).toBeNull();
});

test("the continue-reading shelf lists in-progress books and resumes them", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  // Nothing in progress on a fresh context: no shelf.
  await expect(page.locator(".shelf")).toHaveCount(0);

  // Read part of a real book, then return to the catalog.
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(
      async () =>
        (await progressEntry(page, epubHost.record.uuid))?.fraction ?? -1,
    )
    .toBeGreaterThan(0);
  await expect
    .poll(
      async () =>
        (await progressEntry(page, epubHost.record.uuid))?.fraction ?? 2,
    )
    .toBeLessThan(1);
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");

  // The search from openThroughUi is still active — the shelf only
  // shows on the unfiltered view.
  await expect(page.locator(".shelf")).toHaveCount(0);
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  const shelf = page.locator(".shelf");
  await expect(shelf).toBeVisible();
  const item = shelf.locator(".shelf-item");
  await expect(item).toHaveCount(1);
  await expect(item.locator(".shelf-title")).toHaveText(epubHost.record.title);
  await expect(item.locator(".pbar > div")).toHaveAttribute(
    "style",
    /width:\s*\d+%/,
  );

  // Any active facet or search hides the shelf.
  await page.fill("input.search", epubHost.record.title);
  await page.waitForTimeout(300);
  await expect(page.locator(".shelf")).toHaveCount(0);
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  await expect(page.locator(".shelf")).toBeVisible();

  // Clicking the shelf item opens the reader at the stored position,
  // with the #read hash addressed. The position may have settled
  // after the early snapshot (a late relocate before the close), so
  // compare against the entry the shelf itself was built from.
  const stored = await progressEntry(page, epubHost.record.uuid);
  expect(stored?.fraction ?? 0).toBeGreaterThan(0);
  expect(stored?.fraction ?? 2).toBeLessThan(1);
  await item.click();
  await waitForReaderOpen(page);
  // The reader may refine the stored section-level CFI into a
  // text-precise one on resume; the position (fraction) is the
  // contract here — exact CFI round-tripping has its own test.
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction ?? -1)
    .toBeGreaterThan(Math.max(0, (stored?.fraction ?? 0) - 0.15));
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction ?? 2)
    .toBeLessThan((stored?.fraction ?? 0) + 0.15);
  await expect
    .poll(async () => page.url())
    .toContain(`#read/${epubHost.record.uuid}`);
});

test("the db-error banner appears on a failed load and retry recovers", async ({
  page,
}) => {
  await page.route("**/metadata.db", (route) =>
    route.fulfill({ status: 500, body: "boom" }),
  );
  await page.goto("/");
  const banner = page.locator(".error-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Could not load the catalog database");
  await expect(page.locator(".card")).toHaveCount(0);
  await page.unroute("**/metadata.db");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(banner).toHaveCount(0);
  await gridReady(page);
});
