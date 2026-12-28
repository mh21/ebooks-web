// The example-library audit: every manifest book, every format,
// every cover, opened through the real app against the built
// example library. Skips against any other library (the real
// library does not carry the manifest shelf). A blank file can
// never ship: renderable formats must paint and show their own
// title text, TXTs must carry the Project Gutenberg header, and
// covers must parse as real images.
//
// make example-audit runs this spec against example/; it also runs
// within make smoke when the library under test is the example,
// and CI runs it as an explicit step.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BASE,
  expect,
  gridReady,
  records,
  test,
  waitForReaderOpen,
} from "./helpers.js";

const manifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../scripts/example_manifest.json", import.meta.url)),
    "utf-8",
  ),
);

const isExampleLibrary = manifest.books.every((book) =>
  records.some((record) => record.title === book.title),
);
test.skip(!isExampleLibrary, "not the example library");

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

const titleNeedle = (title) => {
  const base = title.replace(/\s*\(.*$/, "").toLowerCase();
  return base.split(/\s+/).slice(0, 4).join(" ");
};

for (const book of manifest.books) {
  test(`audit: ${book.title}`, async ({ page }) => {
    await page.goto("/");
    await gridReady(page);
    const path = `${book.author_sort}/${book.title} (${book.pg_id})`;
    const urlPath = encodePath(path);
    const name = `${book.title} - ${book.authors.join(" & ")}`;
    const needle = titleNeedle(book.title);

    // Cover: a real image (or the coverless path).
    if (book.has_cover === false) {
      const response = await page.request.get(`${BASE}/${urlPath}/cover.jpg`);
      expect(response.status()).toBe(404);
      await page.fill("input.search", book.title);
      await expect(page.locator(".card .nocover")).toHaveCount(1);
    } else {
      const response = await page.request.get(`${BASE}/${urlPath}/cover.jpg`);
      expect(response.status()).toBe(200);
      const body = await response.body();
      expect(body.length).toBeGreaterThan(1000);
      expect(
        (body[0] === 0xff && body[1] === 0xd8) || // JPEG
          (body[0] === 0x89 && body[1] === 0x50), // PNG
      ).toBe(true);
    }

    // TXT formats: the served file is non-trivial and carries the
    // Project Gutenberg header.
    for (const fmt of book.formats) {
      if (fmt !== "txt") continue;
      const response = await page.request.get(
        `${BASE}/${urlPath}/${encodeURIComponent(name)}.txt`,
      );
      expect(response.status()).toBe(200);
      const text = await response.text();
      expect(text.length).toBeGreaterThan(10000);
      expect(text.slice(0, 200).toLowerCase()).toContain(
        "the project gutenberg ebook of",
      );
    }

    // Renderable formats: open through the reader and assert the
    // page actually renders — painted canvas and the book's own
    // title in its first sections. Blank renders fail here even
    // when the structure (page counts, canvas dimensions) looks
    // right.
    const uuid = records.find((record) => record.title === book.title)?.uuid;
    for (const fmt of book.formats) {
      if (fmt !== "epub" && fmt !== "pdf") continue;
      // A fresh open per format: the previous pass's stored position
      // would otherwise resume this one mid-book (cross-format CFI
      // resume maps the section index, skipping the title page).
      if (uuid) {
        await page.evaluate(
          (key) => localStorage.removeItem(key),
          `ebooks-web:progress:${uuid}`,
        );
      }
      await page.fill("input.search", book.title);
      await page.locator(".card", { hasText: book.title }).first().click();
      const problems = [];
      const onConsole = (message) => {
        if (
          message.type() === "error" &&
          !message.text().includes("allow-scripts and allow-same-origin")
        )
          problems.push(message.text().slice(0, 160));
      };
      page.on("console", onConsole);
      try {
        await page
          .locator(".drawer .formats button")
          .filter({ hasText: `Read ${fmt.toUpperCase()}` })
          .first()
          .click();
        await waitForReaderOpen(page);
        await page.waitForTimeout(800);

        // The paginator swaps its section iframes asynchronously —
        // probe every live blob frame; detached frames are skipped
        // and the next pass re-queries. PDFs ride the pager: probe
        // its canvas ink directly (canvas rasters carry no DOM text
        // — the ink check is the render assertion).
        const readFrames = async () => {
          if (fmt === "pdf") {
            const inked = await page
              .evaluate(() => {
                const canvas =
                  document
                    .querySelector("catalog-app")
                    ?.shadowRoot?.querySelector("reader-dialog")
                    ?.shadowRoot?.querySelector("pdf-fallback")
                    ?.shadowRoot?.querySelector("canvas") ?? null;
                if (!canvas || !canvas.width) return -1;
                const ctx = canvas.getContext("2d");
                const data = ctx.getImageData(
                  0,
                  0,
                  canvas.width,
                  canvas.height,
                ).data;
                let inked = 0;
                for (let p = 0; p < data.length; p += 40) {
                  if (data[p] < 240 || data[p + 1] < 240 || data[p + 2] < 240)
                    inked++;
                }
                return inked;
              })
              .catch(() => -1);
            return [{ inked, text: "", textLayer: "", canvas: true }];
          }
          const contents = [];
          for (const frame of page.frames()) {
            if (!frame.url().startsWith("blob:")) continue;
            try {
              contents.push(
                await frame.evaluate(() => ({
                  inked: (() => {
                    const canvas = document.querySelector("canvas");
                    if (!canvas) return -1;
                    const ctx = canvas.getContext("2d");
                    const data = ctx.getImageData(
                      0,
                      0,
                      canvas.width,
                      canvas.height,
                    ).data;
                    let inked = 0;
                    for (let p = 0; p < data.length; p += 40) {
                      if (
                        data[p] < 240 ||
                        data[p + 1] < 240 ||
                        data[p + 2] < 240
                      )
                        inked++;
                    }
                    return inked;
                  })(),
                  text: (document.body?.textContent ?? "").toLowerCase(),
                  textLayer: (
                    document.querySelector(".textLayer")?.textContent ?? ""
                  ).toLowerCase(),
                })),
              );
            } catch {
              /* frame detached mid-probe */
            }
          }
          return contents;
        };

        // The book's own title appears in the first sections (some
        // PG epubs open on a cover image first — page forward a few
        // times looking for it). PDFs are canvas rasters: the ink
        // assertion stands in for the title needle.
        let found = false;
        for (let turn = 0; turn < 5 && !found; turn++) {
          const contents = await readFrames();
          expect(contents.length).toBeGreaterThan(0);
          for (const content of contents) {
            if (content.canvas) {
              expect(content.inked).toBeGreaterThan(0);
            } else {
              expect(
                content.text.length + content.textLayer.length,
              ).toBeGreaterThan(0);
            }
            if (fmt === "pdf" && !content.canvas)
              expect(content.inked).toBeGreaterThan(0);
          }
          if (fmt === "pdf") {
            found = contents.some((content) => content.inked > 0);
          } else {
            found = contents.some((content) => content.text.includes(needle));
          }
          if (!found) {
            await page.keyboard.press("ArrowRight");
            await page.waitForTimeout(700);
          }
        }
        if (fmt !== "pdf") {
          expect(found, `title ${JSON.stringify(needle)} not rendered`).toBe(
            true,
          );
        } else {
          expect(found, "the pdf page never painted").toBe(true);
        }
        expect(
          problems.filter((p) => p.includes("Content Security Policy")),
          "no CSP violations during the open",
        ).toEqual([]);
      } finally {
        page.off("console", onConsole);
        await page.keyboard.press("Escape");
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                document
                  .querySelector("catalog-app")
                  ?.shadowRoot?.querySelector("reader-dialog")?.state ??
                "closed",
            ),
          )
          .toBe("closed");
      }
    }
  });
}
