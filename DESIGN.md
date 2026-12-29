# Design decisions

The record of why ebooks-web is shaped the way it is. Each section
gives the context, the decision, and the alternatives that lost;
the README covers the mechanics — versions, URLs, commands — and is
referenced rather than repeated.

## The reader engine is foliate-js, pinned to a commit

**Context.** The catalog renders books in the browser, so the
reader must handle the formats a real Calibre library holds — EPUB,
MOBI, KF8/AZW3, AZW, FB2, and PDF — with reading positions, search,
and a table of contents. Anything server-side is off the table: the
deploy is a file copy into the library directory.

**Decision.** Embed [foliate-js](https://github.com/johnfactotum/foliate-js)
as a custom element. It is the only candidate that reads this
format set natively (AZW/AZW3 verified as BOOKMOBI containers at
the pin), ships in-book search and CFI positions, and is pure ES
modules with no build step. It renders EPUBs — reflowable and
fixed-layout alike; PDFs ride the separate pdf.js pager (its
own section below). The upstream API is unstable, so the
dependency points at one exact commit; upgrades are deliberate,
accompanied by a review of the declared surface (see the ambient
`.d.ts` in the repo).

**Rejected.** epub.js — EPUB-only, no built-in search, essentially
dormant. Readium Web TS toolkit — a heavyweight pre-1.0 TypeScript
stack that would force a build pipeline. calibre's own content
server — needs a server process, breaking the static-hosting model.

## No build step: three deployed files, exact CDN pins

**Context.** The deployed artifact is copied into a synced library
directory and served by plain Apache. The page's CSP forbids inline
script, so everything the app needs must load as external modules.

**Decision.** Three files deploy — `index.html`, `app.js`,
`query.js` — and every runtime dependency loads from jsDelivr at an
exact version. A single CDN host keeps the CSP's host list in
lockstep with the imports (see the README's pin inventory and its
verified import closure). Exact pins because jsDelivr's `+esm`
bundles resolve transitives per package and float on ranges: the
verified graph carries two coexisting lit-html versions, which is
fine pinned and hazardous drifting.

**Rejected.** Vendoring everything locally — build-free Lit
vendoring is awkward; the CDN pin is revisited if offline use
matters. A bundler — would move the repo to a compile-then-deploy
shape for no functional gain at this size.

## The meta CSP is the script jail

**Context.** EPUB content is semi-untrusted: foliate-js renders
book sections as same-origin blob: iframes. Without a policy, a
book's inline scripts run with the page's origin.

**Decision.** A `<meta>` CSP inside `index.html`, first element of
`<head>` — it travels with the file-copy deploy, needs no server
configuration, and placement before any script or link closes the
window where earlier loads run uncensored. The load-bearing
directives: `'wasm-unsafe-eval'` for sql.js, `worker-src blob:` for
pdf.js's CDN worker wrapper, `frame-src blob:` for the section
iframes (they inherit this policy — it is the jail),
`media-src 'self' blob:` for embedded audio/video,
`font-src https://cdn.jsdelivr.net` for pdf.js's standard fonts
(blocked, the base-14 fallback differs per browser — pages render
blank outside headless Chromium), and
`style-src 'unsafe-inline'` for Lit's injected styles (script-src
stays without it). Blurbs are sanitized with a tag/attribute/scheme
allowlist before rendering. Accepted residual, bounded by the
own-library trust model: an EPUB that embeds a `<script src>` from
the page's own origin or the CDN executes; a committed test book
proves inline scripts and event handlers do not.

**Rejected.** CSP in server config — couples the page to
`AllowOverride` and risks a deploy taking the site down. Removing
`'unsafe-inline'` from style-src — Lit's styling model needs it;
script-src carries the actual security weight.

## sql.js loads the whole database in the browser

**Context.** The catalog must run real SQL against Calibre's actual
schema so data changes ride along with the library's sync for free.

