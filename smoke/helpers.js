// Shared smoke-suite helpers: db-derived expectations, app-file
// routing, and fixture routing.
//
// The tests read the LIVE library database (the same file the
// python3 -m http.server serves) through sql.js + query.js in node,
// so the expected values always match the served catalog. Nothing
// is ever written into the library: the app's three files are
// served from the working tree via Playwright route interception,
// and the epub-test fixture replaces one book's bytes the same way.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import initSqlJs from "sql.js";
import { bookUrl, buildRecords, normalizeSearch } from "../query.js";

const ENV_HINT =
  "EBOOKS_LIBRARY is not set — copy .envrc.example to .envrc (direnv) or export it";
const LIBRARY = process.env.EBOOKS_LIBRARY;
if (!LIBRARY) throw new Error(ENV_HINT);
export { LIBRARY };
// Must match playwright.config.js: EBOOKS_PORT overrides both.
export const BASE = `http://localhost:${Number(process.env.EBOOKS_PORT ?? 8931)}`;

const SQL = await initSqlJs();
export const records = buildRecords(
  new SQL.Database(readFileSync(join(LIBRARY, "metadata.db"))),
);

/**
 * @param {import("../query.js").BookRecord} record
 * @param {string} format
 */
const withFormat = (record, format) => ({
  record,
  entry: record.formats.find((f) => f.format === format),
});

/**
 * A book whose title matches itself alone in search, so a test can
 * find it through the UI deterministically.
 * @param {string} format
 */
const uniqueInSearch = (format) =>
  records
    .filter((record) => {
      const entry = record.formats.find((f) => f.format === format);
      if (!entry) return false;
      const query = normalizeSearch(record.title);
      return records.filter((r) => r.search_key.includes(query)).length === 1;
    })
    .sort((a, b) => {
      const sizeA = a.formats.find((f) => f.format === format).size;
      const sizeB = b.formats.find((f) => f.format === format).size;
      return sizeA - sizeB;
    })
    .map((record) => withFormat(record, format));

/** Smallest EPUB findable alone by its title (host for the fixture). */
export const epubHost = uniqueInSearch("EPUB")[0];
/** Smallest PDF findable alone by its title. */
export const smallestPdf = uniqueInSearch("PDF")[0];

/**
 * An author whose books span at least two series and at least two
 * renderable formats — the conjunctive-facet fixture, first by name
 * for determinism. The sets are the expected option lists for the
 * series and format dropdowns once the author facet is active.
 */
export const conjunctiveAuthor = (() => {
  /** @type {Map<string, {series: Set<string>, formats: Set<string>}>} */
  const stats = new Map();
  for (const record of records) {
    for (const author of record.authors) {
      if (!stats.has(author))
        stats.set(author, { series: new Set(), formats: new Set() });
      const entry = /** @type {{series: Set<string>, formats: Set<string>}} */ (
        stats.get(author)
      );
      if (record.series) entry.series.add(record.series);
      for (const format of record.formats) entry.formats.add(format.format);
    }
  }
  const name = [...stats.entries()]
    .filter(([, s]) => s.series.size >= 2 && s.formats.size >= 2)
    .map(([author]) => author)
    .sort((a, b) => a.localeCompare(b))[0];
  return { name, ...stats.get(name) };
})();
/** The biggest renderable book in the library (the abort target). */
export const biggestRenderable = records
  .flatMap((record) =>
    record.formats
      .filter((entry) => entry.renderable)
      .map((entry) => ({ record, entry })),
  )
  .sort((a, b) => b.entry.size - a.entry.size)[0];

/**
 * @param {{record: import("../query.js").BookRecord, entry: import("../query.js").FormatEntry}} target
 * @returns {string}
 */
export const bookHref = ({ record, entry }) =>
  new URL(bookUrl(record, entry), `${BASE}/`).href;

const root = fileURLToPath(new URL("../", import.meta.url));

