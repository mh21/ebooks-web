# ebooks-web

A static, build-free web catalog for a Calibre library with an
embedded in-browser reader. The deployed artifact is three files —
`index.html`, `app.js`, `query.js` — copied into the library root;
all libraries load from CDN pins. The page fetches the library's
`metadata.db` in the browser via sql.js (SQLite WebAssembly), builds
the catalog client-side, and renders books with foliate-js.

## Layout

| Path         | Role                                                            | Deployed |
| ------------ | --------------------------------------------------------------- | -------- |
| `index.html` | Markup, CSP meta as first element of `<head>`, no inline script | yes      |
| `app.js`     | Lit application                                                 | yes      |
| `query.js`   | Pure db → records extraction + blurb sanitizer                  | yes      |
| `tests/`     | Node test suite (linkedom and sql.js as dev tooling)            | no       |

## Development

```sh
make setup      # npm install + copy the live metadata.db into tests/ (gitignored)
make test       # node --test, discovering tests/test-*.js
make check      # tsc -p jsconfig.json --noEmit --checkJs over the deployed files
make lint       # eslint . (flat config)
make fmt        # prettier --write . (defaults)
make fmt-check  # prettier --check . — clean when formatting is current
make smoke      # stub — the Playwright suite arrives with the app wave
make deploy     # stub — gated behind the pre-deploy review panel
```

Node ≥ 20 is required for the dev tooling (`node --test`).

### Type checking

Types live in JSDoc and are checked by TypeScript without emitting
anything — the deployed files stay plain ES modules. `make check`
runs the compiler over `app.js` and `query.js` with `strict` and
`checkJs`; `foliate-view.d.ts` is a minimal ambient declaration of
the `<foliate-view>` surface at the pinned foliate-js commit (the
upstream API is unstable, so the file changes with deliberate pin
bumps).

### Known dev-dependency advisories

`npm audit` reports 3 high-severity advisories in `domutils`, a
transitive dependency of linkedom (excessive CPU or stack use on
deeply nested documents). They are dev-only: linkedom runs in the
node test suite against trusted local input and ships in nothing that
is deployed. Accepted as dev-only (2026-12-27).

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
graph; the app's classes come from the `lit-element` re-export chain.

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
  back to its JS image-conversion path.
- `vendor/zip.js` — `@zip.js/zip.js` `^2.7.52` build
- `vendor/fflate.js` — `fflate` `^0.8.2` build

### CSP lockstep

Every URL in all three closures (including all dynamically imported
targets and runtime-fetched assets) is served from
`cdn.jsdelivr.net`; no import escapes to another host. The CSP in
`index.html` therefore needs no host beyond `https://cdn.jsdelivr.net`
in `script-src`, `worker-src`, and `connect-src`.

### Test fixture privacy

`make setup` copies `/home/mh21/Documents/Ebooks/metadata.db` to
`tests/metadata.db`. The copy is **gitignored and never committed**:
it contains personal blurbs and reading positions.