**Decision.** Fetch `metadata.db` once per visit and open it with
SQLite compiled to WebAssembly. At a few MB this beats any
precompiled index — a sync-time build step would add machinery for
no gain at ~1300 books, and server-side search needs a server. The
fetch revalidates (`no-cache`), and validation tolerates transport
encoding: transparent gzip shrinks or drops `Content-Length`, so a
strict byte check would break on any compressed hop. The jsDelivr
`+esm` bundle needs an explicit `locateFile` mapping to the pinned
`dist/` wasm — the naive relative path 404s.

**Rejected.** A precomputed JSON index — a build step plus staleness
for zero user-visible gain. Server-side queries — not static.

## Books open through an app-side fetch, not the view's URL path

**Context.** Every open downloads the complete file — up to a few
hundred MB. The reader's own URL-open path does a bare internal
`fetch` with no progress callback, no abort signal, and no handle
the page can reach.

**Decision.** The app fetches each book itself (AbortController,
streaming byte progress) and hands `view.open()` a File whose name
comes from the URL — keeping foliate's name-based and magic-byte
format detection intact. The loading state shows size, progress,
and a cancel control; whole-file loads are the accepted cost, and
range-streaming is a recorded follow-up if large books hurt in
practice.

**Rejected.** Streaming/range loads today — zip.js's range reader
bypasses `view.open()` and its format detection for an optimization
nobody has measured a need for yet.

## Types live in JSDoc, checked by TypeScript, never compiled

**Context.** The deployed files must stay plain ES modules. Untyped
JavaScript loses the record-shape contract between the data layer
and the UI.

**Decision.** JSDoc annotations checked by
`tsc --noEmit --checkJs` as a dev-only gate. Two small ambient
declarations bridge the gaps: the CDN lit import maps to the
matching npm package (a dev-only type source), and a hand-written
`.d.ts` declares the `<foliate-view>` surface at the pinned commit.
Full TypeScript source would need a compile step and a `dist/`
deploy shape; plain untyped JS gives up catching drift between the
layers.

## A format policy, not format anarchy

**Context.** Calibre libraries accumulate formats the browser cannot
render, plus stale `ORIGINAL_*` rows whose files no longer exist.

**Decision.** Renderable formats are ranked EPUB > AZW3 > AZW >
MOBI > FB2 > PDF; the reader opens the highest-ranked one, and
the drawer offers a Read button per renderable format paired
with an icon-only download anchor (the aria-label carries
format and size; download-only formats render the anchor
alone). Stale `ORIGINAL_*` rows are hidden entirely.

## PDFs ride one engine: the pdf.js pager

**Context.** Waves 16–33 carried two PDF renderers — foliate's
fxl adapter and a pdf.js "fallback" pager — accreting a
dual-path tax: the rendition-spread mutation, the fallback
trigger, spread-aware fit math, and engine-specific bugs that
existed on one path only. The adapter's remaining advantage,
native two-up spreads, was reproducible on the pager in ~80
lines of pairing logic.

**Decision.** Every PDF opens on the pager (the vendored
pdf.js), in one of three arrangements — single (the default),
spread (the cover alone, then adjacent pairs — the open-book
convention), continuous (a lazily-painted scrolling column) —
toggled by the arrangement segmented control: Pages | Spread |
Continuous on the desktop toolbar, Pages | Continuous in the
mobile ⋮ sheet (Spread stays a desktop offering). The user-facing
vocabulary is unified — foliate's `flow` attribute and the
pager's mode names stay implementation details. The fit rungs are
defined per arrangement; fit math uses the wrap's content box
(never the padding-inclusive client box — a fit rung that
overflows its own chrome is a bug). Page-granular progress
resumes; TOC outlines and text search run through the pager's
own pdf.js handles. The adapter path, its fallback trigger, and
the rendition-spread machinery are deleted. The scope boundary:
CBZ (via comic-book.js) and fixed-layout EPUBs remain on
foliate's fxl renderer — spread-grouped, no continuous mode;
PDFs alone consolidated. **Rejected extensions:** pager-to-image
slots as the path if comics ever matter (CBZ is a lazy column of
images); the scroll-spacer treadmill as the only low-overhead
continuous emulation for FXL EPUBs — rejected for its
scroll-to-flip feel.

