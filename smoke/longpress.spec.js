// U31's both-engine pin: a still touch held past 400 ms passes
// through the tap zone to native selection where the engine runs
// it, and the release synthesizes the pressed word where it
// cannot (Firefox commits the gesture target at pointerdown and
// never re-hit-tests; headless Chromium anchors but never
// expands). Chromium drives the real CDP touch pipeline; Firefox
// drives a held pointer press through the same pointer-agnostic
// gesture stack — Firefox cannot inject touch streams. The
// pressed book is a real library EPUB (the epub-test fixture is
// Chromium-only — see reader.spec.js), so the pressed word is
// found dynamically: the first visibly-rendered word of the
// book's first section.

import {
  epubHost,
  expect,
  gridReady,
  openThroughUi,
  readerState,
  test,
  waitForReaderOpen,
} from "./helpers.js";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
});

test("long-press selects the pressed word; taps and drags keep their meanings", async ({
  page,
}) => {
  const isFirefox = test.info().project.name === "firefox";
  // A tap below the hold threshold: the touchscreen API on
  // Chromium, a pointer tap on Firefox (pointer-type agnostic).
  const tapAt = async (x, y) => {
    if (isFirefox) await page.mouse.click(x, y);
    else await page.touchscreen.tap(x, y);
  };

  await page.goto("/");
  await gridReady(page);
  await openThroughUi(page, epubHost.record);
  await waitForReaderOpen(page);
  await page.waitForTimeout(1200);

  // The first visibly-rendered word, with page and frame-local
  // coordinates (frameElement bridges the two spaces). A book's
  // opening section can be a cover with no text — page forward
  // until a section with a visible word renders.
  let frame = /** @type {import("@playwright/test").Frame | null} */ (null);
  let target =
    /** @type {{word: string, pageX: number, pageY: number, localX: number, localY: number} | null} */ (
      null
    );
  const findWord = async () => {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("blob:")) continue;
      const found = await candidate
        .evaluate(() => {
          if (!document.body) return null;
          const walker = document.createTreeWalker(document.body, 4);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            const match = /[\p{L}\p{N}]{3,}/u.exec(node.textContent ?? "");
            if (!match) continue;
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            const r = range.getBoundingClientRect();
            if (
              !r.width ||
              r.bottom < 0 ||
              r.top > innerHeight ||
              r.right < 0 ||
              r.left > innerWidth
            )
              continue;
            const fb = window.frameElement.getBoundingClientRect();
            return {
              word: match[0],
              pageX: fb.x + r.x + r.width / 2,
              pageY: fb.y + r.y + r.height / 2,
              localX: r.x + r.width / 2,
              localY: r.y + r.height / 2,
            };
          }
          return null;
        })
        .catch(() => null);
      if (found) {
        frame = candidate;
        return found;
      }
    }
    return null;
  };
  for (let attempt = 0; attempt < 6 && !target; attempt++) {
    target = await findWord();
    if (!target) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(800);
    }
  }
  expect(target).toBeTruthy();
  expect(frame).toBeTruthy();

  const zoneStates = () =>
    page.evaluate(() =>
      [
        ...document
          .querySelector("catalog-app")
          .shadowRoot.querySelector("reader-dialog")
          .shadowRoot.querySelectorAll(".tapzone"),
      ].map((z) => `${z.className}:${z.style.pointerEvents || "-"}`),
    );
  // The reader-level hit-test at the press point: the zone while it
  // covers the content, the content subtree once it drops out.
  const hitAt = (x, y) =>
    page.evaluate(
      ({ x, y }) => {
        const dialog = document
          .querySelector("catalog-app")
          .shadowRoot.querySelector("reader-dialog");
        const el = dialog.shadowRoot.elementFromPoint(x, y);
        return el ? `${el.tagName.toLowerCase()}.${el.className || ""}` : null;
      },
      { x, y },
    );
  const before = await readerState(page);
  expect(await hitAt(target.pageX, target.pageY)).toContain("tapzone");

  // Long-press: down, hold, no movement. The still press drops the
  // pressed zone out of hit-testing past 400 ms...
  const cdp = isFirefox ? null : await page.context().newCDPSession(page);
  if (isFirefox) {
    await page.mouse.move(target.pageX, target.pageY);
    await page.mouse.down();
  } else {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: target.pageX, y: target.pageY }],
    });
  }
  await page.waitForTimeout(700);
  expect((await zoneStates()).some((z) => z.endsWith(":none"))).toBe(true);

  // ...so the hit-test at the same point descends into the content
  // subtree instead of stopping at the zone — the doorway the
  // browser's native long-press selection walks through.
  const hit = await hitAt(target.pageX, target.pageY);
  expect(hit).not.toContain("tapzone");

  // The press point maps onto the word in the content frame: the
  // caret position the native gesture anchors resolves inside the
  // word's own text node.
  const caret = await frame.evaluate(
    ({ localX, localY }) => {
      const range = document.caretRangeFromPoint(localX, localY);
      return range ? (range.startContainer.textContent ?? null) : null;
    },
    { localX: target.localX, localY: target.localY },
  );
  expect(caret).toContain(target.word);

  // Release.
  if (isFirefox) await page.mouse.up();
  else
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  await page.waitForTimeout(300);

  // The pressed word is selected. Where the engine's native
  // long-press ran (a real Chromium device), the release finds it
  // already selected and keeps it; where it did not (Firefox, whose
  // gesture target commits at pointerdown; headless Chromium, which
  // anchors but never expands), the release synthesizes the word
  // selection at the press point.
  const selected = await frame.evaluate(() => getSelection().toString());
  expect(selected).toContain(target.word);
  expect(selected.length).toBeLessThanOrEqual(target.word.length);

  // The frame is the active selection context — the invariant the
  // fix relies on: Firefox paints touch selections only for the
  // active document, and the first press must establish that state
  // itself (no prior press to inherit it from).
  expect(await frame.evaluate(() => document.hasFocus())).toBe(true);

  // The zone restored and the trailing click was swallowed: no
  // page turn, no chrome toggle.
  expect((await zoneStates()).every((z) => !z.includes(":none"))).toBe(true);
  const after = await readerState(page);
  expect(after?.location?.section?.current).toBe(
    before?.location?.section?.current,
  );
  expect(after?.chromeVisible).toBe(before?.chromeVisible);

  // A second press after a pause — not riding press one's state —
  // selects again: the flip-time clear wipes the stale selection
  // before the hold, and the synthesis re-establishes it focused.
  await page.waitForTimeout(2000);
  const cdp2 = isFirefox ? null : cdp;
  if (isFirefox) {
    await page.mouse.move(target.pageX, target.pageY);
    await page.mouse.down();
  } else {
    await cdp2.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: target.pageX, y: target.pageY }],
    });
  }
  await page.waitForTimeout(700);
  if (isFirefox) await page.mouse.up();
  else
    await cdp2.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  await page.waitForTimeout(300);
  const selectedAgain = await frame.evaluate(() => getSelection().toString());
  expect(selectedAgain).toContain(target.word);
  expect(selectedAgain.length).toBeLessThanOrEqual(target.word.length);

  // A short tap keeps its meaning: the center zone still toggles
  // the chrome.
  await tapAt(195, 400);
  await expect
    .poll(async () => (await readerState(page))?.chromeVisible)
    .toBe(!before?.chromeVisible);
});
