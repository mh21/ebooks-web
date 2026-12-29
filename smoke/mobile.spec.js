// Mobile-viewport smoke passes: tap zones, safe areas, the
// collapsed chrome, and the live-pass redesign (ℹ sheet, TOC below
// the bar, the scrub bar, ⋮ auto-close semantics).

import {
  deepHit,
  epubHost,
  expect,
  gridReady,
  openThroughUi,
  readerState,
  readerTextWidth,
  routeFixture,
  routeVersioned,
  smallestPdf,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("mobile viewport: tap zones, safe areas, and the collapsed chrome", async ({
  page,
}) => {
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);

  // The viewport meta carries viewport-fit=cover, the safe-area
  // requirement (insets resolve to 0 without device emulation).
  const viewportMeta = await page.evaluate(
    () => document.querySelector('meta[name="viewport"]')?.content,
  );
  expect(viewportMeta).toContain("viewport-fit=cover");

  // The detail drawer is a full-width bottom sheet on this viewport,
  // overlaying the content below the header.
  await page.fill("input.search", epubHost.record.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  const drawer = page.locator(".drawer");
  await expect(drawer).toBeVisible();
  expect((await drawer.boundingBox())?.width).toBe(390);
  const drawerHit = await deepHit(page, 195, 300);
  expect(drawerHit.cls).toContain("scrim");

  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);

  // Tap zones exist; all three are active on this pointer type —
  // the sides page, the center is a symmetric chrome toggle.
  expect((await readerState(page))?.coarse).toBe(true);
  await expect(page.locator('[data-tapzone="left"]')).toHaveAttribute(
    "data-active",
  );
  await expect(page.locator('[data-tapzone="right"]')).toHaveAttribute(
    "data-active",
  );
  await expect(page.locator('[data-tapzone="center"]')).toHaveAttribute(
    "data-active",
  );

  // After idle, the chrome auto-hides and the center zone arms.
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(false);
  await expect(page.locator('[data-tapzone="center"]')).toHaveAttribute(
    "data-active",
  );

  // A right-zone tap turns the page (the CFI moves) without
  // touching the chrome: it is still hidden right after the tap.
  const cfiBefore = (await readerState(page))?.location?.cfi;
  await page.locator('[data-tapzone="right"]').tap();
  await expect
    .poll(async () => (await readerState(page))?.location?.cfi)
    .not.toBe(cfiBefore);
  expect((await readerState(page))?.chromeVisible).toBe(false);

  // A center tap brings the chrome back.
  await page.locator('[data-tapzone="center"]').tap();
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(true);

  // The mobile top bar: ✕, ℹ, the promoted steppers, theme,
  // fullscreen, and ⋮ all share a vertical center (the title paints
  // nothing on this viewport), fit the narrowest viewport without
  // wrapping or clipping, and the desktop-only TOC/search buttons
  // stay hidden — they live in the ⋮ sheet.
  const bar = await page.evaluate(() => {
    const dialog = document
      .querySelector("catalog-app")
      ?.shadowRoot?.querySelector("reader-dialog");
    const root = dialog.shadowRoot;
    const toolbar = root.querySelector(".toolbar.top");
    const center = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rect = range.getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    const visible = [...toolbar.querySelectorAll("button")].filter(
      (button) => button.getClientRects().length > 0,
    );
    return {
      labels: visible.map((button) => button.textContent.trim()),
      centers: visible.map(center),
      fits: visible.every((button) => {
        const rect = button.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= window.innerWidth;
      }),
      noOverflow: toolbar.scrollWidth <= toolbar.clientWidth + 1,
      tocDisplay: getComputedStyle(root.querySelector(".toc-btn")).display,
      searchDisplay: getComputedStyle(root.querySelector(".search-btn"))
        .display,
    };
  });
  expect(bar.tocDisplay).toBe("none");
  expect(bar.searchDisplay).toBe("none");
  // The theme toggle lives in the ⋮ menu now — the bar carries
  // the steppers and fullscreen only.
  expect(bar.labels).toEqual(["✕", "ℹ", "A−", "A+", "⛶", "⋮"]);
  const [minCenter, maxCenter] = [
    Math.min(...bar.centers),
    Math.max(...bar.centers),
  ];
  expect(maxCenter - minCenter).toBeLessThanOrEqual(4);
  expect(bar.fits).toBe(true);
  expect(bar.noOverflow).toBe(true);

  // The bottom bar is the full-width scrub bar: ≥44 px target, no
  // page arrows, and both flows fill the narrow viewport (the
  // px-computed measure, never a rem-parse artifact).
  await expect(page.locator("reader-dialog .toolbar.bottom")).toHaveCount(0);
  const scrubbar = page.locator("reader-dialog .scrubbar");
  await expect(scrubbar).toBeVisible();
  expect((await scrubbar.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const paginatedWidth = await readerTextWidth(page);
  expect(paginatedWidth ?? 0).toBeGreaterThanOrEqual(390 * 0.6);

  // The ⋮ sheet carries TOC, search, flow, and columns — the
  // steppers, theme, and fullscreen live in the bar now, and the
  // version stamp stays hidden under unversioned serving.
  await page.locator("reader-dialog .more-toggle").click();
  await expect(
    page.locator("reader-dialog .sheet.open button", { hasText: "TOC" }),
  ).toBeVisible();
  await expect(
    page.locator("reader-dialog .sheet.open button", { hasText: "Cols" }),
  ).toBeVisible();
  await expect(
    page.locator("reader-dialog .sheet.open button", { hasText: "A+" }),
  ).toHaveCount(0);
  await expect(page.locator("reader-dialog .sheet-version")).toHaveCount(0);
  const desktopControls = page.locator("reader-dialog .desktop-controls");
  expect(
    await desktopControls.evaluate((el) => getComputedStyle(el).display),
  ).toBe("none");

  // Every sheet item auto-closes; the arrangement's Continuous
  // segment switches flows and the measure stays sane in both.
  await page
    .locator("reader-dialog .sheet.open .segmented [aria-label='Continuous']")
    .click();
  await page.waitForTimeout(1200);
  const scrolledWidth = await readerTextWidth(page);
  expect(scrolledWidth ?? 0).toBeGreaterThanOrEqual(390 * 0.6);
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);

  // Symmetric toggle: with the chrome up (show it if the idle timer
  // already fired), a center tap hides it immediately — well under
  // the auto-hide delay — and one more tap brings it back.
  if (!(await readerState(page))?.chromeVisible) {
    await page.locator('[data-tapzone="center"]').tap();
    await expect
      .poll(async () => (await readerState(page))?.chromeVisible)
      .toBe(true);
  }
  await page.locator('[data-tapzone="center"]').tap();
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible, {
      timeout: 1500,
    })
    .toBe(false);
  await page.locator('[data-tapzone="center"]').tap();
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(true);
});

