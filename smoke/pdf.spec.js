// PDF-path smoke tests: the foliate adapter renders the smallest
// real PDF with app-wired zoom and the app-rendered page footer, and
// the pdf.js fallback pager renders real pages standalone.

import {
  bookHref,
  gridReady,
  expect,
  openThroughUi,
  readerState,
  smallestPdf,
  test,
} from "./helpers.js";

/**
 * Poll a measurement until its condition holds. CI runners lose
 * fixed-wait races against pdf.js's asynchronous paint (the dialog
 * state flips before the canvas lands), so paint-dependent
 * assertions wait on their own condition, never on elapsed time.
 * The measure returns its value when satisfied, null to retry.
 * @param {() => Promise<unknown>} measure
 * @param {{timeout?: number, interval?: number}} options
 */
const pollFor = async (measure, { timeout = 20_000, interval = 150 } = {}) => {
  const start = Date.now();
  for (;;) {
    const value = await measure();
    if (value) return value;
    if (Date.now() - start > timeout)
      throw new Error("pollFor: condition never met");
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
};

test("a PDF opens on the pager with the page footer and a paint", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  // The one PDF engine: the pager, every mode.
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  await expect.poll(async () => (await readerState(page))?.fallback).toBe(true);
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("single");

  // The position label rides the chrome bottom bar (one bar, one
  // lifecycle - the pager's static duplicate is gone). The top
  // bar carries no position display at all (U49): the bottom bar
  // is the sole one.
  const indicator = page.locator("reader-dialog .toolbar.bottom .position");
  await expect(indicator).toContainText(/Page 1 of \d+/);
  await expect(page.locator("reader-dialog .pct")).toHaveCount(0);

  // The page actually paints (a blank render must fail even when the
  // structure looks right). The paint is asynchronous — the state
  // flips before pdf.js lands the canvas — so the measurement polls
  // its own condition (CI runners lose the fixed-wait race).
  const ink = () =>
    page.evaluate(() => {
      const canvas =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback")
          ?.shadowRoot?.querySelector("canvas") ?? null;
      if (!canvas || !canvas.width) return 0;
      const ctx = canvas.getContext("2d");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let inked = 0;
      for (let p = 0; p < data.length; p += 40) {
        if (data[p] < 240 || data[p + 1] < 240 || data[p + 2] < 240) inked++;
      }
      return inked;
    });
  const painted = await pollFor(async () => {
    const n = await ink();
    return n > 0 ? n : null;
  });
  expect(painted).toBeGreaterThan(0);

  // Typography controls are hidden for fixed layout; the zoom
  // steppers and the layout controls are the toolbar.
  await expect(
    page.locator("reader-dialog .desktop-controls button", { hasText: "A−" }),
  ).toHaveCount(0);
  await expect(
    page.locator('reader-dialog .desktop-controls [aria-label="Spread"]'),
  ).toHaveCount(1);

  // Desktop default: fit-page. The ± steppers are the only zoom
  // control; the rung toast is the sole zoom-level display.
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-page");
  await expect(page.locator("reader-dialog .zoom-value")).toHaveCount(0);
  const toast = page.locator("reader-dialog .zoom-toast");
  await expect(toast).toHaveAttribute("role", "status");

  // One + step lands on fit-width; the toast names the rung.
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Zoom in"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
  await expect(toast).toHaveClass(/show/);
  await expect(toast).toHaveText("fit width");

  // Page turns advance the footer.
  await page.keyboard.press("ArrowRight");
  await expect(indicator).toContainText(/Page 2 of \d+/);
});

