# ebooks-web

[![CI](https://github.com/mh21/ebooks-web/actions/workflows/ci.yml/badge.svg)](https://github.com/mh21/ebooks-web/actions/workflows/ci.yml)

**[Try the live demo →](https://mh21.github.io/ebooks-web/)**

|                                                                                                   |                                                                                               |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| ![Desktop browsing: continue-reading strip and cover grid](docs/screenshots/desktop-browsing.png) | ![Desktop reading: toolbar and in-book search](docs/screenshots/desktop-reading.png)          |
| ![Mobile browsing: the book detail sheet](docs/screenshots/mobile-browsing.png)                   | ![Mobile reading: artwork stays true-color in dark mode](docs/screenshots/mobile-reading.png) |

_Top row, desktop: the continue-reading strip with progress bars
over the date-added grid; the reader with its auto-hiding toolbar
and live in-book search. Bottom row, mobile: the book detail
sheet with formats and metadata; dark-mode reading where text
inverts and artwork keeps its true colors._

A static, build-free web catalog for a Calibre library with an
embedded in-browser reader. The deployed artifact is three files —
`index.html`, `app.js`, `query.js` — copied into the library root;
all libraries load from CDN pins. The page fetches the library's
`metadata.db` in the browser via sql.js (SQLite WebAssembly), builds
the catalog client-side, and renders books with foliate-js.

## Layout

| Path                | Role                                                            | Deployed |
| ------------------- | --------------------------------------------------------------- | -------- |
| `index.html`        | Markup, CSP meta as first element of `<head>`, no inline script | yes      |
| `app.js`            | Lit application: catalog, drawer, reader dialog                 | yes      |
| `query.js`          | Pure db → records extraction + blurb sanitizer                  | yes      |
| `foliate-view.d.ts` | Ambient typing of `<foliate-view>` at the pinned commit         | no       |
| `cdn-modules.d.ts`  | Ambient typing of the CDN lit import                            | no       |
| `tests/`            | Node test suite (linkedom and sql.js as dev tooling)            | no       |
| `smoke/`            | Playwright suite + the committed epub-test fixture              | no       |

## Development

```sh
make setup      # npm install + copy the live metadata.db into tests/ (gitignored)
                #   + install the Playwright chromium build
make test       # node --test, discovering tests/test-*.js
make coverage   # node --test --experimental-test-coverage over the node-tested code
make check      # tsc -p jsconfig.json --noEmit --checkJs over the deployed files
make lint       # eslint . (flat config)
make fmt        # prettier --write . (defaults)
make fmt-check  # prettier --check . — clean when formatting is current
make smoke      # playwright test — serves the library, see below
make example    # build the example library into example/ (gitignored)
make screenshots  # regenerate docs/screenshots/ against the example library
make deploy     # cp index.html, app.js, query.js into the library root (LIBRARY)
make check-library  # calibre Check Library headlessly, read-only (see Deploy)
```

Node ≥ 20 is required for the dev tooling (`node --test`).

## Demo

A live instance runs at
[the GitHub Pages deployment](https://mh21.github.io/ebooks-web/) —
the full application against a small example library built from
public-domain Project Gutenberg books. No book content is committed:
the committed manifest describes the shelf, and CI fetches the books
at deploy time, reusing the previous deployment as its download
cache so Project Gutenberg only ever sees the diff of the shelf.

### Environment

The dev tooling needs `EBOOKS_LIBRARY` pointing at the Calibre
library — every target that touches it (setup, smoke, deploy,
check-library) fails with a pointer to this section when the
variable is missing. Two ways to provide it:

- direnv: `cp .envrc.example .envrc`, adjust the path, allow direnv
  for the repo (`.envrc` is gitignored).
- plain export: `export EBOOKS_LIBRARY=/path/to/library` in your
  shell profile or per command (`EBOOKS_LIBRARY=… make smoke`).

`EBOOKS_PORT` (default 8931) overrides the smoke server's port for
concurrent runs.

### Coverage

`make coverage` uses Node's built-in test coverage (no extra
dependency) over the node-tested deployed code — query.js. As of
2026-12-27 at the wave-3 head it reports query.js at ~94% lines,
~89% branches, ~95% functions; the only uncovered range is
`loadDb` (the browser-glue fetch/sql.js path that node tests cannot
reach by design). The numbers drift with the code — run the target
for current values. app.js runs only in the browser: its coverage
is the Playwright suite's concern and stays out of scope for this
target.

### Type checking

Types live in JSDoc and are checked by TypeScript without emitting
anything — the deployed files stay plain ES modules. `make check`
runs the compiler over `app.js` and `query.js` with `strict` and
`checkJs`. Two ambient declarations bridge the CDN imports:

- `cdn-modules.d.ts` maps the `lit@3.3.3/+esm` URL to the matching
  npm package; `lit` is a dev-only type source, never deployed.
- `foliate-view.d.ts` declares the `<foliate-view>` surface at the
  pinned foliate-js commit (the upstream API is unstable, so the file
  changes with deliberate pin bumps). At this pin `init(options)`
  requires its options object — `init({})` starts a book fresh.

One CDN-build caveat discovered in this codebase: the jsDelivr +esm
bundle runs native class semantics, so a class field like
`value = 0` on a reactive property shadows Lit's prototype accessor
(fields initialize only after `super()` returns) and later writes
stop scheduling updates. Reactive defaults therefore live in
constructor bodies, not class fields.

### The smoke suite

`make smoke` runs the Playwright suite (`@playwright/test` is a
dev-only dependency) as **three standing engine projects** —
Chromium, Firefox, and WebKit, sequentially against one server
(`workers: 1`). The Firefox project exists for exactly the class
of bugs Chromium cannot show: the phantom scroll that became the
modal lock, and the first-press long-press of U31. The WebKit
project exists as the closest CI approximation of Safari's
engine family (the user reads on iPad): desktop WebKit ≈
Safari's engine, not iOS Safari's device behaviors — the human
pass stays final. `npx playwright install chromium firefox
webkit` covers all three (CI installs all channels and the
`~/.cache/ms-playwright` cache covers them). The engine matrix,
scoped so each engine verifies what it genuinely can:

| Spec                                                                                | Chromium | Firefox | WebKit | Notes                                                                                                                     |
| ----------------------------------------------------------------------------------- | -------- | ------- | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| catalog, reader, url, facets-nav, theme, author-separator, drawer-formats, pdf, csp | ✓        | ✓       | ✓      | engine-neutral interactions; the long-press drives Chromium's CDP touch pipeline and a held pointer press on Firefox      |
| mobile                                                                              | ✓        | —       | —      | `isMobile` emulation and touchscreen taps are Chromium-only (`testIgnore`; WebKit supports `hasTouch` but not `isMobile`) |
| example-audit                                                                       | ✓        | —       | —      | the per-book render sweep stays the Chromium project's job (`testIgnore`)                                                 |
| longpress                                                                           | ✓        | ✓       | —      | Chromium-CDP / Firefox-pointer gesture synthesis; WebKit skips until its selection semantics get the same treatment       |

One reader test (the CDP-throttled download abort) is
Chromium-only inside an otherwise cross-engine spec. The
epub-test fixture is escaped for all engines (see
`smoke/fixtures/README.md`). Why the matrix is shaped this way
lives in DESIGN.md's engine notes.

Known engine gaps the assertions account for: headless
Chromium's CDP touch pipeline anchors a long-press but never
expands the word selection (the release-synthesis covers it — the
test asserts the selected word on both engines); Firefox commits
the gesture target at pointerdown (the same synthesis covers the
first press); WebKit paints no box-shadow on native selects (the
active-facet highlight carries an accent border that doubles as
the ring there) and churns the fixture's section iframe during
CSP-refusal init (the frames poll is generously timed), and
clicks into content-visibility-skipped grid regions must
settle-scroll first (`settleClick` — a raw click lands on a
neighboring card after the reflow).

The suite serves the library **read-only** with
`python3 -m http.server` — nothing is ever written into the
library, and the real `metadata.db` and book files are the
fixture, never copied into the repo. The three app files are
served from the working tree via route interception at the
library origin, so every run tests exactly the checked-out code.
The library path comes from `EBOOKS_LIBRARY` (see below).

Assertions, per the design board's testing tier 2:

1. the page boots under the CSP with no violations;
2. the db loads and the grid shows the exact db book count;
3. search filters the grid to the db-derived count;
4. an EPUB opens with progress advancing;
5. aborting mid-download cancels the fetch cleanly (CDP-throttled
   wire so the determinate byte phase is observable);
6. progress persists across a page reload;
7. reopening resumes the stored CFI exactly;
8. a stale stored CFI resets the book to unread;
9. a book that fails to open shows the error state with a per-format
   Download fallback;
10. the wake-lock denial path degrades silently;
11. the fullscreen control is absent where the API is unsupported;
12. one mobile-viewport pass: tap zones on the outer thirds,
    center-tap chrome toggle, auto-hiding chrome, the ⋮ sheet, the
    bottom-sheet drawer, and `viewport-fit=cover`;
13. the one pdf.js pager renders the smallest real PDF: the
    paint, the `Page N of M` footer, page turns, typography
    controls hidden;
14. the pager's spread arrangement pairs pages (cover alone,
    then 2–3), reports pair footers, and steps whole spreads;
    the standalone pager mounts and pages without the dialog;
15. the drawer's format rows pair each Read button with an
    icon-only ⬇ download (the aria-label carries format and size;
    download-only formats carry the icon alone) and identifier
    values are the alias links (types stay plain labels,
    unmapped types render fully plain) — the reader's ℹ sheet
    shares the component;
16. fixed-layout chrome: the arrangement segmented control
    (Pages | Spread | Continuous on the desktop toolbar, Pages |
    Continuous in the mobile ⋮ sheet — Spread stays a desktop
    offering) toggles the pager's arrangements with the pressed
    state marking the active one; continuous mode scrolls through
    lazily-painted pages with both scroll edges reachable; the
    zoom ladder (fit-page → fit-width → 1.25×–4×
    viewport-relative rungs) walks via ± steppers on both
    breakpoints with a fading toast announcement, ctrl+scroll
    steps the ladder, and a two-finger pinch steps it by span
    hysteresis (one rung per 20% change against the re-anchored
    span; the native visual-viewport pinch never acts in any
    mode; a pinch never pans, a pan never pinches); TOC and
    search work in every mode (the
    pager's own outline and pdf.js text layer), a touch drag
    pans the zoomed page through the renderer's native scroll,
    the reader locks the page scroll while open (no chained
    scroll, no phantom scrollbar), and a still touch held past
    400 ms drops the tap zone out of hit-testing so the
    browser's native long-press selects the pressed word (taps
    page, drags pan);
17. the contextual sorts: author and series sorts share the
    series-grouped comparator (series books by name and index,
    standalones by title after), an author-facet arrival lands
    series-grouped, explicit sorts win, home resets, and the
    retired recently-read sort falls back to date-added;
18. the scripted epub-test book's inline script does not execute —
    asserted via the CSP refusal in the console and by the marker
    div keeping its original text inside the blob iframe, on
    both engines;
19. the facet bar renders active facets first, the clear ✕ exists
    in the DOM only while a facet is active and stays pinned to
    the visible end of an overflowing bar at both breakpoints,
    active dropdowns carry the highlighted state (accent tint +
    inset ring, both breakpoints), the count line carries only
    the book count, and the wordmark collapses to an icon-only
    "Home" link on mobile viewports (the full text stays on
    desktop);
20. tile tag pills: the size hint's replacement — each pill links
    its tag's shelf with the metadata-link semantics (fresh
    context, back returns), a bounded budget renders with a +N
    indicator for the rest, zero-tag books show no row, and
    sizes live in the drawer's format buttons only;
21. the ⋮ menu exists in both views on both breakpoints with
    the same anatomy — view-specific entries first, then the
    theme control (the wave-17 three-state cycle) and the
    version stamp; the toolbars carry no visible theme toggle
    (the t keybind cycles, the toast announces), the mobile
    browse bar renders home + search + ⋮ on one unwrapped row
    with the sort in the menu (measured: the sort in the bar
    overflows below ~390 px; wide bars keep it), and the
    reader's ⋮ is visible on desktop too (the sheet is the
    theme's home there).

The scripted target is `smoke/fixtures/epub-test.epub`, committed
from the CC0-licensed [johnfactotum/epub-test] repo (provenance in
`smoke/fixtures/README.md`); it is routed in place of a real EPUB so
the content-dependent assertions do not depend on the library.

[johnfactotum/epub-test]: https://github.com/johnfactotum/epub-test

### Known dev-dependency advisories

`npm audit` reports 3 high-severity advisories in `domutils`, a
transitive dependency of linkedom (excessive CPU or stack use on
deeply nested documents). They are dev-only: linkedom runs in the
node test suite against trusted local input and ships in nothing that
is deployed. Accepted as dev-only (2026-12-27).

## Deploy

The deploy is a file copy of the three deployed files into the
library root; syncthing propagates them to the webserver within
~10–15 s. `make deploy` copies `index.html`, `app.js`, `query.js`
into `LIBRARY` (from `EBOOKS_LIBRARY`; a one-shot override works with
`make deploy LIBRARY=…`) and lists the deployed files. In the
**copies only** it also stamps the deploy: the script tag becomes
`app.js?v=<sha8>` and the query.js import gains the same query, so
every deploy busts the browser cache for both modules and an old
cached pair keeps working as a consistent old version. The copied
app.js also carries the deploy date, which the ⋮ sheet shows next
to the version (hidden under unversioned serving, e.g. the dev
preview and the smoke suite). The repo files stay unversioned;
verify a deploy by comparing against the repo after normalizing
the `?v=` query.

Note: the deploy steps below reference live-library details (the
synced `.htaccess`, specific root files) that belong to the original
deployment; verify against your own library before relying on them.

1. `make deploy` — the three files land beside `metadata.db`.
2. Verify `GET /` serves the page and that author/title
   subdirectories still get their `mod_autoindex` listings (the root
   listing is superseded by `index.html` — the accepted trade-off).
3. Run calibre's **Check Library** over the library with
   `make check-library`: it drives calibre's own `CheckLibrary`
   class through a read-only sqlite adapter, so the verification
   cannot mutate the library. calibre reports every non-calibre
   root file as an "Invalid author" — the live `.htaccess`,
   `.htpasswd`, and `c2o_thumbnailHeight.dat` already sit in that
   category — so the pass criterion is that the only delta a deploy
   introduces is the three app files appearing in that list, with
   every book-level count unchanged. Re-run after any calibre
   upgrade, and add the file names to Check Library's ignore field
   (in the GUI dialog) if a clean report is wanted.
4. Read the live page once on a phone and a desktop browser.

Apache notes:

- The synced root `.htaccess` is live configuration (basic auth).
  Apache's default config denies web access to `.ht*` files, so the
  synced `.htpasswd` is not downloadable — **verify that on the
  server**, since that default denial is the only guard on the live
  credential file.
- Optional `mod_deflate` for the db is safe: the db-load validation
  ignores `Content-Length` whenever the response carries a
  `Content-Encoding`, because transparent gzip shrinks or drops the
  header. Do not add a `Content-Length`-based external check.

## Security

The page renders EPUB content same-origin through blob: iframes, so
a meta CSP inside `index.html` — first element of `<head>`, before
any script or link — is the script jail that contains semi-untrusted
book content:

```text
default-src 'self'; script-src 'self' https://cdn.jsdelivr.net
'wasm-unsafe-eval'; worker-src blob: https://cdn.jsdelivr.net;
img-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob:;
font-src 'self' blob: data: https://cdn.jsdelivr.net; media-src 'self' blob:;
connect-src 'self' blob: data: https://cdn.jsdelivr.net;
frame-src blob:; object-src 'none'; form-action 'none'; base-uri 'self'
```

Load-bearing details:

- `'wasm-unsafe-eval'` — sql.js instantiates its SQLite wasm.
- `worker-src blob:` — pdf.js wraps its CDN worker script in a blob
  module worker when the page origin differs from the CDN.
- `frame-src blob:` — foliate-js renders sections as blob: iframes
  that inherit this policy; the epub-test smoke test proves the
  inline scripts inside them do not run.
- `style-src 'unsafe-inline'` — Lit-injected styles. The app's own
  CSS lives in Lit static styles and a constructed global stylesheet;
  `script-src` stays without `'unsafe-inline'`.
- `font-src … https://cdn.jsdelivr.net` — pdf.js loads its standard
  fonts (the Liberation faces that stand in for the base-14 PDF
  fonts) from the vendored copy on the CDN. With the host blocked,
  headless Chromium silently falls back to a local font while real
  browsers render blank PDF pages — the example-library audit
  catches this class by asserting painted ink and the text layer.
- `media-src 'self' blob:` — EPUB-embedded audio/video.
- The CSP ships as a `<meta>` (not in `.htaccess`) so it travels with
  the file-copy deploy and cannot take the site down; editing the
  live `.htaccess` risks a 500 if `AllowOverride` lacks `FileInfo`.

The db contains no secrets — same-origin basic auth is its only
guard, which suffices. Blurbs are sanitized with a tag/attribute/
scheme allowlist (see `sanitizeBlurb` in query.js and its node
tests) before rendering. Reading positions live per-browser in
localStorage; nothing is written back into the library.

## CDN pins (verified 2026-12-27)

All runtime libraries load from `cdn.jsdelivr.net` — the single script
host in the CSP. Every URL below was fetched and verified (status,
content type, and — for the module graph — the full import closure).

### lit 3.3.3

<https://cdn.jsdelivr.net/npm/lit@3.3.3/+esm> — a 522 B re-export shim
bundled by jsDelivr (Rollup/esbuild). Its resolved transitive set, each
fetched as part of the closure walk:

- `@lit/reactive-element@2.1.2/+esm` (root side-effect import)
- `lit-html@3.3.2/+esm` (root side-effect import)
- `lit-element@4.2.2/lit-element.js/+esm` (root re-export)
- `lit-html@3.3.2/is-server.js/+esm` (root re-export)
- `@lit/reactive-element@2.1.1/+esm` and `lit-html@3.3.1/+esm`
  (resolved by the `lit-element@4.2.2` chunk)

jsDelivr's `+esm` build resolves dependencies per package, so two
`lit-html` and two `@lit/reactive-element` versions coexist in the
graph; the app's classes, `html`, `css`, and `nothing` all come from
the `lit-element` re-export chain (the 3.3.1 copies), so no
cross-instance directives are in play.

### sql.js 1.17.0

- <https://cdn.jsdelivr.net/npm/sql.js@1.17.0/+esm> — bundled from
  `dist/sql-wasm-browser.js`, self-contained, exposes `initSqlJs` as
  the default export.
- <https://cdn.jsdelivr.net/npm/sql.js@1.17.0/dist/sql-wasm.wasm> —
  the `locateFile` target (688,280 bytes, `application/wasm`). The
  naive relative resolution
  `npm/sql.js@1.17.0/sql-wasm.wasm` returns 404, so the explicit
  `locateFile` mapping to `dist/` is load-bearing.

### foliate-js (pinned commit)

`view.js` at commit `78914aef4466eb960965702401634c2cb348e9b1`
(2026-05-01, MIT):
<https://cdn.jsdelivr.net/gh/johnfactotum/foliate-js@78914aef4466eb960965702401634c2cb348e9b1/view.js>

The full import closure resolves as relative imports on the same CDN:

- static imports of `view.js`: `epubcfi.js`, `progress.js`,
  `overlayer.js`, `text-walker.js`
- dynamic imports of `view.js`: `epub.js`, `mobi.js`, `fb2.js`,
  `comic-book.js`, `pdf.js`, `paginator.js`, `fixed-layout.js`,
  `search.js`, `tts.js`, `vendor/zip.js`, `vendor/fflate.js`
- second level: `epub.js` → `epubcfi.js`;
  `pdf.js` → `vendor/pdfjs/pdf.mjs`

`view.js` calls zip.js's `configure({ useWebWorkers: false })`, so no
zip.js worker loads; `worker-src blob:` in the CSP exists for pdf.js,
which wraps its CDN worker script in a blob module worker when the
page origin differs from the CDN.

Vendored builds shipped inside foliate-js at the pin:

- `vendor/pdfjs/` — pdf.js **5.5.207**: `pdf.mjs` (library),
  `pdf.worker.mjs` (worker, 2.17 MB), the runtime-fetched
  `text_layer_builder.css` and `annotation_layer_builder.css`
  (fetched by `pdf.js` at module load), `cmaps/` (169 `.bcmap`
  files, passed as `cMapUrl`), and `standard_fonts/` (16 files:
  14 Foxit/Liberation faces plus 2 license files, passed as
  `standardFontDataUrl`). `wasmUrl` is not passed — pdf.js falls
  back to its JS image-conversion path. The reader's PDF fallback
  pager uses this same vendored pdf.js — there is no separate
  pdfjs-dist pin.
- `vendor/zip.js` — `@zip.js/zip.js` `^2.7.52` build
- `vendor/fflate.js` — `fflate` `^0.8.2` build

### CSP lockstep

Every URL in all three closures (including all dynamically imported
targets and runtime-fetched assets) is served from
`cdn.jsdelivr.net`; no import escapes to another host. The CSP in
`index.html` therefore needs no host beyond
`https://cdn.jsdelivr.net` in `script-src`, `worker-src`, and
`connect-src`.

### Test fixture privacy

`make setup` copies `$EBOOKS_LIBRARY/metadata.db` to
`tests/metadata.db`. The copy is **gitignored and never committed**:
it contains personal blurbs and reading positions. The smoke suite
additionally reads the live library db directly (`EBOOKS_LIBRARY`)
to compute its expected values — also never copied into the repo.

## License

MIT — see [LICENSE](LICENSE). The runtime dependency chain is
permissive throughout: foliate-js (MIT), sql.js (MIT), Lit
(BSD-3-Clause), the vendored pdf.js (Apache-2.0), zip.js
(BSD-3-Clause), and fflate (MIT).
