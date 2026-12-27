// Catalog smoke tests: the page boots under the CSP, the db loads,
// the grid count matches, search filters, and the db-error banner
// appears with a working retry.

import { expect, records, searchCount, test } from "./helpers.js";

test("boots under the CSP with no violations", async ({ page }) => {
  const problems = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(String(error)));
  await page.goto("/");
  await expect(page.locator(".card").first()).toBeVisible();
  expect(problems.filter((text) => !text.includes("sandbox"))).toEqual([]);
});

test("db loads and the grid shows every book", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".card")).toHaveCount(records.length, {
    timeout: 30_000,
  });
});

test("search filters the grid", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".card").first()).toBeVisible();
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
  await expect(page.locator(".card").first()).toBeVisible();
});