/**
 * Serve the working tree's index.html/app.js/query.js at the library
 * origin, so the tested page is exactly the code in this checkout.
 * Predicates, not glob strings: the library's paths contain glob
 * metacharacters (parentheses, ampersands, #).
 * @param {import("@playwright/test").Page} page
 */
export async function routeAppFiles(page) {
  const serve = (file, contentType) => (route) =>
    route.fulfill({ contentType, body: readFileSync(join(root, file)) });
  // Pathname-based: query strings and hashes (the URL-state tests)
  // must still hit the working tree, not the library server.
  const files = /** @type {const} */ ([
    ["index.html", "text/html", "/"],
    ["app.js", "text/javascript", "/app.js"],
    ["query.js", "text/javascript", "/query.js"],
  ]);
  for (const [file, contentType, pathname] of files) {
    await page.route(
      (url) => url.origin === BASE && url.pathname === pathname,
      serve(file, contentType),
    );
  }
}

/**
 * Serve the committed epub-test fixture in place of a real book.
 * @param {import("@playwright/test").Page} page
 * @param {{record: object, entry: object}} target
 */
export async function routeFixture(page, target) {
  const href = bookHref(target);
  const body = readFileSync(
    fileURLToPath(new URL("./fixtures/epub-test.epub", import.meta.url)),
  );
  await page.route(
    (requestUrl) => requestUrl.href === href,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/epub+zip",
        body,
      }),
  );
}

/** The number of cards the search box should show for a query. */
export const searchCount = (query) => {
  const normalized = normalizeSearch(query);
  return records.filter((r) => r.search_key.includes(normalized)).length;
};

/**
 * The book a bare load sorts first under the default sort: date
 * added, newest first, tiebreak author_sort then the title sort key
 * — the app comparator, replicated for expectations.
 * @param {import("../query.js").BookRecord[]} [list]
 */
export function newestFirst(list = records) {
  const compare = new Intl.Collator(undefined, { sensitivity: "base" }).compare;
  return [...list].sort(
    (a, b) =>
      (b.timestamp ? Date.parse(b.timestamp) : 0) -
        (a.timestamp ? Date.parse(a.timestamp) : 0) ||
      compare(a.author_sort, b.author_sort) ||
      compare(a.sort, b.sort),
  )[0];
}

/**
 * Serve the app as make deploy would: a versioned script tag and a
 * matching app.js route, so the version stamp renders. The query.js
 * import stays unversioned (the working tree's) — the auto-fixture
 * route covers it.
 * @param {import("@playwright/test").Page} page
 * @param {string} version
 */
export async function routeVersioned(page, version) {
  const read = (file) => readFileSync(join(root, file));
  await page.route(
    (u) => u.href === `${BASE}/`,
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: read("index.html")
          .toString()
          .replace('src="app.js"', `src="app.js?v=${version}"`),
      }),
  );
  await page.route(
    (u) => u.href === `${BASE}/app.js?v=${version}`,
    (route) =>
      route.fulfill({ contentType: "text/javascript", body: read("app.js") }),
  );
}

/**
 * A series with at least two indexed books — the reading-order
 * fixture, db-derived so it works against any library.
 */
export const multiSeries = (() => {
  /** @type {Map<string, import("../query.js").BookRecord[]>} */
  const groups = new Map();
  for (const record of records) {
    if (record.series == null) continue;
    const list = groups.get(record.series) ?? [];
    list.push(record);
    groups.set(record.series, list);
  }
  const entries = [...groups.entries()]
    .filter(([, list]) => list.length >= 2)
    .sort((a, b) => b[1].length - a[1].length);
  return entries[0] ?? null;
})();

/**
 * The expected in-series reading order: series_index ascending,
 * tiebreak author_sort then the title sort key.
 */
export function seriesOrder(list) {
  const compare = new Intl.Collator(undefined, { sensitivity: "base" }).compare;
  return [...list].sort(
    (a, b) =>
      a.series_index - b.series_index ||
      compare(a.author_sort, b.author_sort) ||
      compare(a.sort, b.sort),
  );
}