test("the zoom ladder walks, clamps, and announces each rung", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);

  const zoomIn = page.locator(
    'reader-dialog .desktop-controls [aria-label="Zoom in"]',
  );
  const zoomOut = page.locator(
    'reader-dialog .desktop-controls [aria-label="Zoom out"]',
  );
  const toast = page.locator("reader-dialog .zoom-toast");
  const rung = async () => (await readerState(page))?.zoomMode;

  // Walk up: each press lands on the next rung, the toast naming it.
  // The toast's class assertions come first: the show class fades
  // shortly after the bump, and the state poll's relayout wait can
  // outlast it (a WebKit-under-load find).
  const up = /** @type {[string | number, string][]} */ ([
    ["fit-width", "fit width"],
    [1.25, "125%"],
    [1.5, "150%"],
    [2, "200%"],
    [3, "300%"],
    [4, "400%"],
  ]);
  for (const [value, label] of up) {
    await zoomIn.click();
    await expect(toast).toHaveClass(/show/);
    await expect(toast).toHaveText(label);
    await expect.poll(rung).toBe(value);
  }
  // Clamped at the top: another + keeps the 400% rung.
  await zoomIn.click();
  await page.waitForTimeout(200);
  expect(await rung()).toBe(4);

  // Walk back down and clamp at fit-page.
  const down = /** @type {[string | number, string][]} */ ([
    [3, "300%"],
    [2, "200%"],
    [1.5, "150%"],
    [1.25, "125%"],
    ["fit-width", "fit width"],
    ["fit-page", "fit page"],
  ]);
  for (const [value, label] of down) {
    await zoomOut.click();
    await expect(toast).toHaveText(label);
    await expect.poll(rung).toBe(value);
  }
  await zoomOut.click();
  await page.waitForTimeout(200);
  expect(await rung()).toBe("fit-page");

  // The toast fades after the announcement.
  await page.waitForTimeout(1600);
  await expect(toast).not.toHaveClass(/show/);

  // Ctrl+scroll steps the ladder one rung per gesture.
  await page.mouse.move(640, 400);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await expect.poll(rung).toBe("fit-width");
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 120);
  await page.keyboard.up("Control");
  await expect.poll(rung).toBe("fit-page");

  // A numeric rung survives a page turn — it re-resolves against the
  // new spread's fit-width scale without changing rungs.
  await zoomIn.click();
  await expect.poll(rung).toBe("fit-width");
  await zoomIn.click();
  await expect.poll(rung).toBe(1.25);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("reader-dialog .position")).toHaveText(/Page 2/);
  expect(await rung()).toBe(1.25);
});

test("dark theme counter-inverts the PDF page canvases", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("ebooks-web:theme", "dark");
  });
  await page.reload();
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  // The pager's canvas mounts asynchronously after the state flips
  // — re-find it inside the poll (CI runners lose the fixed-order
  // race).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const canvas =
          document
            .querySelector("catalog-app")
            ?.shadowRoot?.querySelector("reader-dialog")
            ?.shadowRoot?.querySelector("pdf-fallback")
            ?.shadowRoot?.querySelector("canvas") ?? null;
        return canvas ? getComputedStyle(canvas).filter : null;
      }),
    )
    .toContain("invert");
  // The U14 pattern on a raster: the page AREA carries the theme
  // inversion and the canvas counter-inverts — the net rendering
  // is true-color artwork (one inversion alone color-inverts it).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const wrap =
          document
            .querySelector("catalog-app")
            ?.shadowRoot?.querySelector("reader-dialog")
            ?.shadowRoot?.querySelector("pdf-fallback")
            ?.shadowRoot?.querySelector(".canvas-wrap") ?? null;
        return wrap ? getComputedStyle(wrap).filter : null;
      }),
    )
    .toContain("invert");
});

test("a PDF on a mobile viewport opens fit-width", async ({ page }) => {
  // Mobile portrait shows single pages; fit-width fills the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");

  // The mobile steppers walk the same ladder, with the same toast.
  await page
    .locator("reader-dialog .mobile-controls [aria-label='Zoom in']")
    .click();
  await expect.poll(async () => (await readerState(page))?.zoomMode).toBe(1.25);
  await expect(page.locator("reader-dialog .zoom-toast")).toHaveClass(/show/);
  await expect(page.locator("reader-dialog .zoom-toast")).toHaveText("125%");
  await page
    .locator("reader-dialog .mobile-controls [aria-label='Zoom out']")
    .click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
});

