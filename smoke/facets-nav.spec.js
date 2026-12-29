// Facet navigation and the contextual arrival sorts (U18–U21):
// linkable metadata on tiles, drawer, and the reader's ℹ sheet;
// the language facet; the home wordmark; and the sort precedence
// over the active facet set.

import {
  epubHost,
  expect,
  facetSelect,
  gridReady,
  multiSeries,
  openThroughUi,
  records,
  routeFixture,
  seriesOrder,
  settleClick,
  test,
  waitForReaderOpen,
} from "./helpers.js";

// textContent, not innerText: content-visibility skips rendering
// offscreen cards, which blanks their innerText.
const cardTitles = (page) => page.locator(".card .title").allTextContents();
const url = (page) => new URL(page.url());

/**
 * The expected order, computed with the page's own collator — node
 * and Chromium ship different ICU data, so string comparison must
 * happen in the browser. "title" sorts by the calibre sort key
 * (the app's byTitle); "series" sorts by index, then author_sort,
 * then the title sort key (the reading-order comparator).
 * @param {import("@playwright/test").Page} page
 * @param {import("../query.js").BookRecord[]} books
 * @param {"title" | "series"} key
 */
const expectedOrder = (page, books, key) =>
  page.evaluate(
    ({ list, key }) => {
      const collator = new Intl.Collator(undefined, {
        sensitivity: "base",
      });
      const byTitle = (a, b) => collator.compare(a.sort, b.sort);
      // Mirrors the app's series-grouped comparator: series books
      // first (name, index), standalones after by title.
      const bySeriesGrouped = (a, b) => {
        if (a.series != null && b.series != null) {
          return (
            collator.compare(a.series, b.series) ||
            a.series_index - b.series_index ||
            byTitle(a, b)
          );
        }
        return (
          Number(b.series != null) - Number(a.series != null) || byTitle(a, b)
        );
      };
      const comparator =
        key === "series"
          ? bySeriesGrouped
          : key === "author"
            ? (a, b) =>
                collator.compare(a.author_sort, b.author_sort) ||
                bySeriesGrouped(a, b)
            : byTitle;
      return [...list].sort(comparator).map((book) => book.title);
    },
    // Only the fields the comparators touch cross the boundary.
    {
      list: books.map((r) => ({
        series: r.series,
        series_index: r.series_index,
        author_sort: r.author_sort,
        sort: r.sort,
        title: r.title,
      })),
      key,
    },
  );

test("tile facet links filter the grid; back restores the prior state", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const author = records[0].authors[0];
  const expected = records.filter((r) => r.authors.includes(author));

  const link = page
    .locator(".card .authors a")
    .filter({ hasText: author })
    .first();
  await expect(link).toHaveAttribute(
    "href",
    `?author=${encodeURIComponent(author)}`,
  );
  await link.click();
  await expect(page.locator(".card")).toHaveCount(expected.length);
  const params = url(page).searchParams;
  expect(params.get("author")).toBe(author);
  // U38: an author arrival lands on the series-grouped order.
  expect(params.get("sort")).toBe("series");
  await expect(page.locator("select.sort")).toHaveValue("series");

  await page.goBack();
  await gridReady(page);
  expect(url(page).searchParams.get("author")).toBeNull();
  await expect(page.locator(".card").first()).toBeVisible();
});

test("a series link arrives in reading order: index ascending", async ({
  page,
}) => {
  test.skip(!multiSeries, "library has no multi-book series");
  await page.goto("/");
  await gridReady(page);
  const seriesName = multiSeries[0];
  const seriesBooks = records.filter((r) => r.series === seriesName);
  const expected = seriesOrder(seriesBooks);

  // From a tile: any card in that series carries the chip.
  await page.fill("input.search", expected[0].title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card .series a").click();
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  await expect(page.locator(".card")).toHaveCount(seriesBooks.length);
  expect(await cardTitles(page)).toEqual(
    await expectedOrder(page, seriesBooks, "series"),
  );
  expect(url(page).searchParams.get("series")).toBe(seriesName);
  expect(url(page).searchParams.get("sort")).toBe("series");
  await expect(page.locator("select.sort")).toHaveValue("series");
});

test("drawer facet links: series from the drawer, back returns to the book", async ({
  page,
}) => {
  test.skip(!multiSeries, "library has no multi-book series");
  await page.goto("/");
  await gridReady(page);
  const target =
    records.find((r) => r.series === multiSeries[0] && r.publisher == null) ??
    records.find((r) => r.series === multiSeries[0]);
  await page.fill("input.search", target.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();

  await page
    .locator(".drawer .meta a")
    .filter({ hasText: multiSeries[0] })
    .click();
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  const drawerSeriesBooks = records.filter((r) => r.series === multiSeries[0]);
  await expect(page.locator(".card")).toHaveCount(drawerSeriesBooks.length);
  expect(await cardTitles(page)).toEqual(
    await expectedOrder(page, drawerSeriesBooks, "series"),
  );
  expect(url(page).searchParams.get("series")).toBe(multiSeries[0]);

  // Back returns to the open book (the #book hash restores it).
  await page.goBack();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".drawer h2")).toHaveText(target.title);
});

