// Theme state: a three-way cycle (auto → light → dark) with distinct
// icons, labels, and data-state attributes on every theme control;
// auto tracks prefers-color-scheme, explicit states override it, and
// the persisted preference round-trips across reloads.

import {
  epubHost,
  expect,
  gridReady,
  openThroughUi,
  routeFixture,
  test,
  waitForReaderOpen,
} from "./helpers.js";

const catalogButton = (page) =>
  page.locator("catalog-app .header .theme").first();
const htmlTheme = (page) =>
  page.evaluate(() => document.documentElement.dataset.theme);

test("the theme cycle shows three distinct states and tracks the system", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await gridReady(page);

  // Auto: follows the emulated scheme.
  await expect(catalogButton(page)).toHaveAttribute("data-state", "auto");
  await expect(catalogButton(page)).toHaveAttribute(
    "aria-label",
    "Theme: follow system",
  );
  expect(await catalogButton(page).innerText()).toBe("◐");
  expect(await htmlTheme(page)).toBe("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => htmlTheme(page)).toBe("dark");

  // One click: explicit light overrides the dark emulation.
  await catalogButton(page).click();
  await expect(catalogButton(page)).toHaveAttribute("data-state", "light");
  await expect(catalogButton(page)).toHaveAttribute(
    "aria-label",
    "Theme: light",
  );
  expect(await catalogButton(page).innerText()).toBe("☀");
  expect(await htmlTheme(page)).toBe("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(300);
  expect(await htmlTheme(page)).toBe("light");

  // Two clicks: explicit dark overrides the light emulation.
  await catalogButton(page).click();
  await expect(catalogButton(page)).toHaveAttribute("data-state", "dark");
  expect(await catalogButton(page).innerText()).toBe("☾");
  expect(await htmlTheme(page)).toBe("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  expect(await htmlTheme(page)).toBe("dark");

  // Three clicks: back to auto, following the system again.
  await catalogButton(page).click();
  await expect(catalogButton(page)).toHaveAttribute("data-state", "auto");
  await expect.poll(() => htmlTheme(page)).toBe("light");

  // The persisted preference round-trips across a reload.
  await catalogButton(page).click();
  await expect(catalogButton(page)).toHaveAttribute("data-state", "light");
  await page.reload();
  await gridReady(page);
  await expect(catalogButton(page)).toHaveAttribute("data-state", "light");
  expect(await htmlTheme(page)).toBe("light");
});

test("the reader's theme control mirrors the cycle; t cycles it", async ({
  page,
}) => {
  test.skip(
    test.info().project.name === "firefox",
    "the epub-test fixture is Chromium-only (see reader.spec.js)",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);

  const readerTheme = page
    .locator("reader-dialog .desktop-controls button[data-state]")
    .first();
  await expect(readerTheme).toHaveAttribute("data-state", "auto");
  await expect(readerTheme).toHaveAttribute(
    "aria-label",
    "Theme: follow system",
  );
  expect(await readerTheme.innerText()).toBe("◐");

  // The t keybind cycles the same states as the button.
  await page.keyboard.press("t");
  await expect(readerTheme).toHaveAttribute("data-state", "light");
  await expect(readerTheme).toHaveAttribute("aria-label", "Theme: light");
  expect(await readerTheme.innerText()).toBe("☀");
  await page.keyboard.press("t");
  await expect(readerTheme).toHaveAttribute("data-state", "dark");
  expect(await readerTheme.innerText()).toBe("☾");
  // The book restyles with the resolved theme.
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.hasAttribute("data-dark"),
      ),
    )
    .toBe(true);
  await page.keyboard.press("t");
  await expect(readerTheme).toHaveAttribute("data-state", "auto");

  // The catalog button shows the same stored state.
  await expect(catalogButton(page)).toHaveAttribute("data-state", "auto");
});