test("the desktop reader's ℹ opens the detail sheet; Escape returns", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);

  // The desktop toolbar carries ℹ; the sheet shows the open book.
  const infoBtn = page.locator("reader-dialog .info-btn");
  await expect(infoBtn).toBeVisible();
  await infoBtn.click();
  await expect(page.locator("reader-dialog .drawer")).toBeVisible();
  await expect(page.locator("reader-dialog .drawer h2")).toHaveText(
    smallestPdf.record.title,
  );

  // Escape closes just the sheet; the reader stays open behind it.
  await page.keyboard.press("Escape");
  await expect(page.locator("reader-dialog .drawer")).toHaveCount(0);
  await expect.poll(async () => (await readerState(page))?.state).toBe("open");
});

test("single mode: one page at a time, fit-width fills the wrap; spread pairs pages", async ({
  page,
}) => {
  const spreadBtn = page.locator(
    'reader-dialog .desktop-controls [aria-label="Spread"]',
  );
  const singleBtn = page.locator(
    'reader-dialog .desktop-controls [aria-label="Pages"]',
  );
  const pagerCanvas = () =>
    page.evaluate(() => {
      const pager =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback") ?? null;
      const wrap = pager?.shadowRoot?.querySelector(".canvas-wrap");
      const canvas = pager?.shadowRoot?.querySelector("canvas");
      return {
        canvasWidth: canvas?.getBoundingClientRect().width ?? 0,
        canvasCount: pager?.shadowRoot?.querySelectorAll("canvas").length ?? 0,
        wrapWidth: wrap
          ? wrap.clientWidth -
            parseFloat(getComputedStyle(wrap).paddingLeft) -
            parseFloat(getComputedStyle(wrap).paddingRight)
          : 0,
        wrapHeight: wrap
          ? wrap.clientHeight -
            parseFloat(getComputedStyle(wrap).paddingTop) -
            parseFloat(getComputedStyle(wrap).paddingBottom)
          : 0,
        dx: wrap ? wrap.scrollWidth - wrap.clientWidth : -1,
        dy: wrap ? wrap.scrollHeight - wrap.clientHeight : -1,
      };
    });
  const section = async () =>
    (await readerState(page))?.location?.section?.current;

  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  // The single-page default: exactly one canvas per page. The pager
  // reports its first page when the load completes — paging before
  // that no-ops (pageCount is still 0).
  await expect.poll(async () => (await pagerCanvas()).canvasCount).toBe(1);
  await expect.poll(section).toBe(0);
  await expect(singleBtn).toHaveAttribute("aria-pressed", "true");

  // Page turns advance one page at a time — still a single page.
  await page.keyboard.press("ArrowRight");
  await expect.poll(section).toBe(1);
  await expect.poll(async () => (await pagerCanvas()).canvasCount).toBe(1);

  // fit-width fills the wrap with the single page (one + step from
  // the fit-page default). The pdf.js re-render is asynchronous —
  // the zoomMode poll passes on the state — so the width
  // measurement polls its own condition.
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Zoom in"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
  const filled = await pollFor(async () => {
    const m = await pagerCanvas();
    return m.canvasWidth > m.wrapWidth - 8 ? m : null;
  });
  expect(filled.canvasWidth).toBeGreaterThan(filled.wrapWidth - 8);
  expect(filled.canvasWidth).toBeLessThanOrEqual(filled.wrapWidth + 2);

  // Zoom steppers apply in single mode too.
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Zoom in"]')
    .click();
  await expect.poll(async () => (await readerState(page))?.zoomMode).toBe(1.25);

  // Spread mode pairs adjacent pages: the cover alone, then 2–3 —
  // and the footer reports the pair. The position carries over
  // (page 2 lives in the pair's spread).
  await spreadBtn.click();
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("spread");
  await expect(spreadBtn).toHaveAttribute("aria-pressed", "true");
  await expect(singleBtn).toHaveAttribute("aria-pressed", "false");
  await expect.poll(section).toBe(1);
  await expect.poll(async () => (await pagerCanvas()).canvasCount).toBe(2);
  // U45: the pair butts edge-to-edge at the spine — the left page's
  // right edge equals the right page's left edge — at any zoom.
  const pair = await pollFor(async () => {
    const m = await page.evaluate(() => {
      const wrap =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback")
          ?.shadowRoot?.querySelector(".spread-wrap") ?? null;
      const canvases = wrap?.querySelectorAll("canvas") ?? [];
      const rects = [...canvases].map((c) => c.getBoundingClientRect());
      if (rects.length !== 2) return null;
      return { gap: rects[1].left - rects[0].right };
    });
    return m && m.gap === 0 ? m : null;
  });
  expect(pair.gap).toBe(0);
  await expect(
    page.locator("reader-dialog .toolbar.bottom .position"),
  ).toContainText(/2–3 of \d+/);

  // Spread-boundary paging steps whole spreads (a third spread only
  // exists when the book has more pages than the cover plus pair).
  const total = (await readerState(page))?.location?.section?.total ?? 0;
  if (total > 3) {
    await page.keyboard.press("ArrowRight");
    await expect.poll(section).toBe(3);
    await expect.poll(async () => (await pagerCanvas()).canvasCount).toBe(2);
  }

  // fit rungs are defined per arrangement: fit-page shows the whole
  // spread at once (no scrollable delta on either axis).
  for (let i = 0; i < 3; i++)
    await page
      .locator('reader-dialog .desktop-controls [aria-label="Zoom out"]')
      .click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-page");
  const fit = await pollFor(async () => {
    const m = await pagerCanvas();
    return m.dx === 0 && m.dy === 0 ? m : null;
  });
  expect(fit.dx).toBe(0);
  expect(fit.dy).toBe(0);
});

