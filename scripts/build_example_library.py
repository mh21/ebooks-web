#!/usr/bin/env python3
"""Build the example calibre library for the GitHub Pages demo.

Reads a metadata-only manifest (titles, Project Gutenberg ids,
authors, tags, ratings, blurbs, series, formats, day-offsets) and
writes a real calibre-schema library into --out: metadata.db plus
Author/Title (id)/ directories with the fetched book files and
extracted covers. No book content is committed to the repo — this
script runs at deploy time in CI and locally into the gitignored
output directory.

Book files come from gutenberg.org, politely: sequential fetches
with a delay and retries. The previous deployment acts as the
cache: with --from <site-url>, every manifest entry present in the
previous deployment's books.lock is downloaded from there and
sha256-verified against the lock; hits are reused as-is, 404s and
absent entries fall through to gutenberg.org, and a sha mismatch
from either source fails the build loudly — content never drifts
silently. The lock is rewritten each build with the served hashes,
so Project Gutenberg only ever sees the diff of the shelf.

Project Gutenberg serves no PDFs; any manifest "pdf" format is
generated as a deterministic one-page title-page PDF, which is what
exercises the reader's fixed-layout path in the demo.
"""

import argparse
import datetime
import hashlib
import io
import json
import re
import shutil
import sqlite3
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
import zlib
from pathlib import Path

GUTENBERG_EPUB = "https://www.gutenberg.org/ebooks/{id}.epub.images"
GUTENBERG_TXT = "https://www.gutenberg.org/cache/epub/{id}/pg{id}.txt"
PG_URL = "https://www.gutenberg.org/ebooks/{id}"


def make_placeholder_png():
    """A solid mid-gray 8x12 PNG — the plain placeholder tile for
    EPUBs whose cover cannot be extracted. Browsers sniff image
    bytes, so the .jpg name still renders it."""
    width, height = 8, 12
    rows = b"".join(b"\x00" + b"\x8a\x8a\x8a" * width for _ in range(height))

    def chunk(tag, data):
        body = tag + data
        return (
            struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))
        )

    return b"".join(
        [
            b"\x89PNG\r\n\x1a\n",
            chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)),
            chunk(b"IDAT", zlib.compress(rows)),
            chunk(b"IEND", b""),
        ]
    )


PLACEHOLDER_IMAGE = make_placeholder_png()


def fail(message):
    print(f"build_example_library: ERROR: {message}", file=sys.stderr)
    sys.exit(1)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sort_title(title):
    """Calibre-style title sort: move a leading article to the end."""
    for article in ("The ", "A ", "An "):
        if title.startswith(article):
            return f"{title[len(article):]}, {article.strip()}"
    return title


