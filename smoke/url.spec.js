// URL-driven navigation state: query, facets, and sort serialize
// into the query string; #book/<uuid> and #read/<uuid> address the
// drawer and reader; the back button closes them; popstate and page
// load restore the view.

import {
  conjunctiveAuthor,
  epubHost,
  expect,
  gridReady,
  readerState,
  records,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test("catalog state round-trips through the URL", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  // Two facets plus a search (the author's own surname, so the
  // combination is non-empty) plus a non-default sort.
  const surname = conjunctiveAuthor.name.split(" ").pop();
  await page.fill("input.search", surname);
  await page
    .locator("select.facet")
    .nth(0)
    .selectOption(conjunctiveAuthor.name);
  const oneFormat = [...conjunctiveAuthor.formats].sort()[0];
  await page.locator("select.facet").nth(3).selectOption(oneFormat);
  await page.locator("select.sort").selectOption("rating");
  await page.waitForTimeout(400);
  const url = new URL(page.url());
  expect(url.searchParams.get("q")).toBe(surname);
  expect(url.searchParams.get("author")).toBe(conjunctiveAuthor.name);
  expect(url.searchParams.get("format")).toBe(oneFormat);
  expect(url.searchParams.get("sort")).toBe("rating");
  const countBefore = await page.locator(".card").count();
  expect(countBefore).toBeGreaterThan(0);

  // Reload: the URL restores the identical view.
  await page.reload();
  await gridReady(page);
  await expect(page.locator(".card")).toHaveCount(countBefore);
  expect(await page.locator("input.search").inputValue()).toBe(surname);
  const urlAfter = new URL(page.url());
  expect(urlAfter.searchParams.get("author")).toBe(conjunctiveAuthor.name);
  expect(urlAfter.searchParams.get("format")).toBe(oneFormat);
  expect(urlAfter.searchParams.get("sort")).toBe("rating");
});

test("a crafted URL restores the view directly", async ({ page }) => {
  const params = new URLSearchParams({
    author: conjunctiveAuthor.name,
    sort: "date",
  });
  await page.goto(`/?${params.toString()}`);
  await gridReady(page);
  const expected = records.filter((record) =>
    record.authors.includes(conjunctiveAuthor.name),
  ).length;
  await expect(page.locator(".card")).toHaveCount(expected);
  expect(await page.locator("select.sort").inputValue()).toBe("date");
  expect(await page.locator("input.search").inputValue()).toBe("");
  const url = new URL(page.url());
  expect(url.searchParams.get("author")).toBe(conjunctiveAuthor.name);
});

test("the hash addresses the drawer and reader; back closes them", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);
  // A deep link opens the reader (resuming from the stored position
  // via the normal open flow).
  await page.goto(`/#read/${epubHost.record.uuid}`);
  await waitForReaderOpen(page);
  await expect
    .poll(async () => page.url())
    .toContain(`#read/${epubHost.record.uuid}`);
  await page.goBack();
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");

  // A card click pushes #book/<uuid>; the back button closes the
  // drawer and restores the hashless catalog.
  await page.locator(".card").first().click();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect.poll(async () => page.url()).toMatch(/#book\//);
  await page.goBack();
  await expect(page.locator(".drawer")).toHaveCount(0);
  await expect.poll(async () => page.url()).not.toMatch(/#/);

  // The drawer's Read button pushes #read/<uuid>; back returns to
  // the drawer, and back again returns to the catalog.
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);
  await expect.poll(async () => page.url()).toMatch(/#read\/[\w-]+$/);
  await page.goBack();
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  await expect(page.locator(".drawer")).toBeVisible();
  await page.goBack();
  await expect(page.locator(".drawer")).toHaveCount(0);
});