## The interaction paradigm

**Context.** The gesture stack accreted across waves; this
section is the canonical record of what the code does. The
smoke suite's pdf/mobile/longpress/facets specs are its
executable index; the README's engine table is the what to
this why.

The reader is a modal: while it is open, the document behind
carries `overflow: clip` — touchpad gestures that find nothing
scrollable inside the reader chain to nothing, so no phantom
scrollbar ever moves with the content standing still (a
measured transition audit showed continuous → paginated leaves
no scrollable residue; the leak was scroll chaining to the
unlocked catalog). The paged fallback floors its canvas CSS
size so a fit rung can never overflow its wrap by a sub-pixel
sliver.

Zoom is a ladder, not a free scale: fit-page → fit-width →
1.25× → 1.5× → 2× → 3× → 4×, the numeric rungs being
viewport-relative multipliers of the fit-width scale (re-resolved
per page or arrangement), walked by ± steppers on both breakpoints and by
ctrl+scroll (one rung per accumulated gesture). The steppers are
the only zoom control — a fading `role=status` toast naming the
rung is the sole zoom-level display.

A touch drag pans a zoomed page through the renderer's NATIVE
scroll: `justify-content: safe center` on the FXL-EPUB host (inline
style beats its `:host` rule), `place-items: safe center` on
the pager's canvas wraps, and `align-items: safe center` on
the continuous column's scroll wrap un-do the flex/grid
centering trap that makes start-edge overflow unreachable, and
host-level pointer handlers (reading `composedPath()` — host
listeners see shadow-internal events retargeted to the host)
translate drags into native scrollBy with a decaying fling for
momentum; the browser's native clamps bound it at the content
edges. Below an
8 px movement threshold the gesture is a tap and the zone's
click runs unchanged; a drag's trailing click is swallowed.
Continuous mode keeps native scrolling — zones hidden, a tap on
the content toggles the chrome, the scrub bar scrubs the
column.