test("continuous mode scrolls through lazily-painted pages", async ({
  page,
}) => {
  const probe = () =>
    page.evaluate(() => {
      const el = document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelector("reader-dialog")
        ?.shadowRoot?.querySelector("pdf-fallback");
      const wrap = el?.shadowRoot?.querySelector(".scroll-wrap");
      const slot = el?.shadowRoot?.querySelector(".page-slot");
      return {
        slots: el?.shadowRoot?.querySelectorAll(".page-slot").length ?? 0,
        painted:
          el?.shadowRoot?.querySelectorAll(".page-slot canvas").length ?? 0,
        pageCount: el?.pageCount ?? 0,
        wrapWidth: wrap?.clientWidth ?? 0,
        wrapScrollWidth: wrap?.scrollWidth ?? 0,
        slotWidth: slot?.getBoundingClientRect().width ?? 0,
        indicator:
          document
            .querySelector("catalog-app")
            ?.shadowRoot?.querySelector("reader-dialog")
            ?.shadowRoot?.querySelector(".toolbar.bottom .position")
            ?.textContent ?? "",
      };
    });

  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);

  // Wake the auto-hiding chrome before toolbar interactions that
  // follow long waits (the fallback init exceeds the hide delay).
  const wake = () => page.mouse.move(640, 300);

  await page
    .locator('reader-dialog .desktop-controls [aria-label="Continuous"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("continuous");
  await expect.poll(async () => (await readerState(page))?.fallback).toBe(true);
  await expect(
    page.locator('reader-dialog .desktop-controls [aria-label="Continuous"]'),
  ).toHaveAttribute("aria-pressed", "true");

  // The column lays out every page.
  await expect.poll(async () => (await probe()).pageCount).toBeGreaterThan(0);
  await expect
    .poll(async () => (await probe()).slots)
    .toBe((await probe()).pageCount);
  expect((await probe()).pageCount).toBeGreaterThanOrEqual(3);

  // U58: at the fit-page rung the scrollport fits the pages
  // exactly — the horizontal scrollable delta is zero (the fit
  // math measures the wrap's content box; the slots floor).
  const fitPage = await pollFor(async () => {
    const p = await probe();
    return p.slotWidth > 0 ? p : null;
  });
  expect(fitPage.wrapScrollWidth).toBe(fitPage.wrapWidth);

  // fit-width makes tall pages, so the lazy window cannot cover the
  // whole column: pages paint on approach, not up front (one +
  // step from the fit-page default lands on the fit-width rung).
  await wake();
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Zoom in"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
  // The lazy paint is asynchronous (the zoomMode poll passes on
  // the state) — the measurement polls its own condition; CI
  // runners lose fixed-wait races.
  const initial = await pollFor(async () => {
    const p = await probe();
    return p.painted > 0 ? p : null;
  });
  expect(initial.painted).toBeLessThan(initial.slots);
  // The fit-width rung keeps the zero-delta invariant too.
  expect(initial.wrapScrollWidth).toBe(initial.wrapWidth);

  // Page through with the keyboard: each press scrolls one page,
  // and canvases paint as pages enter the lazy window (a page
  // jumped over would never enter it — stepping is how both the
  // keyboard pager and a reader move).
  const last = (await probe()).pageCount;
  expect(last).toBeGreaterThanOrEqual(3);
  for (let n = 1; n < last; n++) {
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(async () => (await probe()).indicator)
      .toContain(`Page ${n + 1} of`);
    await expect
      .poll(async () => (await probe()).painted)
      .toBeGreaterThanOrEqual(n + 1);
  }
  expect((await probe()).painted).toBe((await probe()).slots);
  expect((await probe()).painted).toBeGreaterThanOrEqual(3);
  // The bottom bar is the sole position display (U49): its label
  // reports the fallback's page all the way to the end.
  await expect
    .poll(async () => (await probe()).indicator)
    .toContain(`Page ${last} of ${last}`);

  // Search works in continuous mode through the fallback's own text
  // layer; a hit jumps the column back to its page.
  await page.locator("reader-dialog .search-btn").click();
  await page.locator("reader-dialog .search-panel input").fill("the");
  await expect
    .poll(
      async () => page.locator("reader-dialog .search-panel .group").count(),
      {
        timeout: 20000,
      },
    )
    .toBeGreaterThan(0);
  const groups = page.locator("reader-dialog .search-panel .group");
  const first = groups.first();
  const targetPage = Number(
    (await first.locator(".group-label").innerText()).match(
      /Page (\d+)/,
    )?.[1] ?? 1,
  );
  await first.locator(".hit").first().click();
  await expect
    .poll(async () =>
      Number((await probe()).indicator.match(/Page (\d+)/)?.[1] ?? 0),
    )
    .toBe(targetPage);
  await page.keyboard.press("Escape");

  // Zoom applies in continuous mode: the numeric zoom relayouts the
  // column (fit-width filled the wrap; 1.25× the PDF's natural size
  // is narrower) and the visible page repaints.
  const fitWidthSlot = (await probe()).slotWidth;
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Zoom in"]')
    .click();
  await expect.poll(async () => (await readerState(page))?.zoomMode).toBe(1.25);
  const zoomed = await probe();
  expect(zoomed.slotWidth).toBeGreaterThan(100);
  expect(zoomed.slotWidth).not.toBe(fitWidthSlot);
  await expect.poll(async () => (await probe()).painted).toBeGreaterThan(0);

  // U35: zoomed past fit-width, the WHOLE horizontal range is
  // reachable — the wrap's safe-center column keeps the start edge
  // scrollable (plain center leaves the left border unreachable by
  // construction). Wheel-scroll both directions through the
  // browser's native pipeline and assert the exact clamps.
  const wrapProbe = () =>
    page.evaluate(() => {
      const el = document
        .querySelector("catalog-app")
        ?.shadowRoot?.querySelector("reader-dialog")
        ?.shadowRoot?.querySelector("pdf-fallback");
      const wrap = el?.shadowRoot?.querySelector(".scroll-wrap");
      const slot = el?.shadowRoot?.querySelector(".page-slot");
      if (!wrap) return null;
      const wr = wrap.getBoundingClientRect();
      const sr = slot?.getBoundingClientRect();
      return {
        left: wrap.scrollLeft,
        max: wrap.scrollWidth - wrap.clientWidth,
        slotLeft: sr ? sr.left - wr.left : null,
      };
    });
  await page.mouse.move(640, 300);
  await page.mouse.wheel(-100000, 0);
  await page.waitForTimeout(300);
  const atStart = await wrapProbe();
  expect(atStart.max).toBeGreaterThan(0);
  expect(atStart.left).toBe(0);
  // At the start edge the slot's left edge is inside the wrap —
  // no unreachable negative offset.
  expect(atStart.slotLeft).toBeGreaterThanOrEqual(-1);
  await page.mouse.wheel(100000, 0);
  await page.waitForTimeout(300);
  const atMax = await wrapProbe();
  expect(atMax.left).toBe(atMax.max);
  await page.mouse.wheel(-100000, 0);
  await page.waitForTimeout(300);
  expect((await wrapProbe()).left).toBe(0);
});