test("the drawer's language link filters the catalog", async ({ page }) => {
  const withLanguage = records.filter(
    (r) => r.languages.length && r.languages[0] !== "eng",
  );
  test.skip(
    withLanguage.length === 0,
    "library has no non-English book for the language link",
  );
  await page.goto("/");
  await gridReady(page);
  const target = withLanguage[0];
  const code = target.languages[0];
  await page.fill("input.search", target.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await page.locator(`.drawer .meta a[href*="lang=${code}"]`).click();
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  const expected = records.filter((r) => r.languages.includes(code));
  await expect(page.locator(".card")).toHaveCount(expected.length);
  expect(url(page).searchParams.get("lang")).toBe(code);
  // Any other facet active → title A–Z arrival.
  expect(url(page).searchParams.get("sort")).toBe("title");
});

test("the language dropdown lists display names and filters conjunctively", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const languageSelect = facetSelect(page, "Language");
  const options = await languageSelect.evaluate((el) =>
    [...el.options].map((option) => ({
      value: option.value,
      text: option.textContent.trim(),
    })),
  );
  const languageOptions = options.filter((option) => option.value !== "");
  expect(languageOptions.length).toBeGreaterThan(0);
  for (const option of languageOptions) {
    expect(option.text).toContain(
      `(${records.filter((r) => r.languages.includes(option.value)).length})`,
    );
  }
  // A known ISO code carries a human name, not the raw code alone.
  const first = languageOptions[0];
  expect(first.text.length).toBeGreaterThan(String(first.value).length + 3);

  // Conjunctive: pick an author first, then the language options
  // narrow to that author's languages.
  const author = records[0].authors[0];
  await facetSelect(page, "Author").selectOption(author);
  await page.waitForTimeout(300);
  const narrowed = await languageSelect.evaluate((el) =>
    [...el.options]
      .filter((option) => option.value !== "")
      .map((option) => option.value),
  );
  const authorLanguages = new Set(
    records
      .filter((r) => r.authors.includes(author))
      .flatMap((r) => r.languages),
  );
  expect(narrowed.sort()).toEqual([...authorLanguages].sort());
});

test("the reader's ℹ-sheet author link closes the reader and filters", async ({
  page,
}) => {
  // The ℹ button is the mobile top-bar control; desktop shows the
  // title bar instead.
  await page.setViewportSize({ width: 390, height: 844 });
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.locator("reader-dialog .info-btn").click();
  await expect(page.locator("reader-dialog .drawer")).toBeVisible();

  const author = epubHost.record.authors[0];
  await page
    .locator("reader-dialog .drawer .authors a")
    .filter({ hasText: author })
    .first()
    .click();
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  const expected = records.filter((r) => r.authors.includes(author));
  await expect(page.locator(".card")).toHaveCount(expected.length);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .querySelector("catalog-app")
            ?.shadowRoot?.querySelector("reader-dialog")?.state ?? "closed",
      ),
    )
    .toBe("closed");
  expect(url(page).searchParams.get("author")).toBe(author);
});

test("home resets everything; back returns to the filtered view", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const author = records[0].authors[0];
  await page.fill("input.search", author);
  await page.waitForTimeout(400);
  await facetSelect(page, "Author").selectOption(author);
  await page.waitForTimeout(300);
  await expect(page.locator(".card").first()).toBeVisible();

  await page.locator("catalog-app .header a.wordmark-text").click();
  await gridReady(page);
  await expect(page.locator(".card")).toHaveCount(records.length);
  expect(url(page).search).toBe("");
  expect(url(page).hash).toBe("");
  await expect(page.locator("select.sort")).toHaveValue("date");
  const firstAdded = records.reduce((a, b) =>
    (b.timestamp ? Date.parse(b.timestamp) : 0) >
    (a.timestamp ? Date.parse(a.timestamp) : 0)
      ? b
      : a,
  );
  await expect(page.locator(".card .title").first()).toHaveText(
    firstAdded.title,
  );

  await page.goBack();
  await gridReady(page);
  expect(url(page).searchParams.get("author")).toBe(author);
  expect(url(page).searchParams.get("q")).toBe(author);
});

