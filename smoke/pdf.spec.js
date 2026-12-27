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

test("a PDF opens through the foliate adapter with zoom and page footer", async ({
  page,
}) => {
  await page.goto("/");
  await openThroughUi(page, smallestPdf.record, "PDF");
  // state flips to "open" before view.open finishes; wait for the
  // fixed-layout book to actually load.
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  await expect
    .poll(async () => (await readerState(page))?.fallback)
    .toBe(false);

  // The footer is the app-rendered Page N of M from relocate.
  const position = page.locator("reader-dialog .position");
  await expect(position).toHaveText(/Page 1 of \d+/);

  // The page actually paints: canvas ink and a non-empty text layer
  // (a blank render must fail even when the structure looks right).
  const frame = page.frames().find((f) => f.url().startsWith("blob:"));
  expect(frame).toBeTruthy();
  const painted = await frame.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas) return { inked: -1, text: "" };
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let inked = 0;
    for (let p = 0; p < data.length; p += 40) {
      if (data[p] < 240 || data[p + 1] < 240 || data[p + 2] < 240) inked++;
    }
    return {
      inked,
      text: document.querySelector(".textLayer")?.textContent ?? "",
    };
  });
  expect(painted.inked).toBeGreaterThan(0);
  expect(painted.text.length).toBeGreaterThan(0);

  // Typography controls are hidden for fixed layout; zoom controls
  // are wired through the fixed-layout renderer's zoom attribute.
  await expect(
    page.locator("reader-dialog .desktop-controls button", { hasText: "A−" }),
  ).toHaveCount(0);

  // Desktop default: fit-page (the whole two-up spread at once),
  // the P button pressed, the zoom-mode text label gone.
  const fitWidthBtn = page
    .locator("reader-dialog .desktop-controls .control")
    .filter({ hasText: "W" });
  const fitPageBtn = page
    .locator("reader-dialog .desktop-controls .control")
    .filter({ hasText: "P" });
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-page");
  await expect(fitPageBtn).toHaveAttribute("aria-pressed", "true");
  await expect(fitWidthBtn).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("reader-dialog .zoom-value")).toHaveCount(0);

  // Toggling fit modes flips the pressed state.
  await fitWidthBtn.click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-width");
  await expect(fitWidthBtn).toHaveAttribute("aria-pressed", "true");
  await expect(fitPageBtn).toHaveAttribute("aria-pressed", "false");
  await fitPageBtn.click();
  await expect
    .poll(async () => (await readerState(page))?.zoomMode)
    .toBe("fit-page");
  await expect(fitPageBtn).toHaveAttribute("aria-pressed", "true");
  await expect(fitWidthBtn).toHaveAttribute("aria-pressed", "false");

  // A numeric zoom clears both pressed states.
  await page
    .locator("reader-dialog .desktop-controls .control")
    .filter({ hasText: "+" })
    .click();
  await expect.poll(async () => (await readerState(page))?.zoomMode).toBe(1.25);
  await expect(fitWidthBtn).toHaveAttribute("aria-pressed", "false");
  await expect(fitPageBtn).toHaveAttribute("aria-pressed", "false");

  // Page turns advance the footer.
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveText(/Page 2 of \d+/);
});

test("dark theme counter-inverts the PDF page canvases", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("ebooks-web:theme", "dark");
  });
  await page.reload();
  await openThroughUi(page, smallestPdf.record, "PDF");
  await expect.poll(async () => (await readerState(page))?.fixed).toBe(true);
  const frame = page.frames().find((f) => f.url().startsWith("blob:"));
  expect(frame).toBeTruthy();
  await expect
    .poll(async () =>
      frame
        ? await frame.evaluate(
            () =>
              document.querySelector("canvas") &&
              getComputedStyle(document.querySelector("canvas")).filter,
          )
        : null,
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
    const indicator = () =>
      el.shadowRoot?.querySelector(".page-indicator")?.textContent ?? "";
    // Wait for the first paint (not just the page count): concurrent
    // renders would race the canvas otherwise.
    const loaded = await waitFor(
      () => /of \d+/.test(indicator()) && el.painted && !el.error,
    );
    const first = indicator();
    el.next?.();
    await waitFor(() => indicator() !== first && el.painted);
    const second = indicator();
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
  expect(result.first).toMatch(/Page 1 of \d+/);
  expect(result.second).toMatch(/Page 2 of \d+/);
});