def download(url, what, retries, timeout=60):
    """Fetch bytes with retries; None when the source says 404."""
    last_error = None
    for attempt in range(1, retries + 1):
        try:
            request = urllib.request.Request(
                url, headers={"User-Agent": "ebooks-web example-library builder"}
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            last_error = error
        except (urllib.error.URLError, TimeoutError) as error:
            last_error = error
        print(f"  fetch {what}: attempt {attempt}/{retries} failed: {last_error}")
        if attempt < retries:
            time.sleep(5 * attempt)
    fail(f"could not fetch {what} from {url}: {last_error}")


def must_download(url, what, retries):
    data = download(url, what, retries)
    if data is None:
        fail(f"404 fetching {what} from {url}")
    return data


def verify_epub_title(data, expected_title, what):
    """The downloaded EPUB must BE the manifest's book — Project
    Gutenberg ids shift and their search results drift, so a 200 on
    the URL proves nothing about the content."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            opf_names = [n for n in archive.namelist() if n.endswith(".opf")]
            if not opf_names:
                fail(f"{what}: no OPF inside the EPUB")
            opf = archive.read(opf_names[0]).decode("utf-8", "replace")
    except zipfile.BadZipFile as error:
        fail(f"{what}: not a valid EPUB ({error})")
    match = re.search(r"<dc:title[^>]*>([^<]+)</dc:title>", opf)
    if not match:
        fail(f"{what}: no dc:title in the OPF")
    got = match.group(1).lower()
    want = expected_title.lower()
    if want[:18] not in got and got[:18] not in want:
        fail(
            f"{what}: PG serves {match.group(1)!r}, manifest expects "
            f"{expected_title!r} — the id has drifted; fix the manifest"
        )


def verify_txt_title(data, expected_title, what):
    head = data[:4096].decode("utf-8", "replace").lower()
    words = [w for w in re.split(r"\W+", expected_title.lower()) if len(w) > 4][:3]
    if words and not any(w in head for w in words):
        fail(
            f"{what}: the plain text does not mention the manifest title "
            f"— the id has drifted; fix the manifest"
        )


def extract_cover(epub_bytes):
    """The cover image from an EPUB zip: the OPF cover declaration
    first, then the largest image in the archive."""
    with zipfile.ZipFile(io.BytesIO(epub_bytes)) as archive:
        names = set(archive.namelist())
        candidates = []
        if "META-INF/container.xml" in names:
            container = archive.read("META-INF/container.xml").decode("utf-8", "replace")
            if 'full-path="' in container:
                start = container.index('full-path="') + len('full-path="')
                opf_name = container[start : container.index('"', start)]
                if opf_name in names:
                    opf = archive.read(opf_name).decode("utf-8", "replace")
                    for piece in opf.replace("'", '"').split('"'):
                        if piece.endswith((".jpg", ".jpeg", ".png")):
                            base = opf_name.rsplit("/", 1)[0]
                            candidates.append(f"{base}/{piece}" if base else piece)
        candidates += [
            name for name in sorted(names)
            if "cover" in name.lower()
            and name.lower().endswith((".jpg", ".jpeg", ".png"))
        ]
        for name in candidates:
            if name in names:
                return archive.read(name)
        images = [
            (info.file_size, info.filename)
            for info in archive.infolist()
            if info.filename.lower().endswith((".jpg", ".jpeg", ".png"))
            and not info.is_dir()
        ]
        if images:
            return archive.read(max(images)[1])
    return None


def pdf_escape(text):
    return text.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")


def make_title_page_pdf(title, author):
    """A deterministic three-page PDF (a title page plus two text
    pages) with Helvetica text — pdf.js renders it, exercising the
    fixed-layout path and the page-N-of-M footer in the demo."""
    pages = [
        [
            f"BT /F1 24 Tf 72 700 Td ({pdf_escape(title)}) Tj ET",
            f"BT /F1 14 Tf 72 660 Td ({pdf_escape(author)}) Tj ET",
        ],
        [
            "BT /F1 18 Tf 72 740 Td (2) Tj ET",
            "BT /F1 12 Tf 72 700 Td (This page exists so the reader's) Tj ET",
            "BT /F1 12 Tf 72 680 Td (page navigation has somewhere to go.) Tj ET",
        ],
        [
            "BT /F1 18 Tf 72 740 Td (3) Tj ET",
            "BT /F1 10 Tf 72 90 Td (Example-library edition, generated by ebooks-web.) Tj ET",
        ],
    ]
    # Object layout: 1 catalog, 2 pages, then per page: page object,
    # contents object — with the shared font as object 4.
    objects = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>",
        3: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]"
        b" /Resources << /Font << /F1 4 0 R >> >> /Contents 9 0 R >>",
        4: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        5: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]"
        b" /Resources << /Font << /F1 4 0 R >> >> /Contents 10 0 R >>",
        6: None,  # placeholder to keep numbering obvious
        7: b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]"
        b" /Resources << /Font << /F1 4 0 R >> >> /Contents 11 0 R >>",
    }
    del objects[6]
    for number, lines in zip((9, 10, 11), pages):
        content = ("\n".join(lines) + "\n").encode("latin-1", "replace")
        objects[number] = (
            b"<< /Length "
            + str(len(content)).encode()
            + b" >>\nstream\n"
            + content
            + b"endstream"
        )
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for number in sorted(objects):
        offsets[number] = len(out)
        out += f"{number} 0 obj\n".encode() + objects[number] + b"\nendobj\n"
    size = max(objects) + 1
    xref = len(out)
    out += f"xref\n0 {size}\n".encode()
    out += b"0000000000 65535 f \n"
    for number in range(1, size):
        if number in offsets:
            out += f"{offsets[number]:010d} 00000 n \n".encode()
        else:
            out += b"0000000000 65535 f \n"
    out += (
        f"trailer\n<< /Size {size} /Root 1 0 R >>"
        f"\nstartxref\n{xref}\n%%EOF\n"
    ).encode()
    return bytes(out)


SCHEMA = """
CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, sort TEXT,
    timestamp TIMESTAMP, pubdate TIMESTAMP,
    series_index REAL NOT NULL DEFAULT 1.0, author_sort TEXT, uuid TEXT,
    has_cover BOOL NOT NULL DEFAULT 0, last_modified TIMESTAMP,
    path TEXT NOT NULL);
CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    sort TEXT, link TEXT NOT NULL DEFAULT '');
CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, author INTEGER NOT NULL);
CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    sort TEXT, link TEXT NOT NULL DEFAULT '');
CREATE TABLE books_series_link (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, series INTEGER NOT NULL);
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, tag INTEGER NOT NULL);
CREATE TABLE comments (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE publishers (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    sort TEXT, link TEXT NOT NULL DEFAULT '');
CREATE TABLE books_publishers_link (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, publisher INTEGER NOT NULL);
CREATE TABLE ratings (id INTEGER PRIMARY KEY, rating INTEGER);
CREATE TABLE books_ratings_link (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, rating INTEGER NOT NULL);
CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
    format TEXT NOT NULL, name TEXT NOT NULL,
    uncompressed_size INTEGER NOT NULL);
CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
    type TEXT NOT NULL, val TEXT NOT NULL);
CREATE TABLE languages (id INTEGER PRIMARY KEY, lang_code TEXT NOT NULL);
CREATE TABLE books_languages_link (id INTEGER PRIMARY KEY,
    book INTEGER NOT NULL, lang_code INTEGER NOT NULL,
    item_order INTEGER NOT NULL DEFAULT 0);
"""


def iso(date):
    return date.strftime("%Y-%m-%d %H:%M:%S+00:00")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", default="scripts/example_manifest.json")
    parser.add_argument("--out", default="example")
    parser.add_argument("--from", dest="from_url", default="",
                        help="previous deployment URL, reused as the fetch cache")
    parser.add_argument("--delay", type=float, default=2.0,
                        help="seconds between gutenberg.org fetches")
    parser.add_argument("--retries", type=int, default=3)
    args = parser.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    books = manifest["books"]
    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    # The previous deployment as cache: its books.lock.
    previous = {}
    if args.from_url:
        lock_bytes = download(
            args.from_url.rstrip("/") + "/books.lock",
            "previous books.lock",
            args.retries,
        )
        if lock_bytes is None:
            print("  no previous books.lock (first deployment); fetching fresh")
        else:
            previous = {
                (entry["pg_id"], entry["format"]): entry
                for entry in json.loads(lock_bytes)
            }
            print(f"  previous lock: {len(previous)} entries")

    now = datetime.datetime.now(datetime.timezone.utc)
    lock_entries = []
    print(f"building {len(books)} books into {out}/")

    for index, entry in enumerate(books, start=1):
        pg_id = entry["pg_id"]
        title = entry["title"]
        authors = entry["authors"]
        name = f"{title} - {' & '.join(authors)}"
        path = f"{entry['author_sort']}/{title} ({pg_id})"
        directory = out / path
        directory.mkdir(parents=True)
        print(f"[{index}/{len(books)}] {title}")

        cover = None
        for fmt in entry["formats"]:
            if fmt == "pdf":
                data = make_title_page_pdf(title, authors[0])
                (directory / f"{name}.pdf").write_bytes(data)
                continue
            url = (
                GUTENBERG_EPUB.format(id=pg_id)
                if fmt == "epub"
                else GUTENBERG_TXT.format(id=pg_id)
            )
            data = None
            lock_entry = previous.get((pg_id, fmt))
            if lock_entry:
                cached_url = (
                    args.from_url.rstrip("/")
                    + "/"
                    + urllib.parse.quote(lock_entry["path"])
                )
                data = download(
                    cached_url,
                    f"cached {fmt}",
                    args.retries,
                )
                if data is not None:
                    actual = sha256_bytes(data)
                    if actual != lock_entry["sha256"]:
                        fail(
                            f"sha256 mismatch for cached {fmt} of PG {pg_id}: "
                            f"lock {lock_entry['sha256']}, served {actual}"
                        )
                    print(f"  {fmt}: reused from previous deployment ({len(data)} bytes)")
            if data is None:
                data = must_download(url, f"{fmt} from gutenberg.org", args.retries)
                if lock_entry and sha256_bytes(data) != lock_entry["sha256"]:
                    fail(
                        f"sha256 drift for {fmt} of PG {pg_id}: lock says "
                        f"{lock_entry['sha256']}, gutenberg serves "
                        f"{sha256_bytes(data)}"
                    )
                if fmt == "epub":
                    verify_epub_title(data, title, f"PG {pg_id} {fmt}")
                else:
                    verify_txt_title(data, title, f"PG {pg_id} {fmt}")
                print(f"  {fmt}: fetched from gutenberg.org ({len(data)} bytes)")
                time.sleep(args.delay)
            (directory / f"{name}.{fmt}").write_bytes(data)
            lock_entries.append(
                {
                    "pg_id": pg_id,
                    "format": fmt,
                    "sha256": sha256_bytes(data),
                    "path": f"{path}/{name}.{fmt}",
                }
            )
            if fmt == "epub":
                try:
                    cover = extract_cover(data)
                except (zipfile.BadZipFile, KeyError):
                    cover = None

        if entry.get("has_cover", True):
            if cover is None and "epub" not in entry["formats"]:
                fail(f"{title} wants a cover but has no EPUB to extract it from")
            (directory / "cover.jpg").write_bytes(cover or PLACEHOLDER_IMAGE)
            if cover is None:
                print("  WARNING: cover extraction failed; placeholder written")

    # The database.
    db = sqlite3.connect(out / "metadata.db")
    db.executescript(SCHEMA)

    def value_row(table, name, sort):
        row = db.execute(
            f"SELECT id FROM {table} WHERE name = ?", (name,)
        ).fetchone()
        if row is None:
            if sort is None:
                cursor = db.execute(
                    f"INSERT INTO {table} (name) VALUES (?)", (name,)
                )
            else:
                cursor = db.execute(
                    f"INSERT INTO {table} (name, sort) VALUES (?, ?)", (name, sort)
                )
            row = (cursor.lastrowid,)
        return row[0]

    for entry in books:
        pg_id = entry["pg_id"]
        title = entry["title"]
        authors = entry["authors"]
        added = now - datetime.timedelta(days=entry["days_ago"])
        db.execute(
            "INSERT INTO books (id, title, sort, timestamp, pubdate,"
            " series_index, author_sort, uuid, has_cover, last_modified, path)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                pg_id,
                title,
                sort_title(title),
                iso(added),
                iso(datetime.datetime(
                    entry["pub_year"], 1, 1, tzinfo=datetime.timezone.utc
                )),
                entry.get("series", {}).get("index", 1.0),
                entry["author_sort"],
                str(uuid.uuid5(uuid.NAMESPACE_URL, PG_URL.format(id=pg_id))),
                1 if entry.get("has_cover", True) else 0,
                iso(now),
                f"{entry['author_sort']}/{title} ({pg_id})",
            ),
        )
        # Link rows insert in manifest order; ORDER BY id in the link
        # table is the display order — the Diary of a Nobody authors
        # are deliberately unsorted as the order canary.
        for author in authors:
            db.execute(
                "INSERT INTO books_authors_link (book, author) VALUES (?, ?)",
                (pg_id, value_row("authors", author, sort_title(author))),
            )
        if "series" in entry:
            db.execute(
                "INSERT INTO books_series_link (book, series) VALUES (?, ?)",
                (pg_id, value_row("series", entry["series"]["name"], sort_title(entry["series"]["name"]))),
            )
        if "publisher" in entry:
            db.execute(
                "INSERT INTO books_publishers_link (book, publisher) VALUES (?, ?)",
                (pg_id, value_row("publishers", entry["publisher"], sort_title(entry["publisher"]))),
            )
        for tag in entry.get("tags", []):
            db.execute(
                "INSERT INTO books_tags_link (book, tag) VALUES (?, ?)",
                (pg_id, value_row("tags", tag, None)),
            )
        if entry.get("blurb"):
            db.execute(
                "INSERT INTO comments (book, text) VALUES (?, ?)",
                (pg_id, entry["blurb"]),
            )
        if entry.get("rating"):
            row = db.execute(
                "SELECT id FROM ratings WHERE rating = ?", (entry["rating"] * 2,)
            ).fetchone()
            if row is None:
                cursor = db.execute(
                    "INSERT INTO ratings (rating) VALUES (?)",
                    (entry["rating"] * 2,),
                )
                row = (cursor.lastrowid,)
            db.execute(
                "INSERT INTO books_ratings_link (book, rating) VALUES (?, ?)",
                (pg_id, row[0]),
            )
        db.execute(
            "INSERT INTO identifiers (book, type, val) VALUES (?, 'gutenberg', ?)",
            (pg_id, str(pg_id)),
        )
        for order, code in enumerate(entry.get("languages", ["eng"])):
            lang_id = db.execute(
                "SELECT id FROM languages WHERE lang_code = ?", (code,)
            ).fetchone()
            if lang_id is None:
                cursor = db.execute(
                    "INSERT INTO languages (lang_code) VALUES (?)", (code,)
                )
                lang_id = (cursor.lastrowid,)
            db.execute(
                "INSERT INTO books_languages_link (book, lang_code, item_order)"
                " VALUES (?, ?, ?)",
                (pg_id, lang_id[0], order),
            )
        for fmt in entry["formats"]:
            name = f"{title} - {' & '.join(authors)}"
            size = (out / entry["author_sort"] / f"{title} ({pg_id})" / f"{name}.{fmt}").stat().st_size
            db.execute(
                "INSERT INTO data (book, format, name, uncompressed_size)"
                " VALUES (?, ?, ?, ?)",
                (pg_id, fmt.upper(), name, size),
            )
    db.commit()

    # Build assertions: the shelf must match the manifest exactly,
    # or the Pages deploy fails rather than serving a broken demo.
    book_count = db.execute("SELECT COUNT(*) FROM books").fetchone()[0]
    if book_count != len(books):
        fail(f"book count {book_count} != manifest {len(books)}")
    data_count = db.execute(
        "SELECT COUNT(*) FROM data WHERE format NOT LIKE 'ORIGINAL_%'"
    ).fetchone()[0]
    expected_data = sum(len(entry["formats"]) for entry in books)
    if data_count != expected_data:
        fail(f"data count {data_count} != manifest {expected_data}")
    if db.execute("SELECT COUNT(*) FROM books WHERE path LIKE '%#%'").fetchone()[0] == 0:
        fail("no # in any book path")
    if db.execute("SELECT COUNT(*) FROM data WHERE name LIKE '%#%'").fetchone()[0] == 0:
        fail("no # in any data name")
    if db.execute(
        "SELECT COUNT(*) FROM books b WHERE NOT EXISTS"
        " (SELECT 1 FROM data d WHERE d.book = b.id"
        " AND d.format IN ('EPUB','AZW3','AZW','MOBI','FB2','PDF'))"
    ).fetchone()[0] == 0:
        fail("no download-only book")
    if db.execute(
        "SELECT COUNT(*) FROM data d1 WHERE d1.format = 'EPUB' AND EXISTS"
        " (SELECT 1 FROM data d2 WHERE d2.book = d1.book AND d2.format = 'PDF')"
    ).fetchone()[0] == 0:
        fail("no EPUB+PDF book")
    if db.execute("SELECT COUNT(*) FROM books WHERE has_cover = 0").fetchone()[0] == 0:
        fail("no coverless book")
    if db.execute(
        "SELECT COUNT(*) FROM books_publishers_link"
    ).fetchone()[0] != sum(1 for e in books if "publisher" in e):
        fail("publisher link count mismatch")
    if db.execute(
        "SELECT COUNT(*) FROM books_series_link"
    ).fetchone()[0] != sum(1 for e in books if "series" in e):
        fail("series link count mismatch")
    if db.execute("SELECT COUNT(*) FROM books_ratings_link").fetchone()[0] != sum(
        1 for e in books if e.get("rating")
    ):
        fail("ratings link count mismatch")
    for entry in books:
        count = db.execute(
            "SELECT COUNT(*) FROM data WHERE book = ?", (entry["pg_id"],)
        ).fetchone()[0]
        if count != len(entry["formats"]):
            fail(f"{entry['title']}: {count} format rows, manifest has {len(entry['formats'])}")
    db.close()

    (out / "books.lock").write_text(
        json.dumps(lock_entries, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(f"built {len(books)} books, {len(lock_entries)} lock entries; assertions passed")


if __name__ == "__main__":
    main()