test("home closes an open drawer and resets", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator("catalog-app .header a.wordmark-text").click();
  await expect(page.locator(".drawer")).toHaveCount(0);
  expect(url(page).search).toBe("");
  await expect(page.locator(".card")).toHaveCount(records.length);
});

test("contextual sorts: series wins, other facets give title, none gives date", async ({
  page,
}) => {
  test.skip(!multiSeries, "library has no multi-book series");
  await page.goto("/");
  await gridReady(page);
  const seriesName = multiSeries[0];
  const seriesAuthor = records.find((r) => r.series === seriesName).authors[0];
  const authorBooks = records.filter((r) => r.authors.includes(seriesAuthor));

  // Author facet → series-grouped (U38): the author's series in
  // index order, their standalones by title after.
  await facetSelect(page, "Author").selectOption(seriesAuthor);
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("series");
  expect(await cardTitles(page)).toEqual(
    await expectedOrder(page, authorBooks, "series"),
  );

  // Adding a series facet keeps index order (the same comparator,
  // now over the single series — index becomes the effective key).
  await facetSelect(page, "Series").selectOption(seriesName);
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("series");
  const expectedSeries = records.filter(
    (r) => r.series === seriesName && r.authors.includes(seriesAuthor),
  );
  expect(await cardTitles(page)).toEqual(
    await expectedOrder(page, expectedSeries, "series"),
  );

  // Removing the series (author kept) stays series-grouped.
  await facetSelect(page, "Series").selectOption("");
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("series");

  // Explicit sort survives facet changes.
  await page.locator("select.sort").selectOption("rating");
  await page.waitForTimeout(300);
  await facetSelect(page, "Series").selectOption(seriesName);
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("rating");

  // Home resets everything — including the explicit flag. The
  // author facet now derives series-grouped (U38), so stripping
  // all facets reverts through series to date.
  await page.locator("catalog-app .header a.wordmark-text").click();
  await page.waitForTimeout(300);

  await facetSelect(page, "Author").selectOption(seriesAuthor);
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("series");
  await facetSelect(page, "Author").selectOption("");
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("date");
  await expect(page.locator(".card")).toHaveCount(records.length);

  // A tag-then-series combination (series not first) → index order.
  const seriesTag = records.find((r) => r.series === seriesName).tags[0];
  if (seriesTag) {
    await facetSelect(page, "Tag").selectOption(seriesTag);
    await page.waitForTimeout(300);
    await expect(page.locator("select.sort")).toHaveValue("title");
    await facetSelect(page, "Series").selectOption(seriesName);
    await page.waitForTimeout(300);
    await expect(page.locator("select.sort")).toHaveValue("series");
  }
});