test("every reader panel closes on its scrim, chrome untouched", async ({
  page,
}) => {
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);
  await page.fill("input.search", epubHost.record.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);

  const chromeUp = async () => {
    await expect
      .poll(async () => (await readerState(page))?.chromeVisible)
      .toBe(true);
    await expect
      .poll(async () => (await readerState(page))?.state)
      .toBe("open");
  };

  // TOC: opened via the sheet, dismissed by its scrim; the bar stays
  // hittable throughout (a stepper tap lands while the TOC is open).
  await page.locator("reader-dialog .more-toggle").click();
  await page
    .locator("reader-dialog .sheet.open .control")
    .filter({ hasText: "TOC" })
    .click();
  await expect(page.locator("reader-dialog .toc.open")).toBeVisible();
  await page
    .locator("reader-dialog .mobile-controls [aria-label='Decrease text size']")
    .click();
  await expect
    .poll(async () => (await readerState(page))?.fontSize)
    .toBeLessThan(100);
  await page.locator("reader-dialog .panel-scrim").tap({
    position: { x: 320, y: 400 },
  });
  await expect(page.locator("reader-dialog .toc.open")).toHaveCount(0);
  await chromeUp();

  // Search panel: same pattern.
  await page.locator("reader-dialog .more-toggle").click();
  await page
    .locator("reader-dialog .sheet.open .control")
    .filter({ hasText: "Search" })
    .click();
  await expect(page.locator("reader-dialog .search-panel.open")).toBeVisible();
  await page.locator("reader-dialog .panel-scrim").tap({
    position: { x: 60, y: 400 },
  });
  await expect(page.locator("reader-dialog .search-panel.open")).toHaveCount(0);
  await chromeUp();

  // ℹ detail sheet: its drawer scrim closes it, the reader and the
  // chrome untouched.
  await page.locator("reader-dialog .info-btn").click();
  await expect(page.locator("reader-dialog .drawer")).toBeVisible();
  await page
    .locator("reader-dialog .scrim")
    .tap({ position: { x: 195, y: 120 } });
  await expect(page.locator("reader-dialog .drawer")).toHaveCount(0);
  await chromeUp();
});

