// Theme state: a three-way cycle (auto → light → dark) with distinct
// icons, labels, and data-state attributes on the menu's theme row
// (the menus are the toggle's home — the toolbars carry none); auto
// tracks prefers-color-scheme, explicit states override it, and the
// persisted preference round-trips across reloads. The toast
// announces every change.

import {
  epubHost,
  expect,
  gridReady,
  openThroughUi,
  readerState,
  routeVersioned,
  test,
  waitForReaderOpen,
} from "./helpers.js";

const menuButton = (page) => page.locator("catalog-app .header .more-toggle");
const themeRow = (page) => page.locator("catalog-app .menu .theme-row");
const toast = (page) => page.locator("catalog-app .theme-toast");
const htmlTheme = (page) =>
  page.evaluate(() => document.documentElement.dataset.theme);

const openMenu = async (page) => {
  await menuButton(page).click();
  await expect(themeRow(page)).toBeVisible();
  return themeRow(page);
};

const closeMenu = async (page) => {
  await page.keyboard.press("Escape");
  await expect(page.locator("catalog-app .menu")).toHaveCount(0);
};

const cycleFromMenu = async (page) => {
  const row = await openMenu(page);
  await row.click();
  // A toggle action: the menu auto-closes, the toast announces.
  await expect(page.locator("catalog-app .menu")).toHaveCount(0);
};

test("the theme cycle shows three distinct states and tracks the system", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await gridReady(page);

  // Auto: follows the emulated scheme.
  let row = await openMenu(page);
  await expect(row).toHaveAttribute("data-state", "auto");
  await expect(row).toHaveAttribute("aria-label", "Theme: follow system");
  expect((await row.locator(".theme-icon").innerText()).trim()).toBe("◐");
  expect(await htmlTheme(page)).toBe("light");
  // The scrim closes without a cycle.
  await page
    .locator("catalog-app .menu-scrim")
    .click({ position: { x: 10, y: 300 } });
  await expect(page.locator("catalog-app .menu")).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => htmlTheme(page)).toBe("dark");

  // One click: explicit light overrides the dark emulation.
  await cycleFromMenu(page);
  row = await openMenu(page);
  await expect(row).toHaveAttribute("data-state", "light");
  await expect(row).toHaveAttribute("aria-label", "Theme: light");
  expect((await row.locator(".theme-icon").innerText()).trim()).toBe("☀");
  expect(await htmlTheme(page)).toBe("light");
  await expect(toast(page)).toHaveClass(/show/);
  await expect(toast(page)).toHaveText("Theme: light");
  await closeMenu(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(300);
  expect(await htmlTheme(page)).toBe("light");

  // Two clicks: explicit dark overrides the light emulation.
  await cycleFromMenu(page);
  row = await openMenu(page);
  await expect(row).toHaveAttribute("data-state", "dark");
  expect((await row.locator(".theme-icon").innerText()).trim()).toBe("☾");
  expect(await htmlTheme(page)).toBe("dark");
  await closeMenu(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  expect(await htmlTheme(page)).toBe("dark");

  // Three clicks: back to auto, following the system again.
  await cycleFromMenu(page);
  row = await openMenu(page);
  await expect(row).toHaveAttribute("data-state", "auto");
  await expect.poll(() => htmlTheme(page)).toBe("light");
  await closeMenu(page);

  // The persisted preference round-trips across a reload.
  await cycleFromMenu(page);
  await page.reload();
  await gridReady(page);
  row = await openMenu(page);
  await expect(row).toHaveAttribute("data-state", "light");
  expect(await htmlTheme(page)).toBe("light");
});

test("the browse menu carries the version stamp under versioned serving", async ({
  page,
}) => {
  // The popup target is stubbed so the new-tab navigation stays
  // local to the test.
  await page.route("https://github.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "" }),
  );
  await page.goto("/");
  await gridReady(page);
  // Unversioned serving (the default fixture) hides the stamp.
  await openMenu(page);
  await expect(page.locator("catalog-app .menu .menu-version")).toHaveCount(0);

  // A versioned serve shows it, the deploy shape intact.
  await routeVersioned(page, "49abc12");
  await page.goto("/");
  await gridReady(page);
  await openMenu(page);
  const stamp = page.locator("catalog-app .menu .menu-version");
  await expect(stamp).toContainText("v49abc12");

  // The stamp links the repository root: the exact href, a new
  // tab, noopener — and the click is a navigation away, not a
  // menu action: the menu stays open.
  const link = stamp.locator("a");
  await expect(link).toHaveAttribute(
    "href",
    "https://github.com/mh21/ebooks-web",
  );
  await expect(link).toHaveAttribute("target", "_blank");
  expect(await link.getAttribute("rel")).toContain("noopener");
  const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  expect(popup.url()).toBe("https://github.com/mh21/ebooks-web");
  await expect(page.locator("catalog-app .menu")).toHaveCount(1);
});

test("the reader's theme row mirrors the cycle; t cycles it", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await gridReady(page);
  // A real book (not the fixture): this test has no CSP business.
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);

  // The old visible toggles are gone: neither toolbar carries one.
  await expect(
    page.locator("reader-dialog .desktop-controls button[data-state]"),
  ).toHaveCount(0);
  await expect(
    page.locator("reader-dialog .mobile-controls button[data-state]"),
  ).toHaveCount(0);

  // The sheet's theme row cycles and auto-closes. The chrome is
  // up right after the open, so the toggle is reachable without
  // any wake dance.
  await page.locator("reader-dialog .more-toggle").click();
  const row = page.locator("reader-dialog .sheet .theme-row");
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute("data-state", "auto");
  await expect(row).toHaveAttribute("aria-label", "Theme: follow system");
  expect((await row.locator(".theme-icon").innerText()).trim()).toBe("◐");
  await row.click();
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);
  await expect(toast(page)).toHaveClass(/show/);
  await expect(toast(page)).toHaveText("Theme: light");

  // The row lives in the DOM behind the closed sheet; the t
  // keybind cycles and the row's indicator follows each state.
  await expect(row).toHaveAttribute("data-state", "light");
  expect((await row.locator(".theme-icon").innerText()).trim()).toBe("☀");
  await page.keyboard.press("t");
  await expect(toast(page)).toHaveText("Theme: dark");
  await expect(row).toHaveAttribute("data-state", "dark");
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
  await expect(toast(page)).toHaveText("Theme: follow system");
  await expect(row).toHaveAttribute("data-state", "auto");

  // The catalog menu shows the same stored state.
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  const menuRow = await openMenu(page);
  await expect(menuRow).toHaveAttribute("data-state", "auto");
});
