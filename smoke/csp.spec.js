// CSP smoke test: the scripted epub-test book's inline script must
// not execute inside the reader's blob iframe (the inherited meta
// CSP is the EPUB script jail). The fixture is Chromium-only: its
// pathological inline-handler attributes wedge the pinned foliate's
// section round-trip in Firefox (see reader.spec.js).
test.skip(
  ({ browserName }) => browserName === "firefox",
  "the epub-test fixture is Chromium-only",
);

import {
  epubHost,
  expect,
  openThroughUi,
  routeFixture,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test("the scripted epub-test book does not execute its script", async ({
  page,
}) => {
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  await routeFixture(page, epubHost);
  await page.goto("/");
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);

  // The book's section renders in a same-origin blob iframe, which
  // the suite can reach directly — no closed-shadow piercing needed.
  // WebKit's fixture init churns the section frame in and out of
  // existence while the CSP refusals land; the generous timeout
  // rides the churn (the initial-load lesson).
  await expect
    .poll(
      () => page.frames().filter((f) => f.url().startsWith("blob:")).length,
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const contentFrame = page
    .frames()
    .find((frame) => frame.url().startsWith("blob:"));
  expect(contentFrame).toBeTruthy();

  // The CSP refused the inline script (the wording varies by
  // engine: Chromium "Executing inline script violates…", Firefox
  // names "inline script", WebKit says "Refused to execute a
  // script … script-src directive" — any CSP refusal naming a
  // script is the same event).
  await expect
    .poll(
      () =>
        consoleErrors.filter(
          (text) =>
            text.includes("script") && text.includes("Content Security Policy"),
        ).length,
    )
    .toBeGreaterThan(0);

  // And the script's effect never landed: the marker div keeps its
  // original text.
  await expect(contentFrame.locator("#inline-js")).toHaveText("N/A");

  // Positive control: the reader really did open the fixture — the
  // toolbar shows the book's host title.
  await expect(page.locator("reader-dialog .toolbar.top .title")).toHaveText(
    epubHost.record.title,
  );
});