/**
 * @param {import("../query.js").BookRecord[]} list
 */
export function titleOrder(list) {
  const compare = new Intl.Collator(undefined, { sensitivity: "base" }).compare;
  return [...list].sort((a, b) => compare(a.sort, b.sort));
}

/**
 * @param {string} needle
 */
export function booksByTitle(needle) {
  return records.filter((record) =>
    record.title.toLowerCase().includes(needle.toLowerCase()),
  );
}

/**
 * A multi-author book — the author-separator fixture, db-derived
 * (the example shelf's Diary of a Nobody carries the Grossmith
 * brothers; the real library has its own).
 */
export const multiAuthorBook =
  records.find((record) => record.authors.length >= 2) ?? null;

/**
 * A book with both renderable and download-only formats — the
 * format-row fixture (Read+⬇ pairs and lone ⬇ rows).
 */
export const mixedFormatsBook =
  records.find(
    (record) =>
      record.formats.some((entry) => entry.renderable) &&
      record.formats.some((entry) => !entry.renderable),
  ) ?? null;

/**
 * Identifier types the drawer templates into alias links (mirrors
 * app.js's IDENTIFIER_LINKS keys).
 */
const LINKED_IDENTIFIER_TYPES = [
  "isbn",
  "isbn-10",
  "isbn-13",
  "google",
  "amazon",
  "amazon_uk",
  "asin",
  "mobi-asin",
  "goodreads",
];

/** A book carrying at least one alias-mapped identifier. */
export const linkedIdentifierBook =
  records.find((record) =>
    Object.keys(record.identifiers).some((type) =>
      LINKED_IDENTIFIER_TYPES.includes(type),
    ),
  ) ?? null;

/** A book whose identifiers are all unmapped (plain rows). */
export const plainIdentifierBook =
  records.find(
    (record) =>
      Object.keys(record.identifiers).length > 0 &&
      !Object.keys(record.identifiers).some((type) =>
        LINKED_IDENTIFIER_TYPES.includes(type),
      ),
  ) ?? null;

/**
 * A facet dropdown by its aria name — position-independent, because
 * the bar renders active facets first and nth() positions shift as
 * filters come and go.
 * @param {import("@playwright/test").Page} page
 * @param {"Author" | "Series" | "Tag" | "Format" | "Language"} label
 */
export const facetSelect = (page, label) =>
  page.locator(`select.facet[aria-label="Filter by ${label}"]`);

/**
 * Click a link whose card may sit in a content-visibility-skipped
 * region of a long grid: scroll it into view via the native call
 * (Playwright's own scrollIntoViewIfNeeded is a no-op for skipped
 * content on WebKit) and wait for the layout to settle — rendering
 * newly-visible cards shifts the grid (contain-intrinsic-size
 * estimates vs real heights), and a click dispatched into that
 * window lands on a neighboring card. A real user scrolls and the
 * layout settles before their tap.
 * @param {import("@playwright/test").Page} page
 * @param {import("@playwright/test").Locator} locator
 */