test("series links carry the bare name; the index renders beside them", async ({
  page,
}) => {
  test.skip(!multiSeries, "library has no multi-book series");
  await page.goto("/");
  await gridReady(page);
  const seriesName = multiSeries[0];
  const seriesBook = multiSeries[1][0];

  // Tile: the series chip's link text is the bare series name,
  // the index sits in a separate muted span beside it.
  await page.fill("input.search", seriesBook.title);
  await expect(page.locator(".card")).toHaveCount(1);
  const tileLink = page.locator(".card .series a");
  await expect(tileLink).toHaveText(seriesName);
  await expect(page.locator(".card .series .series-index")).toHaveText(
    `#${seriesBook.series_index}`,
  );
  expect(await page.locator(".card .series").innerText()).toContain(
    `#${seriesBook.series_index}`,
  );

  // Drawer: same shape in the meta line.
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  const drawerLink = page.locator('.drawer .meta a[href*="series="]');
  await expect(drawerLink).toHaveText(seriesName);
  await expect(page.locator(".drawer .meta .series-index")).toHaveText(
    `#${seriesBook.series_index}`,
  );

  // ℹ sheet: the reader's sheet shares the drawer component, so
  // assert it when the series book is itself openable.
  test.skip(
    !seriesBook.formats.some((entry) => entry.renderable),
    "series book has no renderable format",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.fill("input.search", seriesBook.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);
  await page.locator("reader-dialog .info-btn").click();
  const sheetLink = page.locator(
    'reader-dialog .drawer .meta a[href*="series="]',
  );
  await expect(sheetLink).toHaveText(seriesName);
  await expect(
    page.locator("reader-dialog .drawer .meta .series-index"),
  ).toHaveText(`#${seriesBook.series_index}`);
});

test("metadata links navigate to a fresh context; dropdowns narrow", async ({
  page,
}) => {
  test.skip(!multiSeries, "library has no multi-book series");
  await page.goto("/");
  await gridReady(page);
  const seriesName = multiSeries[0];
  const seriesBook = multiSeries[1][0];
  const tag = seriesBook.tags[0];
  test.skip(!tag, "series book has no tag");

  // A searched + series-filtered state.
  await page.fill("input.search", seriesBook.title);
  await page.waitForTimeout(400);
  await facetSelect(page, "Series").selectOption(seriesName);
  await page.waitForTimeout(300);
  expect(url(page).searchParams.get("series")).toBe(seriesName);
  expect(url(page).searchParams.get("q")).toBe(seriesBook.title);

  // Open the drawer and click a tag link: the arrival is the tag's
  // own shelf — no series facet, no search, title sort.
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(`.drawer .tags a[href*="tag="]`).first().click();
  const tagBooks = records.filter((r) => r.tags.includes(tag));
  await expect(page.locator(".card")).toHaveCount(tagBooks.length);
  const params = url(page).searchParams;
  expect(params.get("tag")).toBe(tag);
  expect(params.get("series")).toBeNull();
  expect(params.get("q")).toBeNull();
  expect(params.get("sort")).toBe("title");
  expect(await page.locator("input.search").inputValue()).toBe("");
  await expect(page.locator("select.sort")).toHaveValue("title");

  // Back restores the searched + series-filtered context — and
  // reopens the book's drawer (the #book hash). Close it before
  // driving the catalog again.
  await page.goBack();
  await gridReady(page);
  const backParams = url(page).searchParams;
  expect(backParams.get("series")).toBe(seriesName);
  expect(backParams.get("q")).toBe(seriesBook.title);
  await expect(page.locator(".drawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);

  // From the restored series context, a second tag-link click goes
  // to the tag's own shelf again (the series facet stays in the
  // history, not the arrival).
  await page.fill("input.search", "");
  await page.waitForTimeout(300);
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(`.drawer .tags a[href*="tag="]`).first().click();
  await expect(page.locator(".card")).toHaveCount(tagBooks.length);
  expect(url(page).searchParams.get("tag")).toBe(tag);
  expect(url(page).searchParams.get("series")).toBeNull();

  // From the fresh tag shelf, an author link on a tile goes to the
  // author's own shelf. The target card can sit deep in the
  // content-visibility-skipped grid — settle-scroll before the
  // click (raw clicks land on a neighboring card on WebKit).
  const taggedAuthor = tagBooks[0].authors[0];
  await settleClick(
    page,
    page.locator(".card .authors a").filter({ hasText: taggedAuthor }).first(),
  );
  const authorBooks = records.filter((r) => r.authors.includes(taggedAuthor));
  await expect(page.locator(".card")).toHaveCount(authorBooks.length);
  const authorParams = url(page).searchParams;
  expect(authorParams.get("author")).toBe(taggedAuthor);
  expect(authorParams.get("tag")).toBeNull();
  expect(authorParams.get("sort")).toBe("series");

  // A dropdown selection on top of an existing facet still narrows
  // conjunctively (links are "go to", dropdowns are "narrow").
  const authorSeries = records.find(
    (r) => r.authors.includes(taggedAuthor) && r.series != null,
  );
  if (authorSeries) {
    await facetSelect(page, "Series").selectOption(authorSeries.series);
    await page.waitForTimeout(300);
    const conjunctive = records.filter(
      (r) =>
        r.authors.includes(taggedAuthor) && r.series === authorSeries.series,
    );
    await expect(page.locator(".card")).toHaveCount(conjunctive.length);
    expect(url(page).searchParams.get("author")).toBe(taggedAuthor);
    expect(url(page).searchParams.get("series")).toBe(authorSeries.series);
  }
});

test("author arrivals group series; the author sort nests them", async ({
  page,
}) => {
  test.skip(!multiSeries, "library has no multi-book series");
  // An author with at least one series plus a standalone: the
  // series-grouped arrival and the author sort both place the
  // series books (by index) before the author's standalones
  // (by title).
  const author = records.find(
    (r) =>
      r.series != null &&
      records.some((x) => x.authors.includes(r.authors[0]) && x.series == null),
  )?.authors[0];
  test.skip(!author, "library has no author with series plus standalone");
  const books = records.filter((r) => r.authors.includes(author));

  // Author-facet arrival: series-grouped (the U38 precedence).
  await page.goto("/");
  await gridReady(page);
  await facetSelect(page, "Author").selectOption(author);
  await page.waitForTimeout(300);
  await expect(page.locator("select.sort")).toHaveValue("series");
  expect(await cardTitles(page)).toEqual(
    await expectedOrder(page, books, "series"),
  );
  // The series books group before the standalones — the
  // expectedOrder assertion already pins the exact order; the
  // partition check catches grouping inversions the order
  // comparison could miss only via the fixture, so assert the
  // first series book precedes the first standalone.
  const titles = await cardTitles(page);
  const positions = titles.map((title, i) => ({
    i,
    inSeries: !!books.find((r) => r.title === title)?.series,
  }));
  const firstSeries = positions.find((p) => p.inSeries)?.i;
  const firstStandalone = positions.find((p) => !p.inSeries)?.i;
  if (firstSeries != null && firstStandalone != null)
    expect(firstSeries).toBeLessThan(firstStandalone);

  // The author sort on the unfiltered view: author blocks, each
  // internally series-grouped (author → series name, index →
  // title, standalones after).
  await facetSelect(page, "Author").selectOption("");
  await page.waitForTimeout(300);
  await page.locator("select.sort").selectOption("author");
  await page.waitForTimeout(300);
  expect(await cardTitles(page)).toEqual(
    await expectedOrder(page, records, "author"),
  );
});

test("the retired recently-read sort is gone; old links fall back", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  // Five sorts remain; recently read is not among them.
  await expect(page.locator("select.sort option")).toHaveCount(5);
  await expect(page.locator("select.sort option[value='recent']")).toHaveCount(
    0,
  );
  // An old link carrying the retired key lands on the default
  // date-added view, never a broken state.
  await page.goto("/?sort=recent");
  await gridReady(page);
  await expect(page.locator("select.sort")).toHaveValue("date");
});

test("the search input's inline clear cancels the debounce and the URL", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const clear = page.locator("catalog-app .search-clear");
  // Absent while empty.
  await expect(clear).toHaveCount(0);
  // Type: the ✕ appears.
  await page.fill("input.search", records[0].title);
  await page.waitForTimeout(400);
  await expect(clear).toBeVisible();
  // An active facet survives the clear (search-scoped, not
  // clear-all).
  await facetSelect(page, "Author").selectOption(records[0].authors[0]);
  await page.waitForTimeout(400);
  // Click: the input empties, the URL drops q, the grid stays
  // facet-filtered only, and no stale timer resurrects the query
  // past the debounce window.
  await clear.click();
  await expect(page.locator("input.search")).toHaveValue("");
  expect(url(page).searchParams.get("q")).toBeNull();
  const facetBooks = records.filter((r) =>
    r.authors.includes(records[0].authors[0]),
  );
  await expect(page.locator(".card")).toHaveCount(facetBooks.length);
  await page.waitForTimeout(400);
  await expect(page.locator(".card")).toHaveCount(facetBooks.length);
  expect(await page.locator("input.search").inputValue()).toBe("");
  // Absent again once empty.
  await expect(clear).toHaveCount(0);
});

test("the wordmark is icon-only on mobile and keeps home there", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);

  // Desktop: the full text wordmark, unchanged.
  const text = page.locator("catalog-app .header a.wordmark-text");
  await expect(text).toBeVisible();
  await expect(text).toHaveText("Ebooks");
  await expect(text).toHaveAttribute("aria-label", "Ebooks home");
  await expect(
    page.locator("catalog-app .header a.wordmark-icon"),
  ).toBeHidden();

  // Mobile: the text yields to a compact icon — a real home link
  // announced as "Home".
  await page.setViewportSize({ width: 390, height: 844 });
  const icon = page.locator("catalog-app .header a.wordmark-icon");
  await expect(icon).toBeVisible();
  await expect(icon).toHaveText("📚");
  await expect(icon).toHaveAttribute("aria-label", "Home");
  await expect(icon).toHaveAttribute("href", "/");
  await expect(text).toBeHidden();

  // The icon still goes home: a filtered view resets to the
  // unfiltered catalog.
  await facetSelect(page, "Author").selectOption(records[0].authors[0]);
  await page.waitForTimeout(300);
  await icon.click();
  await gridReady(page);
  expect(url(page).search).toBe("");
  await expect(page.locator(".card")).toHaveCount(records.length);
});