A zone touch is one gesture with a third outcome: a still
press held past 400 ms flips the zone to `pointer-events: none`
while pointer capture keeps the dialog's own event flow, so the
browser's ~500 ms long-press gesture re-hit-tests the press
point against the content and selects the pressed word
natively where it runs. The zones carry `touch-action: none`:
Chromium's compositor otherwise claims a touch drag the moment
the finger moves (one pointermove, then pointercancel, and with
nothing scrollable above the zone the pan dies — measured via
the CDP touch pipeline; the mouse-driven tests masked it), and
the suppressed native long-press selection is covered by the
release-time fallback that runs on every engine anyway. The
release restores the zone and swallows the trailing click — a
selection press never pages or toggles chrome. Engines whose
gesture target commits at pointerdown (Firefox never
re-hit-tests; headless Chromium anchors but never expands) get
the release-time fallback: the frame at the press point is
focused (Firefox paints touch selections only for the active
document — without the focus the first press's synthesis is
set in the DOM but invisible, and a deferred re-focus survives
the touch stream's default focus resolution), a caret position
resolves (`caretPositionFromPoint`, falling back to Chromium's
`caretRangeFromPoint`), the word boundaries expand around it,
and the frame's selection is set — engines whose native
selection already ran (a non-empty selection at release) keep
theirs untouched. The flip clears any stale content selection
before native can fire, so a previous press's word never reads
as native. The smoke suite runs Chromium and Firefox as
standing projects; the long-press spec drives Chromium's CDP
touch pipeline and a held pointer press on Firefox (the gesture
handlers are pointer-type agnostic) and asserts the selected
word, the first-press focus invariant, and a second press after
a pause on both.

### The zone model

On coarse pointers (mobile), three absolutely-positioned zones
cover the viewport in thirds — left and right page, center
chrome-toggle — rendered whenever a book is open and the layout
is not continuous (`pointer-events: auto` via `[data-active]`,
z-index 3 under the toolbars). They exist because the content
lives in blob iframes whose events never reach the app, so the
app must own the touch surface. `touch-action: none` is
deliberate: Chromium's compositor otherwise claims a touch drag
the moment the finger moves (one pointermove, then
pointercancel, and with nothing scrollable above the zone the
pan dies). In continuous mode the zones are gone — the scroll
wrap is the surface, a tap on it toggles the chrome.

### Disambiguation rules

- **Tap**: a zone press released without crossing the 8 px
  movement threshold and before the 400 ms hold timer. The
  zone's click runs (page, chrome-toggle); input fields in
  panels are exempt from the keyboard handler, not the zones.
- **Drag**: movement crossing 8 px. Fixed layout: pan via
  native `scrollBy` on the fxl host (or the paged fallback's
  canvas wrap), clamped by the browser, a decaying fling
  (0.92/frame) on release. Reflowable: nothing (the paginator
  owns swipe paging internally). The trailing click is
  swallowed.
- **Pinch**: two pointers are always a pinch, one pointer
  always a drag — pointer count decides, a pinch never pans
  and a pan never pinches. On fixed layout the two-finger span
  drives the zoom ladder by hysteresis (the wave-26 ctrl+scroll
  accumulation pattern applied to a gesture): one rung commits
  per 20% span change against the re-anchored span, so a
  long decisive pinch walks rungs one band at a time and
  mid-gesture jitters inside the band never hop. The toast
  announces each rung like every other ladder driver, and the
  steppers/ladder state stay authoritative — the native
  visual-viewport pinch never acts on the page anywhere: the
  zones carry `touch-action: none` (paginated/spread), and the
  continuous wrap carries `touch-action: pan-x pan-y` (the
  native scroll keeps both axes, the pinch-zoom is excluded so
  the two-finger events reach the app). A second finger during
  a long-press does not convert — the selection flow owns the
  gesture. Reflowable content has no zoom ladder: an EPUB
  pinch is inert (the zones block the native pinch; nothing
  drives — whether to integrate it with the font ladder is an
  open decision). Desktop trackpads pinch as ctrl+scroll, which
  the ladder already accumulates.
- **Long-press**: a still press held past 400 ms. The pressed
  zone flips to `pointer-events: none` (pointer capture keeps
  the dialog's own events flowing) so the browser's ~500 ms
  gesture can re-hit-test the content; the flip also clears
  stale content selections before native can fire. The release
  restores the zone, swallows the click, and synthesizes the
  word where no native selection materialized (the frame at the
  press point is focused — Firefox paints selections only for
  the active document — a caret resolves, word boundaries
  expand, the selection is set; a deferred re-focus survives
  the touch stream's focus resolution). Movement after the
  flip converts the gesture back into a drag: the zone
  restores, the pan runs with its fling, and no selection is
  synthesized. Real-touch long-press also fires a context menu
  on the zone; it is suppressed on coarse pointers.
- **Chrome**: auto-hides after 2.5 s (fine pointer) or 3.5 s
  (coarse). Mouse moves wake it — except on coarse pointers,
  where touch synthesizes mousemove and the wake is
  deliberately inert: only the center tap shows it. Open
  panels (toc, search, sheet, detail) own the screen; the
  center-tap toggle is inert while any is open.
- **Zoom ladder** (fixed layout): fit-page → fit-width →
  1.25×–4× of the fit-width scale, re-resolved per spread. ±
  steppers on both breakpoints; ctrl+scroll accumulates to one
  rung per gesture (80 px threshold, 400 ms decay). The rung
  toast (role=status) is the only zoom display. Reflowable
  keeps the A−/A+ font ladder (persisted).
- **Keyboard** (document and inside content frames): Escape
  layers (loading close → detail → sheet → search → toc →
  reader close), `/` search, `f` fullscreen, `t` theme (the
  toast announces — the ⋮ menus are the toggle's home, no
  visible toolbar toggle remains), Space/ArrowRight forward,
  ArrowLeft back — inert while typing in inputs.
- **Modal lock**: the document carries `overflow: clip` while
  the reader is open — nothing behind can scroll, no chained
  gestures, no phantom scrollbar.
- **Immersive = zero chrome**: when the chrome hides, nothing
  persists — no position bar, no reserved space. The position
  display lives inside the chrome's bottom bar; one bar, one
  lifecycle.
- **No fake paper affordances**: pages render without shadows,
  edge-to-edge clean.
- **Spacing is per-arrangement**: Single and Spread keep
  discrete-page margins; Continuous is seamless (`gap: 0` — a
  flow, not a stack); a Spread pair's spine is zero-gap — the
  spread is one double page.
- **Dark theme on a raster**: DOM content counter-inverts
  per-media element (the img/canvas rules), but a PDF page is
  one raster with no DOM to hang rules on — the pager applies
  the theme inversion to the page-area layer and the canvases
  counter-invert: the net rendering is artwork true-color in a
  dark surround. Both layers pinned by computed-filter
  assertions.

### The matrix

| Content × layout × platform   | Tap                        | Drag                            | Pinch                                                  | Long-press                                       | Scroll                                                           | Keyboard              |
| ----------------------------- | -------------------------- | ------------------------------- | ------------------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------- | --------------------- |
| PDF × single × mobile         | zones page / toggle        | pan (handlers; touch-action)    | ladder (zones carry touch-action: none)                | canvas rasters — no text to select (known limit) | n/a (fit-page fits; zoomed = pan)                                | arrows page           |
| PDF × spread/single × desktop | toolbar buttons            | scrollbars + wheel (native)     | n/a (trackpad pinch = ctrl+scroll = ladder)            | n/a (no touch)                                   | wheel; ctrl+scroll = ladder                                      | full map              |
| PDF × continuous × mobile     | content tap toggles chrome | native wrap scroll              | ladder (pan-x pan-y keeps scroll, blocks native pinch) | canvas rasters — no text to select (known limit) | native wrap scroll (both axes; safe-center keeps the start edge) | arrows scroll-by-page |
| PDF × continuous × desktop    | toolbar buttons            | native                          | n/a (trackpad pinch = ctrl+scroll = ladder)            | n/a                                              | native; ctrl+scroll = ladder                                     | full map              |
| EPUB × paginated × mobile     | zones page / toggle        | nothing (paginator owns swipes) | inert — no ladder to drive (open decision)             | synthesis over the section text                  | n/a                                                              | arrows page           |
| EPUB × scrolled × mobile      | zones                      | the paginator scrolls           | inert — native (paginator surface untouched)           | synthesis                                        | native column scroll                                             | arrows page           |
| EPUB × any × desktop          | toolbar buttons            | text selection (native)         | n/a                                                    | n/a                                              | native                                                           | full map              |

Scrub: the mobile scrub bar (and desktop bottom bar) navigates
by fraction; in continuous mode it jumps the column to the
page the fraction names.

### Engine notes

Chromium, Firefox, and WebKit legitimately differ, each
difference measured and covered: Chromium's compositor claims
touch drags (the `touch-action: none` rule above); Firefox
commits the long-press gesture target at pointerdown (the
release synthesis covers the first press); Firefox paints
selections only for the active document (the focus invariant);
WebKit paints no box-shadow on native selects (the active-facet
highlight's accent border doubles as the ring), churns the
fixture's section iframe during CSP-refusal init (a generously
timed frames poll rides it), and a click dispatched into a
content-visibility-skipped grid region lands on a neighboring
card after the render reflow (`settleClick` scrolls and settles
first — a real user's scroll does the same). Headless limits,
with their invariant proxies: the CDP touch pipeline anchors
but never expands a word selection (the synthesis assertions
stand in for the native paint), and real-device compositor
claims are only drivable through CDP (the touch drag
assertions stand in for real fingers).

**Why the engine matrix is shaped like it is.** Chromium is
driven via CDP, which exposes device-emulation primitives
(hasTouch/isMobile context options, synthesized touch
streams); Firefox is driven via WebDriver BiDi, deliberately
scoped to the web platform — no device-model overrides, hence
no touch emulation; WebKit is a standing project as the
closest CI approximation of Safari's engine family (the user
reads on iPad) — its protocol exposes touch emulation
(`hasTouch` works; `isMobile` does not), and desktop WebKit ≈
Safari's engine, not iOS Safari's device behaviors, so the
mobile suite stays Chromium's and the human pass remains the
final gate. Even where emulation works, synthetic ≠ real:
compositors may claim synthetic touches (the Chromium pan bug)
and headless pipelines may anchor-but-not-expand gestures (the
long-press). The strategy that follows: each engine verifies
what it genuinely can; invariant proxies assert the internal
machinery (zone state transitions, focus invariants,
synthesis inputs) whose real-device behavior remains the human
pass — the final gate.

## Reading progress lives in localStorage only

**Context.** The library directory is synced read-write by other
machines; the page must never write into it.

**Decision.** Positions persist per-browser as
`ebooks-web:progress:<uuid>` records of
`{cfi, fraction, page?, updatedAt}`. EPUBs resume the stored
CFI exactly (a CFI that no longer resolves resets the entry to
unread); PDFs resume page-granular — the pager reports its page
and the record carries it. The continue-reading shelf derives
from the same store: in-progress books (0 < fraction < 1),
newest first. Entries prune past a cap by recency. Cross-device
sync stays a follow-up — it would need a write-back channel the
trust model does not have.

## Navigation state lives in the URL

**Context.** A catalog that loses its filters on reload and cannot
link to a book fails the most basic web expectations.

**Decision.** The query string carries the catalog state (search,
the author/series/tag/format/language facets, the sort); the hash
addresses a selection — `#book/<uuid>` opens the detail drawer,
`#read/<uuid>` opens the reader at its stored position. Filtering
and sorting use `replaceState` (no
history spam); opening a panel pushes an entry, so the browser back
button closes it. Page load and `popstate` parse the URL into the
view; the apply path never writes the URL back, so history cannot
loop. Retired keys (the removed "recent" sort) fall back to the
default — old links land on a working view.

## Facet dropdowns are conjunctive

**Context.** Independent dropdowns listing every value make empty
combinations easy to reach: pick an author, then a series they
never wrote, and the grid goes blank with no way forward except
starting over.

**Decision.** Each dropdown lists the values (with counts) over the
books matching all _other_ active facets — never its own — so an
empty combination is unreachable by construction. The search box
can still conflict with a facet; that case renders an explicit
empty state with a clear-filters action rather than a silent blank
grid.

## Date added by default; context sorts; a continue-reading strip

**Context.** Sorting by title is stable but says nothing; a
per-device "recently read" sort misled against user
expectations (removed — old links fall back to the default,
never a broken state).

**Decision.** Five sorts: date added (the default, newest
first, deterministic tiebreaks), title, author, series,
rating. The two author/series sorts share one nested
comparator — series books grouped first (name, index),
standalones after by title — so an author block reads their
series in order, and a single-series view is pure
index-ascending. Facet arrivals derive the sort while not
user-explicit: an author or series facet anywhere in the set →
series-grouped; any other facet → title; unfiltered → date
added. Resuming gets its own home: a strip above the grid
lists unfinished books (newest activity first, capped),
unfiltered view only.

## Testing follows a tier ladder, and every human find becomes an assertion

**Context.** Five gates run on every change: deterministic node
tests, a type check, lint, formatting, and a browser suite. The
last tier is a human reading on real devices.

**Decision.** Node tests assert against SQL-derived expectations
(computed from the same database the page loads) and a DOM-allowlist
sanitizer run under linkedom. The Playwright suite serves the real
library read-only — the actual db and book files are the fixture —
with the working tree's app files routed in at the library origin,
so every run tests exactly the checked-out code. The suite's
assertion style comes from a principle: any issue found by human
testing gets a machine check so it cannot regress — shadow-piercing
hit tests for stacking, measured width bands for layout, sub-pixel
centering tolerances for alignment. See the README's smoke
checklist for the current coverage.