test("dark theme counter-inverts book media; light theme leaves it untouched", async ({
  page,
}) => {
  await routeFixture(page, epubHost);
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("ebooks-web:theme", "dark");
  });
  await page.reload();
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await expect.poll(async () => (await readerState(page))?.dark).toBe(true);

  const frame = () => page.frames().find((f) => f.url().startsWith("blob:"));
  await expect
    .poll(async () =>
      frame()
        ? await frame().evaluate(
            () => getComputedStyle(document.querySelector("img")).filter,
          )
        : null,
    )
    .toContain("invert");
  const bgFilter = await frame().evaluate(
    () =>
      getComputedStyle(document.querySelector('[style*="background-image"]'))
        .filter,
  );
  expect(bgFilter).toContain("invert");

  // Light theme: no filters anywhere in the book content. The
  // reload keeps the #read hash, so the reader reopens itself.
  await page.evaluate(() => {
    localStorage.setItem("ebooks-web:theme", "light");
  });
  await page.reload();
  await waitForReaderOpen(page);
  await expect.poll(async () => (await readerState(page))?.dark).toBe(false);
  await expect
    .poll(async () =>
      frame()
        ? await frame().evaluate(
            () => getComputedStyle(document.querySelector("img")).filter,
          )
        : null,
    )
    .toBe("none");
  const bgFilterLight = await frame().evaluate(
    () =>
      getComputedStyle(document.querySelector('[style*="background-image"]'))
        .filter,
  );
  expect(bgFilterLight).toBe("none");
});

test("a versioned script stamps the ⋮ sheet with its version", async ({
  page,
}) => {
  await page.route("https://github.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "" }),
  );
  await routeVersioned(page, "deadbeef");
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);
  await page.fill("input.search", epubHost.record.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);
  await page.locator("reader-dialog .more-toggle").click();
  const stamp = page.locator("reader-dialog .sheet-version");
  await expect(stamp).toHaveText("vdeadbeef");

  // The stamp links the repository root in a new tab; the click
  // leaves the sheet open — a navigation away, not a menu action.
  const link = stamp.locator("a");
  await expect(link).toHaveAttribute(
    "href",
    "https://github.com/mh21/ebooks-web",
  );
  await expect(link).toHaveAttribute("target", "_blank");
  expect(await link.getAttribute("rel")).toContain("noopener");
  const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  expect(popup.url()).toBe("https://github.com/mh21/ebooks-web");
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(1);
});