test("the reader locks the page scroll; fit rungs leave no scroll delta", async ({
  page,
}) => {
  const dims = () =>
    page.evaluate(() => {
      const wrap =
        document
          .querySelector("catalog-app")
          ?.shadowRoot?.querySelector("reader-dialog")
          ?.shadowRoot?.querySelector("pdf-fallback")
          ?.shadowRoot?.querySelector(".canvas-wrap") ?? null;
      return wrap
        ? {
            dx: wrap.scrollWidth - wrap.clientWidth,
            dy: wrap.scrollHeight - wrap.clientHeight,
          }
        : null;
    });
  const docOverflow = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).overflow);

  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);

  // The modal locks the page behind it: no chained scroll, no
  // phantom scrollbar.
  await expect.poll(docOverflow).toBe("clip");

  // Continuous → single: the column unmounts and the fresh canvas
  // wrap carries no scrollable residue at the fit-page default.
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Continuous"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("continuous");
  await page.evaluate(() => {
    const wrap = document
      .querySelector("catalog-app")
      ?.shadowRoot?.querySelector("reader-dialog")
      ?.shadowRoot?.querySelector("pdf-fallback")
      ?.shadowRoot?.querySelector(".scroll-wrap");
    if (wrap) wrap.scrollTop = wrap.scrollHeight;
  });
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Pages"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.layoutMode)
    .toBe("single");
  await expect.poll(async () => (await dims())?.dy).toBe(0);
  expect((await dims())?.dx).toBe(0);

  // fit-width: the page height overflows by design (real pan); the
  // horizontal axis stays exact. The repaint is asynchronous —
  // poll for the overflow.
  await page
    .locator('reader-dialog .desktop-controls [aria-label="Zoom in"]')
    .click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
  await expect.poll(async () => (await dims())?.dx).toBe(0);
  await expect.poll(async () => (await dims())?.dy).toBeGreaterThan(0);

  // Closing restores the page.
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await readerState(page))?.state ?? "closed")
    .toBe("closed");
  await expect.poll(docOverflow).toBe("visible");
});

