// Catalog smoke tests: the page boots under the CSP, the db loads,
// the grid count matches, search filters, and the db-error banner
// appears with a working retry.

import {
  deepHit,
  expect,
  gridReady,
  records,
  searchCount,
  test,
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