test("mobile chrome: ℹ detail sheet, TOC below the bar, scrub, sheet semantics", async ({
  page,
}) => {
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);
  await page.fill("input.search", epubHost.record.title);
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);
  const closeBox = await page
    .locator("reader-dialog [aria-label='Close reader']")
    .boundingBox();

  // ℹ opens the detail sheet over the reader: the drawer shows the
  // book, and the shadow-pierced hit at the reader bar is the
  // drawer's scrim. Escape closes just the sheet.
  await page.locator("reader-dialog .info-btn").click();
  await expect(page.locator("reader-dialog .drawer")).toBeVisible();
  await expect(page.locator("reader-dialog .drawer h2")).toHaveText(
    epubHost.record.title,
  );
  const detailHit = await deepHit(
    page,
    closeBox.x + closeBox.width / 2,
    closeBox.y + closeBox.height / 2,
  );
  expect(detailHit.cls).toContain("scrim");
  await page.keyboard.press("Escape");
  await expect(page.locator("reader-dialog .drawer")).toHaveCount(0);
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");

  // The TOC slide-in starts below the top bar: the shadow-pierced
  // hit at the bar's ✕ is the bar (not the TOC), and ✕ stays
  // clickable while the TOC is open.
  await page.locator("reader-dialog .more-toggle").click();
  await page
    .locator("reader-dialog .sheet.open .control")
    .filter({ hasText: "TOC" })
    .click();
  await expect(page.locator("reader-dialog .toc.open")).toBeVisible();
  const tocHit = await deepHit(
    page,
    closeBox.x + closeBox.width / 2,
    closeBox.y + closeBox.height / 2,
  );
  expect(tocHit.cls).not.toContain("toc");
  await page.locator("reader-dialog [aria-label='Close reader']").click();
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  await expect(page.locator("reader-dialog .toc.open")).toHaveCount(0);

  // Reopen for the scrub-bar and sheet-semantics checks.
  await expect(page.locator(".card")).toHaveCount(1);
  await page.locator(".card").first().click();
  await page
    .locator(".drawer .formats button")
    .filter({ hasText: "Read" })
    .first()
    .click();
  await waitForReaderOpen(page);

  // Drag-to-scrub: setting the slider moves the position.
  await page.locator("reader-dialog .scrubber").fill("0.75");
  await expect
    .poll(async () => (await readerState(page))?.location?.fraction ?? -1)
    .toBeGreaterThanOrEqual(0.4);

  // The promoted bar controls are hittable without opening the
  // sheet: the stepper adjusts the font size. The theme lives in
  // the ⋮ menu now: two row taps land on the dark theme
  // (auto → light → dark from a fresh context), each tap
  // auto-closing the sheet.
  await page
    .locator("reader-dialog .mobile-controls [aria-label='Increase text size']")
    .click();
  await expect
    .poll(async () => (await readerState(page))?.fontSize)
    .toBeGreaterThan(100);
  const themeRow = page.locator("reader-dialog .sheet .theme-row");
  for (let i = 0; i < 2; i++) {
    await page.locator("reader-dialog .more-toggle").tap();
    await expect(themeRow).toBeVisible();
    await themeRow.tap();
    await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);
  }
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

  // ⋮ semantics: every sheet item auto-closes (columns cycles and
  // closes), and tapping outside the sheet dismisses it without
  // touching the reader.
  await page.locator("reader-dialog .more-toggle").click();
  await expect(page.locator("reader-dialog .sheet.open")).toBeVisible();
  await page
    .locator("reader-dialog .sheet.open .control")
    .filter({ hasText: "Cols" })
    .click();
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);
  await page.locator("reader-dialog .more-toggle").click();
  await expect(page.locator("reader-dialog .sheet.open")).toBeVisible();
  await page
    .locator("reader-dialog .panel-scrim")
    .tap({ position: { x: 195, y: 400 } });
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(true);
});

