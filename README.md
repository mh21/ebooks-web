# ebooks-web

A static, build-free web catalog for a Calibre library with an
embedded in-browser reader. The deployed artifact is three files —
`index.html`, `app.js`, `query.js` — copied into the library root;
all libraries load from CDN pins. The page fetches the library's
`metadata.db` in the browser via sql.js (SQLite WebAssembly), builds
the catalog client-side, and renders books with foliate-js.

## Layout

| Path | Role | Deployed |
|---|---|---|
| `index.html` | Markup, CSP meta as first element of `<head>`, no inline script | yes |
| `app.js` | Lit application | yes |
| `query.js` | Pure db → records extraction + blurb sanitizer | yes |
| `tests/` | Node test suite (linkedom and sql.js as dev tooling) | no |

## Development

```sh
make setup   # npm install + copy the live metadata.db into tests/ (gitignored)
make test    # node --test tests/
make smoke   # stub — the Playwright suite arrives with the app wave
make deploy  # stub — gated behind the pre-deploy review panel
```

Node ≥ 20 is required for the dev tooling (`node --test`).

### Test fixture privacy

`make setup` copies `/home/mh21/Documents/Ebooks/metadata.db` to
`tests/metadata.db`. The copy is **gitignored and never committed**:
it contains personal blurbs and reading positions.
