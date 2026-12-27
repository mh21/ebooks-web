# Tests

Node test suite, run with `make test` (`node --test`, which discovers
`tests/test-*.js`).

`make setup` copies the live library database to `tests/metadata.db`.
The copy is **gitignored and never committed**: it contains personal
blurbs and reading positions.