test("mobile PDF: the ⋮ sheet's arrangement pair, TOC, and search in continuous mode", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await waitForReaderOpen(page);
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);

  // The sheet shows TOC, search, and the arrangement pair
  // (Pages | Continuous — Spread stays a desktop offering); the
  // reflowable-only entries stay hidden.
  const openSheet = async () => {
    await page.locator("reader-dialog .more-toggle").click();
    await expect(page.locator("reader-dialog .sheet.open")).toBeVisible();
    return page.locator("reader-dialog .sheet.open");
  };
  const sheet = await openSheet();
  await expect(sheet.locator(".control", { hasText: "TOC" })).toHaveCount(1);
  await expect(sheet.locator(".control", { hasText: "Search" })).toHaveCount(1);
  const pair = sheet.locator(".segmented");
  await expect(pair.locator("[aria-label='Pages']")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(pair.locator("[aria-label='Continuous']")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(pair.locator("[aria-label='Spread']")).toHaveCount(0);
  await expect(sheet.locator(".control", { hasText: "Cols:" })).toHaveCount(0);

  // Flip to Continuous: the mode changes and the sheet auto-closes
  // like every sheet action; the zones are gone (native
  // scrolling).
  await pair.locator("[aria-label='Continuous']").click();
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("continuous");
  await expect.poll(async () => (await readerState(page))?.fallback).toBe(true);
  await expect(page.locator("reader-dialog [data-tapzone]")).toHaveCount(0);

  // Reopened, the sheet reflects the mode — and TOC and search are
  // still there (the entries no longer vanish in continuous mode).
  const sheet2 = await openSheet();
  const pair2 = sheet2.locator(".segmented");
  await expect(pair2.locator("[aria-label='Continuous']")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(pair2.locator("[aria-label='Pages']")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(sheet2.locator(".control", { hasText: "TOC" })).toHaveCount(1);
  await expect(sheet2.locator(".control", { hasText: "Search" })).toHaveCount(
    1,
  );
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(1);
  await page.locator("reader-dialog .panel-scrim").tap({
    position: { x: 195, y: 400 },
  });
  await expect(page.locator("reader-dialog .sheet.open")).toHaveCount(0);

  // Search in continuous mode: the fallback's text layer finds the
  // query and a hit jumps the column.
  const indicator = page.locator("reader-dialog .scrubbar .position.compact");
  await expect(indicator).toContainText(/1\/\d+/);
  const openSearch = async () => {
    const s = await openSheet();
    await s.locator(".control", { hasText: "Search" }).click();
    await expect(
      page.locator("reader-dialog .search-panel.open"),
    ).toBeVisible();
  };
  await openSearch();
  await page.locator("reader-dialog .search-panel input").fill("the");
  await expect
    .poll(
      async () => page.locator("reader-dialog .search-panel .group").count(),
      { timeout: 20000 },
    )
    .toBeGreaterThan(0);
  const groups = page.locator("reader-dialog .search-panel .group");
  const lastGroup = groups.nth((await groups.count()) - 1);
  const lastLabel = (
    await lastGroup.locator(".group-label").innerText()
  ).trim();
  const targetPage = Number(lastLabel.match(/Page (\d+)/)?.[1] ?? 1);
  await lastGroup.locator(".hit").first().click();
  await expect
    .poll(async () =>
      Number((await indicator.innerText()).match(/(\d+)\/\d+/)?.[1] ?? 0),
    )
    .toBe(targetPage);

  // TOC in continuous mode opens (the corpus PDF has no outline, so
  // the panel carries its empty state).
  await page.keyboard.press("Escape");
  const sheet3 = await openSheet();
  await sheet3.locator(".control", { hasText: "TOC" }).click();
  await expect(page.locator("reader-dialog .toc.open")).toBeVisible();
  await page.keyboard.press("Escape");

  // The scrub bar renders in continuous mode and scrubs the column.
  const total = Number((await indicator.innerText()).split("/")[1]?.trim());
  await page.locator("reader-dialog .scrubber").fill("0.9");
  await expect
    .poll(async () => (await indicator.innerText()).trim())
    .toContain(`${Math.ceil(0.9 * total)}/${total}`);

  // Scrolling walks the pages.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      const wrap = document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelector("reader-dialog")
        ?.shadowRoot?.querySelector("pdf-fallback")
        ?.shadowRoot?.querySelector(".scroll-wrap");
      wrap?.scrollBy({ top: wrap.clientHeight });
    });
    await page.waitForTimeout(500);
  }
  await expect
    .poll(async () =>
      Number((await indicator.innerText()).match(/(\d+)\/\d+/)?.[1] ?? 0),
    )
    .toBeGreaterThanOrEqual(3);

  // A tap on the content toggles the chrome (the zones' replacement).
  const chromeBefore = (await readerState(page))?.chromeVisible;
  await page.touchscreen.tap(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(!chromeBefore);
  await page.touchscreen.tap(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(chromeBefore);

  // Back to paginated: the Pages segment flips back (single pages
  // on the one pager), the zones return and page again. The
  // continuous walk ended at the book's last page — scrub home
  // first so the tap has somewhere to go.
  const sheet4 = await openSheet();
  await sheet4.locator(".segmented [aria-label='Pages']").click();
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("single");
  await expect(page.locator("reader-dialog [data-tapzone]")).toHaveCount(3);
  await page.locator("reader-dialog .scrubber").fill("0.05");
  await expect
    .poll(async () => (await readerState(page))?.location?.section?.current)
    .toBe(0);
  await page.touchscreen.tap(330, 400);
  await expect
    .poll(async () => (await readerState(page))?.location?.section?.current)
    .toBeGreaterThan(0);
});

test("the reflowable sheet carries TOC, search, and the arrangement pair", async ({
  page,
}) => {
  await routeFixture(page, epubHost);
  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.locator("reader-dialog .more-toggle").click();
  const sheet = page.locator("reader-dialog .sheet.open");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".control", { hasText: "TOC" })).toHaveCount(1);
  await expect(sheet.locator(".control", { hasText: "Search" })).toHaveCount(1);
  // The arrangement pair (Spread is fixed-only) with Pages
  // pressed for a paginated open, plus the EPUB-only Cols.
  const pair = sheet.locator(".segmented");
  await expect(pair.locator("[aria-label='Pages']")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(pair.locator("[aria-label='Spread']")).toHaveCount(0);
  await expect(sheet.locator(".control", { hasText: "Cols:" })).toHaveCount(1);
});