test("the pdf.js fallback pager renders a real PDF", async ({ page }) => {
  await page.goto("/");
  await gridReady(page);
  // Mount the fallback component directly with the smallest real
  // PDF: it must load the vendored pdf.js, paint a canvas, and page.
  const result = await page.evaluate(async (href) => {
    const response = await fetch(href);
    const file = new File([await response.blob()], "book.pdf");
    const el = document.createElement("pdf-fallback");
    el.file = file;
    document.body.append(el);
    const waitFor = async (predicate, timeout = 20000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (predicate()) return true;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return false;
    };
    // Wait for the first paint: concurrent renders would race the
    // canvas otherwise. The static position bar is deleted (U43) -
    // the page state is the element's own.
    const loaded = await waitFor(() => el.painted && !el.error);
    const first = el.page;
    el.next?.();
    await waitFor(() => el.page !== first && el.painted);
    const second = el.page;
    el.setZoom?.("fit-page");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const canvas = el.shadowRoot?.querySelector("canvas");
    const painted = !!canvas && canvas.width > 0 && canvas.height > 0;
    let inked = -1;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      inked = 0;
      for (let p = 0; p < data.length; p += 40) {
        if (data[p] < 240 || data[p + 1] < 240 || data[p + 2] < 240) inked++;
      }
    }
    el.remove();
    return { loaded, first, second, painted, inked, error: el.error };
  }, bookHref(smallestPdf));
  expect(result.error).toBeNull();
  expect(result.loaded).toBe(true);
  expect(result.painted).toBe(true);
  expect(result.inked).toBeGreaterThan(0);
  expect(result.first).toBe(1);
  expect(result.second).toBe(2);
});
