# Tests

Node test suite, run with `make test` (`node --test tests/`).

`make setup` copies the live library database to `tests/metadata.db`.
The copy is **gitignored and never committed**: it contains personal
blurbs and reading positions.