test("the mobile browse bar never wraps: home, search, sort in the menu, ⋮", async ({
  page,
}) => {
  await page.goto("/");
  await gridReady(page);

  // Geometry: one row — every header item sits fully inside the
  // viewport, the header never wraps (a single row's height), and
  // nothing overflows horizontally. The search keeps its
  // flexible width (it fills the space the fixed items leave).
  const geometry = await page.evaluate(() => {
    const root = document.querySelector("catalog-app").shadowRoot;
    const header = root.querySelector(".header");
    const boxes = [...header.querySelectorAll(":scope > *")]
      .filter((el) => !el.classList.contains("menu"))
      .map((el) => el.getBoundingClientRect());
    return {
      headerHeight: header.getBoundingClientRect().height,
      withinViewport: boxes.every(
        (r) => r.left >= 0 && r.right <= window.innerWidth,
      ),
      searchRight: root.querySelector(".search").getBoundingClientRect().right,
      noOverflow: header.scrollWidth <= header.clientWidth + 1,
    };
  });
  expect(geometry.headerHeight).toBeLessThan(70);
  expect(geometry.withinViewport).toBe(true);
  expect(geometry.noOverflow).toBe(true);
  expect(geometry.searchRight).toBeGreaterThan(200);

  // The sort lives in the menu at this width (measured: with the
  // sort in the bar, home+search+sort+⋮ overflows below ~390 px).
  await expect(page.locator("catalog-app .header select.sort")).toHaveCount(0);
  const menu = page.locator("catalog-app .menu");
  await expect(menu).toHaveCount(0);
  await page.locator("catalog-app .header .more-toggle").click();
  await expect(menu.locator("select.sort")).toBeVisible();
  await expect(menu.locator(".theme-row")).toBeVisible();
  await menu.locator("select.sort").selectOption("title");
  await expect(page.locator("catalog-app .menu")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("sort")).toBe("title");

  // Wide viewports carry the sort in the bar and keep it out of
  // the menu; the menu's choice followed it there.
  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(page.locator("catalog-app .header select.sort")).toHaveCount(1);
  await expect(page.locator("catalog-app .header select.sort")).toHaveValue(
    "title",
  );
  await page.locator("catalog-app .header .more-toggle").click();
  await expect(menu.locator("select.sort")).toHaveCount(0);
});

test("PDF pinch steps the zoom ladder; the native viewport never zooms", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await waitForReaderOpen(page);
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  // Mobile default rung: fit-width.
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
  const zoomMode = async () => (await readerState(page))?.zoomMode;
  const viewportScale = () =>
    page.evaluate(() => /** @type {VisualViewport} */ (visualViewport).scale);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const toast = page.locator("reader-dialog .zoom-toast");
  expect(await viewportScale()).toBe(1);

  // Hysteresis: a wobble inside the band commits nothing.
  // Finger a moves, finger b stays at 250: span 100 → 110 → 100,
  // each inside the ±20% band.
  await touch("touchStart", [
    { x: 150, y: 400 },
    { x: 250, y: 400 },
  ]);
  await touch("touchMove", [
    { x: 160, y: 400 },
    { x: 250, y: 400 },
  ]);
  await touch("touchMove", [
    { x: 150, y: 400 },
    { x: 250, y: 400 },
  ]);
  await page.waitForTimeout(300);
  expect(await zoomMode()).toBe("fit-width");

  // A decisive spread commits one rung; the toast announces it
  // like every other ladder driver. The band re-anchors, so a
  // second crossing in the same gesture walks one more rung —
  // never a jump. (One moving point per CDP event: each listed
  // point delivers its own pointermove, so both-points moves can
  // cross the band twice per event — a real pinch interleaves
  // the same per-pointer events.)
  await touch("touchMove", [
    { x: 130, y: 400 },
    { x: 250, y: 400 },
  ]);
  await expect.poll(zoomMode).toBe(1.25);
  await expect(toast).toHaveText("125%");
  await touch("touchMove", [
    { x: 106, y: 400 },
    { x: 250, y: 400 },
  ]);
  await expect.poll(zoomMode).toBe(1.5);
  await touch("touchEnd", []);
  expect(await viewportScale()).toBe(1);

  // A pinch-in walks back down, one rung per band.
  await touch("touchStart", [
    { x: 150, y: 400 },
    { x: 250, y: 400 },
  ]);
  await touch("touchMove", [
    { x: 170, y: 400 },
    { x: 250, y: 400 },
  ]);
  await expect.poll(zoomMode).toBe(1.25);
  await expect(toast).toHaveText("125%");
  await touch("touchEnd", []);
  expect(await viewportScale()).toBe(1);

  // One finger still pans: the gesture machinery is untouched by
  // the pinch path.
  await touch("touchStart", [{ x: 300, y: 400 }]);
  await touch("touchMove", [{ x: 250, y: 400 }]);
  await touch("touchEnd", []);
  await page.waitForTimeout(200);
  const wrapScroll = () =>
    page.evaluate(() => {
      const wrap =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback")
          ?.shadowRoot?.querySelector(".canvas-wrap") ?? null;
      return { left: wrap?.scrollLeft ?? -1, top: wrap?.scrollTop ?? -1 };
    });
  const panned = await wrapScroll();
  expect(Math.abs(panned.left) + Math.abs(panned.top)).toBeGreaterThan(10);

  // Continuous mode: the native scroll keeps both axes, the
  // pinch still drives the ladder, and the native viewport zoom
  // still never acts.
  const chromeOn = async () =>
    (await readerState(page))?.chromeVisible ?? false;
  if (!(await chromeOn())) {
    await page.touchscreen.tap(195, 400);
    await expect.poll(chromeOn).toBe(true);
  }
  await page.locator("reader-dialog .more-toggle").click();
  const sheet = page.locator("reader-dialog .sheet.open");
  await expect(sheet).toBeVisible();
  await sheet.locator(".segmented [aria-label='Continuous']").click();
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("continuous");
  await expect.poll(async () => (await readerState(page))?.zoomMode).toBe(1.25);
  await touch("touchStart", [
    { x: 150, y: 400 },
    { x: 250, y: 400 },
  ]);
  await touch("touchMove", [
    { x: 130, y: 400 },
    { x: 250, y: 400 },
  ]);
  await expect.poll(zoomMode).toBe(1.5);
  await touch("touchEnd", []);
  expect(await viewportScale()).toBe(1);

  // The steppers still step the ladder.
  if (!(await chromeOn())) {
    await page.touchscreen.tap(195, 400);
    await expect.poll(chromeOn).toBe(true);
  }
  await page
    .locator("reader-dialog .mobile-controls [aria-label='Zoom out']")
    .click();
  await expect.poll(zoomMode).toBe(1.25);
});