test("active facets lead the bar; the facet clear is conditional", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const clear = page.locator(".facets .clear");
  const labels = () =>
    page
      .locator(".facets select.facet")
      .evaluateAll((selects) =>
        selects.map((select) => select.getAttribute("aria-label")),
      );
  const restOrder = [
    "Filter by Author",
    "Filter by Series",
    "Filter by Tag",
    "Filter by Format",
    "Filter by Language",
  ];

  // Unfiltered: rest order, no clear control in the DOM at all,
  // and no highlighted dropdown.
  expect(await labels()).toEqual(restOrder);
  await expect(clear).toHaveCount(0);
  await expect(page.locator("select.facet[data-active]")).toHaveCount(0);

  // Search alone never summons it — the search input's own ✕ owns
  // the query — and never highlights a dropdown either.
  await page.fill("input.search", records[0].authors[0]);
  await page.waitForTimeout(400);
  await expect(clear).toHaveCount(0);
  await expect(page.locator("select.facet[data-active]")).toHaveCount(0);
  await page.fill("input.search", "");
  await page.waitForTimeout(400);

  // An active facet moves its dropdown to the front.
  const carrier = records.find(
    (record) => record.languages.length > 0 && record.formats.length > 0,
  );
  await facetSelect(page, "Format").selectOption(carrier.formats[0].format);
  await page.waitForTimeout(300);
  expect(await labels()).toEqual([
    "Filter by Format",
    ...restOrder.filter((label) => label !== "Filter by Format"),
  ]);
  await expect(clear).toBeVisible();

  // The active dropdown carries the highlighted state — the
  // wave-25 pressed treatment: accent tint plus an inset ring
  // (WebKit paints no box-shadow on native selects; the accent
  // border carries the ring there).
  await expect(page.locator("select.facet[data-active]")).toHaveCount(1);
  const activeSelect = facetSelect(page, "Format");
  await expect(activeSelect).toHaveAttribute("data-active", "");
  const activeStyles = await activeSelect.evaluate((el) => ({
    boxShadow: getComputedStyle(el).boxShadow,
    borderColor: getComputedStyle(el).borderColor,
  }));
  const idleBorder = await facetSelect(page, "Author").evaluate(
    (el) => getComputedStyle(el).borderColor,
  );
  expect(activeStyles.borderColor).not.toBe(idleBorder);
  if (test.info().project.name !== "webkit") {
    // Computed shadows normalize ("... 0px 0px 0px 1px inset") —
    // assert the inset ring exists, not its spelling.
    expect(activeStyles.boxShadow).toContain("inset");
  }
  expect(
    await activeSelect.evaluate((el) => getComputedStyle(el).color),
  ).not.toBe(
    await facetSelect(page, "Author").evaluate(
      (el) => getComputedStyle(el).color,
    ),
  );

  // The count line carries only the book count — the "N filters"
  // text is gone.
  const countText = (await page.locator(".count").innerText()).trim();
  expect(countText).toMatch(/^[\d,\s]+ books?$/);
  expect(countText).not.toContain("filter");

  // A second active facet joins it; actives keep their rest order.
  await facetSelect(page, "Language").selectOption(carrier.languages[0]);
  await page.waitForTimeout(300);
  expect(await labels()).toEqual([
    "Filter by Format",
    "Filter by Language",
    "Filter by Author",
    "Filter by Series",
    "Filter by Tag",
  ]);
  await expect(page.locator("select.facet[data-active]")).toHaveCount(2);

  // Clearing removes the control from the DOM again and drops
  // every highlight.
  await clear.click();
  await page.waitForTimeout(300);
  await expect(clear).toHaveCount(0);
  await expect(page.locator("select.facet[data-active]")).toHaveCount(0);
  expect(await labels()).toEqual(restOrder);
  expect(url(page).search).toBe("");
});

