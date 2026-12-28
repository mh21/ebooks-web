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
modules with no build step. The upstream API is unstable, so the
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
MOBI > FB2 > PDF; the reader opens the highest-ranked one, and the
drawer offers Read buttons for every renderable format plus
Download links for the rest (TXT, RTF, CBR, and friends). PDFs ride
the same flow through foliate's adapter over a vendored pdf.js,
with a fallback pager on the same pdf.js if the adapter fails.
Stale `ORIGINAL_*` rows are hidden entirely.

## Fixed layout renders three ways, one per renderer path

**Context.** The foliate fixed-layout renderer groups two-up
spreads on wide viewports and has no continuous mode; a spread's
fit-width halves each page, and desktop readers legitimately want
single pages or scrolling.

**Decision.** The desktop fixed-layout toolbar carries three
mutually exclusive modes with `aria-pressed` state. Spread is the
default (the renderer as-is). Single page mutates the parsed
book's `rendition.spread` to `'none'` and re-opens the renderer —
its own native path for a book that declares single pages — so
fit-width scales one page to the container. Continuous swaps in
the pdf.js fallback extended with a scrolling column:
IntersectionObserver-lazy canvases per page, the dialog zoom
applied as the slot scale, and a `page` event feeding the
position bar (stored progress stays foliate-CFI only — the
fallback reports in-memory positions, never writes). Mode
switches route through spread index 0 before the target index:
`goToSpread` early-returns on an unchanged index while the old
spread's frames are still mounted. Mobile gets the same choice
as a Continuous-scroll `role="switch"` in the ⋮ sheet (portrait
renders single pages, so spread is desktop-only); the switch
auto-closes the sheet like every sheet action. TOC and search
work in every mode: the book outlives the view, so continuous
resolves TOC hrefs through the kept-alive book and jumps the
column, while search runs over the fallback's own pdf.js text
layer and a hit jumps to its page.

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
per spread), walked by ± steppers on both breakpoints and by
ctrl+scroll (one rung per accumulated gesture). The steppers are
the only zoom control — a fading `role=status` toast naming the
rung is the sole zoom-level display.

A touch drag pans a zoomed page through the renderer's NATIVE
scroll: `justify-content: safe center` on the fxl host (inline
style beats its `:host` rule), `place-items: safe center` on
the fallback's canvas wrap, and `align-items: safe center` on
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

## Reading progress lives in localStorage only

**Context.** The library directory is synced read-write by other
machines; the page must never write into it.

**Decision.** Positions persist per-browser as
`ebooks-web:progress:<uuid>` records of `{cfi, fraction, updatedAt}`.
Reopening resumes the stored CFI exactly; a CFI that no longer
resolves (the book changed) resets the entry to unread. Entries
prune past a cap by recency. Cross-device sync stays a follow-up —
it would need a write-back channel the trust model does not have.

## Navigation state lives in the URL

**Context.** A catalog that loses its filters on reload and cannot
link to a book fails the most basic web expectations.

**Decision.** The query string carries the catalog state (search,
facets, sort); the hash addresses a selection — `#book/<uuid>`
opens the detail drawer, `#read/<uuid>` opens the reader at its
stored position. Filtering and sorting use `replaceState` (no
history spam); opening a panel pushes an entry, so the browser back
button closes it. Page load and `popstate` parse the URL into the
view; the apply path never writes the URL back, so history cannot
loop.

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

## Date-added ordering, with a continue-reading strip

**Context.** Sorting by title is stable but says nothing; sorting
by "recently read" is unstable — it reshuffles as positions update,
and finished books fall off the view.

**Decision.** The default sort is date added, newest first, with a
deterministic tiebreak (author, then title sort key) — a library's
newest additions are the most likely intent on a bare load.
Resuming gets its own home: a horizontally scrolling strip above
the grid lists books with unfinished positions (newest activity
first, capped), shown only on the unfiltered view, each click
opening the reader at the stored position.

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
