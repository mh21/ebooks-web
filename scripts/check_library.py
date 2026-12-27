# Calibre Check Library, run headlessly against the library db in
# read-only mode: calibre's own CheckLibrary class (the exact code
# behind the GUI's Check Library dialog) driven through a sqlite
# adapter opened with mode=ro, so the verification itself cannot
# mutate the library. Run via `make check-library` (calibre-debug
# supplies the calibre imports).
#
# calibre reports every non-calibre root file as an "Invalid author"
# (the live .htaccess has sat in that category for as long as the
# library has been synced), so the pass criterion for a deploy review
# is that the three app files appear there and nothing else changes:
# no new book-level findings, no count drift in the other categories.

import sqlite3
import sys

LIB = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("EBOOKS_LIBRARY")
if not LIB:
    sys.exit(
        "EBOOKS_LIBRARY is not set — copy .envrc.example to .envrc "
        "(direnv) or export it"
    )

con = sqlite3.connect(f"file:{LIB}/metadata.db?mode=ro", uri=True)


class ReadOnlyDb:
    """The metadata.db surface CheckLibrary consumes, read-only."""

    is_case_sensitive = True  # Linux library

    def all_authors(self):
        return con.execute("SELECT id, name FROM authors").fetchall()

    def all_ids(self):
        return [row[0] for row in con.execute("SELECT id FROM books")]

    def path(self, id_, index_is_id=True):
        row = con.execute("SELECT path FROM books WHERE id=?", (id_,)).fetchone()
        return row[0] if row else None

    def format_files(self, id_, index_is_id=True):
        return con.execute(
            "SELECT name, format FROM data WHERE book=?", (id_,)
        ).fetchall()

    def has_cover(self, id_):
        row = con.execute(
            "SELECT has_cover FROM books WHERE id=?", (id_,)
        ).fetchone()
        return bool(row[0]) if row else False


from calibre.library.check_library import CheckLibrary, CHECKS

checker = CheckLibrary(LIB, ReadOnlyDb())
checker.scan_library([], [])

# Root-level findings are what a deploy changes; show them in full.
ROOT_LEVEL = {"invalid_authors", "extra_authors"}

for attr, label, can_delete, can_fix in CHECKS:
    items = getattr(checker, attr, [])
    print(f"{label}: {len(items)}")
    if attr in ROOT_LEVEL:
        for item in items:
            print(f"    {item}")
    else:
        for item in items[:5]:
            print(f"    {item}")
        if len(items) > 5:
            print(f"    ... and {len(items) - 5} more")