test("tile tag pills link the tag shelf; the size hint is gone", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);

  // A tagged book carries pills instead of the size hint: real
  // hrefs, wave-18 "go to" semantics, no drawer.
  const tagged = records.find((record) => record.tags.length > 0);
  test.skip(!tagged, "library has no tagged book");
  await page.fill("input.search", tagged.title);
  await page.waitForTimeout(400);
  const tile = page.locator(".card").first();
  const pills = tile.locator("a.tag");
  const shown = await pills.count();
  // The full tag set fits the budget (app.js TAG_TILE_BUDGET);
  // the synthetic-record test below covers the clamped side.
  expect(shown).toBe(tagged.tags.length);
  for (let i = 0; i < shown; i++) {
    await expect(pills.nth(i)).toHaveAttribute(
      "href",
      `?tag=${encodeURIComponent(tagged.tags[i])}`,
    );
  }
  await expect(tile.locator(".size")).toHaveCount(0);
  await expect(tile.locator(".tag.more")).toHaveCount(0);

  // The pill click goes to the tag's own shelf — fresh context,
  // back returns — and never opens the drawer.
  await pills.first().click();
  await page.waitForTimeout(300);
  expect(url(page).searchParams.get("tag")).toBe(tagged.tags[0]);
  await expect(page.locator(".drawer")).toHaveCount(0);
  const shelf = records.filter((r) => r.tags.includes(tagged.tags[0]));
  await expect(page.locator(".card")).toHaveCount(shelf.length);
  await page.goBack();
  await gridReady(page);

  // Zero-tag books show no row at all.
  const untagged = records.find((record) => record.tags.length === 0);
  test.skip(!untagged, "every book in this library is tagged");
  await page.fill("input.search", untagged.title);
  await page.waitForTimeout(400);
  await expect(page.locator(".card").first().locator(".tags")).toHaveCount(0);

  // Sizes live in the drawer only: the format buttons still carry
  // the human size beside the format.
  const sized = records.find((record) =>
    record.formats.some((entry) => entry.renderable && entry.size),
  );
  const sizedEntry = /** @type {import("../query.js").FormatEntry} */ (
    sized.formats.find((entry) => entry.renderable && entry.size)
  );
  await page.fill("input.search", sized.title);
  await page.waitForTimeout(400);
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(
    page
      .locator(".drawer .formats button")
      .filter({ hasText: `Read ${sizedEntry.format}` })
      .first(),
  ).toHaveText(
    // Unanchored: toHaveText with a RegExp matches the raw
    // textContent, template newlines included.
    new RegExp(`Read\\s+${sizedEntry.format}\\s+·\\s+[\\d.]+\\s+[KMGT]?B`),
  );
});