test("mobile PDF: drag pans the zoomed page; taps stay taps", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await waitForReaderOpen(page);
  const scroll = () =>
    page.evaluate(() => {
      const wrap =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback")
          ?.shadowRoot?.querySelector(".canvas-wrap") ?? null;
      return {
        left: wrap?.scrollLeft ?? -1,
        top: wrap?.scrollTop ?? -1,
      };
    });

  // Zoom past fit: the 2x rung overflows both axes (three +
  // steps from the fit-width mobile default). The stepper clicks
  // keep the chrome visible the way a user does — a center-zone
  // tap shows it when the auto-hide has hidden it (mousemove
  // wake is deliberately inert on coarse pointers: touch
  // synthesizes mousemove, so only taps show chrome).
  const chromeOn = async () =>
    (await readerState(page))?.chromeVisible ?? false;
  const ensureChrome = async () => {
    if (!(await chromeOn())) {
      await page.touchscreen.tap(195, 400);
      await expect.poll(chromeOn).toBe(true);
    }
  };
  const zoomStepper = async (label, times) => {
    for (let i = 0; i < times; i++) {
      await ensureChrome();
      await page
        .locator(`reader-dialog .mobile-controls [aria-label='${label}']`)
        .click();
    }
  };
  await zoomStepper("Zoom in", 3);
  await expect.poll(async () => (await readerState(page))?.zoomMode).toBe(2);
  // The zoom state flips before the canvas relayout lands; the
  // drag needs the overflow actually present or it pans a
  // not-yet-scrollable wrap (the condition-polling lesson).
  const overflow = () =>
    page.evaluate(() => {
      const wrap =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback")
          ?.shadowRoot?.querySelector(".canvas-wrap") ?? null;
      return {
        dx: wrap ? wrap.scrollWidth - wrap.clientWidth : -1,
        dy: wrap ? wrap.scrollHeight - wrap.clientHeight : -1,
      };
    });
  await expect.poll(async () => (await overflow()).dx).toBeGreaterThan(20);
  await expect.poll(async () => (await overflow()).dy).toBeGreaterThan(20);

  // A drag from a zone pans both axes.
  await page.mouse.move(300, 500);
  await page.mouse.down();
  await page.mouse.move(200, 380, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const panned = await scroll();
  expect(panned.left).toBeGreaterThan(10);
  expect(panned.top).toBeGreaterThan(10);

  // A REAL touch drag (the CDP pipeline — the only driveable
  // reproduction of Chromium's compositor claim, which cancels
  // pointer events mid-gesture without touch-action: none) pans
  // both axes too. Firefox has no CDP; its pointer delivery needs
  // no defense. The scroll is centered first: the preceding
  // mouse-drag's fling can already sit at an axis clamp (the real
  // corpus's PDF reaches the vertical max inside the settle
  // window), and a clamped axis cannot move further.
  if (test.info().project.name !== "firefox") {
    const centerScroll = () =>
      page.evaluate(() => {
        const wrap =
          document
            .querySelector("catalog-app")
            ?.shadowRoot?.querySelector("reader-dialog")
            ?.shadowRoot?.querySelector("pdf-fallback")
            ?.shadowRoot?.querySelector(".canvas-wrap") ?? null;
        if (!wrap) return;
        wrap.scrollLeft = (wrap.scrollWidth - wrap.clientWidth) / 2;
        wrap.scrollTop = (wrap.scrollHeight - wrap.clientHeight) / 2;
      });
    const touchDrag = async (x0, y0, dx, dy) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: x0, y: y0 }],
      });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x0 + dx * step, y: y0 + dy * step }],
        });
        await page.waitForTimeout(30);
      }
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await page.waitForTimeout(600);
    };
    await centerScroll();
    const beforeTouch = await scroll();
    await touchDrag(300, 500, -15, -10);
    const touchPanned = await scroll();
    expect(touchPanned.left).toBeGreaterThan(beforeTouch.left);
    expect(touchPanned.top).toBeGreaterThan(beforeTouch.top);
    // Back to the start edge: the pan's native clamps allow the
    // LEFT border to stay reachable (the opposite drag direction).
    await centerScroll();
    const backBefore = await scroll();
    await touchDrag(100, 500, 15, 10);
    const backAfter = await scroll();
    expect(backAfter.left).toBeLessThan(backBefore.left);
  }

  // Clamped: dragging far past the edge stops at the content bound,
  // and a second far drag cannot exceed it.
  const dragFar = async () => {
    await page.mouse.move(300, 500);
    await page.mouse.down();
    await page.mouse.move(2900, 2900, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(900);
  };
  await dragFar();
  const atEnd = await scroll();
  await dragFar();
  const clamped = await scroll();
  expect(clamped.left).toBe(atEnd.left);
  expect(clamped.top).toBe(atEnd.top);

  // A below-threshold touch on the center zone still toggles chrome.
  const chromeBefore = (await readerState(page))?.chromeVisible;
  await page.touchscreen.tap(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(!chromeBefore);
  await page.touchscreen.tap(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(chromeBefore);

  // At the fit-page rung nothing overflows: a drag moves nothing...
  await zoomStepper("Zoom out", 5);
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-page");
  await page.waitForTimeout(300);
  const before = await scroll();
  await page.mouse.move(300, 500);
  await page.mouse.down();
  await page.mouse.move(210, 390, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const after = await scroll();
  expect(after.left).toBe(before.left);
  expect(after.top).toBe(before.top);

  // ...and a tap still pages.
  const section = (await readerState(page))?.location?.section?.current ?? 0;
  await page.touchscreen.tap(330, 400);
  await expect
    .poll(async () => (await readerState(page))?.location?.section?.current)
    .toBeGreaterThan(section);
});

test("one bottom bar: the chrome bar carries the position (U43)", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await waitForReaderOpen(page);
  // The consolidation's static position bar is deleted outright:
  // the pager renders no bottom bar of its own.
  await expect(page.locator("reader-dialog pdf-fallback .pager")).toHaveCount(
    0,
  );
  // Chrome shown: exactly one bottom bar - the scrub bar - with the
  // position label inside it.
  const bar = page.locator("reader-dialog .scrubbar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".position.compact")).toContainText(/1\/\d+/);
  // Chrome hidden: no bottom bar exists in the viewport at all.
  await page.touchscreen.tap(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(false);
  await expect(bar).toBeHidden();
  // Tap shows it again - the same bar, the same place.
  await page.touchscreen.tap(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(true);
  await expect(bar).toBeVisible();
  await expect(bar.locator(".position.compact")).toContainText(/1\/\d+/);
});