export async function settleClick(page, locator) {
  await locator.evaluate((el) => {
    // scrollIntoViewIfNeeded is a WebKit/Chromium API; Firefox
    // ships only the standard method (block: nearest mirrors the
    // ifNeeded semantics).
    if (el.scrollIntoViewIfNeeded) el.scrollIntoViewIfNeeded();
    else el.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  await expect
    .poll(
      async () => {
        const before = await locator.boundingBox();
        await page.waitForTimeout(150);
        const after = await locator.boundingBox();
        return (
          !!before && !!after && before.x === after.x && before.y === after.y
        );
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await locator.click();
}

/**
 * Read a stored progress entry from the page's localStorage.
 * @param {import("@playwright/test").Page} page
 * @param {string} uuid
 */
export async function progressEntry(page, uuid) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, `ebooks-web:progress:${uuid}`);
}

/**
 * The reader-dialog element handle from inside catalog-app's shadow
 * root, with the private state the tests need.
 * @param {import("@playwright/test").Page} page
 */
export function readerState(page) {
  return page.evaluate(() => {
    const dialog =
      document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelector("reader-dialog") ?? null;
    if (!dialog) return null;
    return {
      state: dialog.state,
      fixed: dialog.fixed,
      fallback: dialog.fallback,
      dark: dialog.dark,
      chromeVisible: dialog.chromeVisible,
      coarse: dialog.coarse,
      download: dialog.download,
      location: dialog.location
        ? {
            cfi: dialog.location.cfi,
            fraction: dialog.location.fraction,
            section: dialog.location.section,
          }
        : null,
      zoomMode: dialog.zoomMode,
      layoutMode: dialog.layoutMode,
      fontSize: dialog.fontSize,
      tocSize: dialog.shadowRoot.querySelectorAll(".toc li").length,
      searchGroups: dialog.searchResults.length,
      searchHits: dialog.searchResults.reduce(
        (n, g) => n + g.subitems.length,
        0,
      ),
    };
  });
}

/**
 * Open a book through the catalog UI: search by title, open the
 * drawer, click the Read button for the given format (the drawer
 * lists one button per format; without a format the preference
 * order's first Read button is used).
 * @param {import("@playwright/test").Page} page
 * @param {import("../query.js").BookRecord} record
 * @param {string} [format]
 */
export async function openThroughUi(page, record, format) {
  await page.fill("input.search", record.title);
  await expect(page.locator(".card")).toHaveCount(1, { timeout: 30_000 });
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  const label = format ? `Read ${format}` : "Read";
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: label })
    .first()
    .click();
}

/** Wait for the reader dialog to reach its open state. */
export async function waitForReaderOpen(page) {
  await expect
    .poll(async () => (await readerState(page))?.state, { timeout: 60_000 })
    .toBe("open");
}

/**
 * Wait for the grid to appear after a goto — the CDN module graph
 * plus the db fetch can take several seconds in a fresh context, so
 * initial-load assertions never use the 5 s default.
 * @param {import("@playwright/test").Page} page
 */
export async function gridReady(page) {
  await expect(page.locator(".card").first()).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Shadow-piercing elementFromPoint: the document-level API retargets
 * to shadow hosts (every hit would land on catalog-app), so walk the
 * open shadow roots manually.
 * @param {import("@playwright/test").Page} page
 * @param {number} x
 * @param {number} y
 * @returns {Promise<{cls: string, tag: string, inHeader: boolean}>}
 */
export async function deepHit(page, x, y) {
  return page.evaluate(
    ({ x, y }) => {
      const deep = (el) => {
        for (let i = 0; i < 10 && el?.shadowRoot; i++) {
          const inner = el.shadowRoot.elementFromPoint(x, y);
          if (!inner || inner === el) break;
          el = inner;
        }
        return el;
      };
      const el = deep(document.elementFromPoint(x, y));
      return {
        cls: String(el?.className ?? ""),
        tag: el?.localName ?? "",
        inHeader: !!el?.closest?.(".header"),
      };
    },
    { x, y },
  );
}

/**
 * The width of the first text block inside the reader's blob frame —
 * the rendered measure, as opposed to the frame viewport.
 * @param {import("@playwright/test").Page} page
 */
export async function readerTextWidth(page) {
  const frame = page.frames().find((f) => f.url().startsWith("blob:"));
  if (!frame) return null;
  return frame.evaluate(
    () =>
      document.querySelector("p, h1, h2, h3")?.getBoundingClientRect().width ??
      -1,
  );
}

// An auto fixture, not a beforeEach hook: module-scope hooks attach
// only to the first file that imports the module, so later spec
// files would silently skip them. Auto fixtures run per test for
// every test created from this object, regardless of import order.
export const test = base.extend({
  appFiles: [
    async ({ page }, use) => {
      await routeAppFiles(page);
      await use();
    },
    { auto: true },
  ],
});
export { expect };