test("the pill budget clamps to the card rhythm with a +N indicator", async ({
  page,
}) => {
  // Neither library carries a book with more than two tags, so a
  // synthetic record drives the clamp through the app's own state
  // — the same render path, exercised where the data never goes.
  await page.goto("/");
  await gridReady(page);
  await page.evaluate(() => {
    const app = /** @type {Element & {records: object[]}} */ (
      document.querySelector("catalog-app")
    );
    const donor = structuredClone(
      app.records.find((record) => record.formats.length > 0),
    );
    donor.title = "Synthetic clamp probe";
    donor.uuid = "synthetic-clamp-probe";
    donor.tags = ["one", "two", "three", "four", "five"];
    // The search key is computed at load; match the new title so
    // the search below isolates the synthetic book.
    donor.search_key = "synthetic clamp probe";
    app.records = [donor, ...app.records];
  });
  await page.fill("input.search", "Synthetic clamp probe");
  await page.waitForTimeout(400);
  const tile = page.locator(".card").first();
  const pills = tile.locator("a.tag");
  // The budget (app.js TAG_TILE_BUDGET) bounds the row; the +N
  // indicator accounts for the rest.
  await expect(pills).toHaveCount(3);
  for (const [i, tag] of ["one", "two", "three"].entries()) {
    await expect(pills.nth(i)).toHaveAttribute(
      "href",
      `?tag=${encodeURIComponent(tag)}`,
    );
  }
  await expect(tile.locator(".tag.more")).toHaveText("+2");
});

test("the facet clear stays pinned on an overflowing bar", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  const clear = page.locator(".facets .clear");
  const scroller = page.locator(".facets .facet-scroll");
  // Same book for both breakpoints, so the pair stays conjunctive.
  const carrier = records.find(
    (record) => record.languages.length > 0 && record.formats.length > 0,
  );

  // Measure both breakpoints first; skip only when neither
  // overflows (a bar that fits pins nothing by construction).
  /** @type {{width: number, clear: object|null, active: object|null}[]} */
  const pinned = [];
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await facetSelect(page, "Format").selectOption(carrier.formats[0].format);
    await page.waitForTimeout(300);
    await expect(clear).toBeVisible();
    const overflows = await scroller.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    // The highlight rides both breakpoints (U52): the active
    // dropdown is marked and ringed at this width too.
    await expect(page.locator("select.facet[data-active]")).toHaveCount(1);
    if (overflows) {
      await scroller.evaluate((el) => {
        el.scrollLeft = 0;
      });
      pinned.push({
        width,
        clear: await clear.boundingBox(),
        active: await facetSelect(page, "Format").boundingBox(),
      });
    }
    await clear.click();
    await page.waitForTimeout(300);
  }
  test.skip(
    pinned.length === 0,
    "the facet bar fits every tested width against this library",
  );

  // Scrolled to the start: the active dropdown is fully in view…
  for (const { width, clear: clearBox, active } of pinned) {
    expect(active.x).toBeGreaterThanOrEqual(0);
    expect(active.x + active.width).toBeLessThanOrEqual(width);
    // …and the ✕ never scrolled away — it lives in its own end
    // slot beside the scroll region, fully inside the viewport
    // at every scroll position.
    expect(clearBox).not.toBeNull();
    expect(clearBox.x).toBeGreaterThanOrEqual(0);
    expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(width);
  }
});

test("the clear ✕ sits flush in its end slot; no dropdown renders behind it", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  const carrier = records.find(
    (record) => record.languages.length > 0 && record.formats.length > 0,
  );
  const clear = page.locator(".facets .clear");
  const scroller = page.locator(".facets .facet-scroll");

  // U55: at both breakpoints, with a filter active and the bar
  // overflowing (scrolled to the start and to the end), the ✕
  // renders flush in its end slot — its right edge one bar
  // padding from the bar's edge, never floating over content —
  // and its box intersects no dropdown's box, so every dropdown
  // hit-tests to itself: nothing in the bar renders behind the
  // ✕ and the ✕ renders behind nothing.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await facetSelect(page, "Format").selectOption(carrier.formats[0].format);
    await page.waitForTimeout(300);
    await expect(clear).toBeVisible();

    const probe = () =>
      page.evaluate(() => {
        const root = document.querySelector("catalog-app").shadowRoot;
        const bar = root.querySelector(".facets");
        const clearEl = root.querySelector(".facets .clear");
        const scrollerEl = root.querySelector(".facets .facet-scroll");
        const selects = [...root.querySelectorAll(".facets select.facet")];
        const rect = (el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        const clearRect = rect(clearEl);
        const padRight = bar.getBoundingClientRect().right - clearRect.right;
        // The scroller clips its content: a scrolled-away select's
        // rect still extends under the ✕ slot, but it renders
        // nothing there. The structural invariant is that the ✕
        // lives entirely outside the scroller's clip — nothing in
        // the scroller (any select, any popover anchored to one)
        // can paint under the ✕, and the ✕ cannot cover a select.
        const clip = rect(scrollerEl);
        const clearOutsideClip = clearRect.left >= clip.right - 0.5;
        // Every select whose center is inside the clip hit-tests
        // to itself — the ✕ never intercepts a visible dropdown.
        const hit = (el) => {
          const r = el.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          if (x < clip.left || x > clip.right) return true; // clipped away
          const point = root.elementFromPoint(x, y);
          return point === el || el.contains(point);
        };
        return {
          padRight: Math.round(padRight),
          clearOutsideClip,
          allVisibleSelectsHitSelf: selects.every((el) => hit(el)),
        };
      });

    for (const scroll of ["start", "end"]) {
      await scroller.evaluate((el, mode) => {
        el.scrollLeft = mode === "start" ? 0 : el.scrollWidth;
      }, scroll);
      await page.waitForTimeout(100);
      const state = await probe();
      expect(state.padRight).toBe(16);
      expect(state.clearOutsideClip).toBe(true);
      expect(state.allVisibleSelectsHitSelf).toBe(true);
    }
    await clear.click();
    await page.waitForTimeout(300);
  }
});
