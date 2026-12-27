import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import initSqlJs from "sql.js";
import {
  FORMAT_PREFERENCE,
  buildFacets,
  buildRecords,
  bookUrl,
  coverUrl,
  normalizeSearch,
  preferredFormat,
} from "../query.js";

const DB_PATH = new URL("./metadata.db", import.meta.url);
if (!existsSync(DB_PATH)) {
  console.error(
    "tests/metadata.db is missing — run `make setup` to copy it from the library",
  );
  process.exit(1);
}

const SQL = await initSqlJs();
const db = new SQL.Database(readFileSync(DB_PATH));

function sqlRows(statement, params = []) {
  const stmt = db.prepare(statement);
  const out = [];
  try {
    stmt.bind(params);
    while (stmt.step()) out.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return out;
}

const sqlRow = (statement, params) => sqlRows(statement, params)[0];

const records = buildRecords(db);
const byId = new Map(records.map((record) => [record.id, record]));
const facets = buildFacets(records);

test("book count matches SQL", () => {
  assert.equal(records.length, sqlRow("SELECT COUNT(*) AS n FROM books").n);
});

test("fully-specified sample record matches its SQL joins", () => {
  const candidates = sqlRows(`SELECT b.id AS id FROM books b
        JOIN books_ratings_link brl ON brl.book = b.id
        JOIN ratings rt ON rt.id = brl.rating
        JOIN books_series_link bsl ON bsl.book = b.id
        JOIN books_publishers_link bpl ON bpl.book = b.id
        JOIN comments c ON c.book = b.id
        WHERE rt.rating > 0 AND b.has_cover = 1
          AND (SELECT COUNT(*) FROM data d
               WHERE d.book = b.id AND d.format NOT LIKE 'ORIGINAL_%') > 1
          AND (SELECT COUNT(*) FROM identifiers i WHERE i.book = b.id) > 0
          AND (SELECT COUNT(*) FROM books_languages_link l WHERE l.book = b.id) > 0
        ORDER BY b.id LIMIT 1`);
  assert.ok(candidates.length > 0, "library has a fully-specified book");
  const { id } = candidates[0];
  const record = byId.get(id);
  assert.ok(record, `book ${id} has a record`);

  const expected = sqlRow(
    `SELECT b.title AS title, b.sort AS sort, b.uuid AS uuid,
            b.series_index AS series_index, b.author_sort AS author_sort, b.timestamp AS timestamp,
            rt.rating AS raw_rating, s.name AS series, p.name AS publisher
        FROM books b
        JOIN books_ratings_link brl ON brl.book = b.id
        JOIN ratings rt ON rt.id = brl.rating
        JOIN books_series_link bsl ON bsl.book = b.id JOIN series s ON s.id = bsl.series
        JOIN books_publishers_link bpl ON bpl.book = b.id JOIN publishers p ON p.id = bpl.publisher
        WHERE b.id = ?`,
    [id],
  );
  assert.equal(record.title, expected.title);
  assert.equal(record.sort, expected.sort);
  assert.equal(record.uuid, expected.uuid);
  assert.equal(record.series_index, expected.series_index);
  assert.equal(record.author_sort, expected.author_sort);
  assert.equal(record.timestamp, expected.timestamp.replace(" ", "T"));
  assert.equal(record.series, expected.series, "series is a singular string");
  assert.equal(
    record.publisher,
    expected.publisher,
    "publisher is a singular string",
  );
  assert.equal(
    record.rating,
    expected.raw_rating / 2,
    "stars = ratings.rating / 2",
  );
  assert.equal(
    record.blurb,
    sqlRow("SELECT text FROM comments WHERE book = ?", [id]).text,
  );
  assert.equal(record.has_cover, true);

  assert.deepEqual(
    record.authors,
    sqlRows(
      `SELECT a.name AS name FROM authors a
        JOIN books_authors_link l ON l.author = a.id WHERE l.book = ? ORDER BY l.id`,
      [id],
    ).map((row) => row.name),
  );
  assert.deepEqual(
    record.tags,
    sqlRows(
      `SELECT t.name AS name FROM tags t
        JOIN books_tags_link l ON l.tag = t.id WHERE l.book = ?
        ORDER BY t.name COLLATE NOCASE`,
      [id],
    ).map((row) => row.name),
  );
  assert.deepEqual(
    record.languages,
    sqlRows(
      `SELECT lg.lang_code AS lang_code FROM languages lg
        JOIN books_languages_link l ON l.lang_code = lg.id
        WHERE l.book = ? ORDER BY l.item_order`,
      [id],
    ).map((row) => row.lang_code),
  );
  assert.deepEqual(
    record.identifiers,
    Object.fromEntries(
      sqlRows("SELECT type, val FROM identifiers WHERE book = ?", [id]).map(
        (row) => [row.type, row.val],
      ),
    ),
  );
});

test("ratings: stars = rating / 2, missing link = 0", () => {
  const rated = sqlRows(`SELECT l.book AS book, r.rating AS rating
        FROM books_ratings_link l JOIN ratings r ON r.id = l.rating`);
  for (const { book, rating } of rated)
    assert.equal(byId.get(book).rating, rating / 2);
  assert.equal(records.filter((r) => r.rating > 0).length, rated.length);
  assert.equal(
    records.filter((r) => r.rating === 0).length,
    records.length - rated.length,
  );
  for (const record of records)
    assert.ok(
      record.rating >= 0 && record.rating <= 5,
      `rating out of range: ${record.rating}`,
    );
});

test("series and publisher are singular", () => {
  assert.equal(
    records.filter((r) => r.series != null).length,
    sqlRow("SELECT COUNT(*) AS n FROM books_series_link").n,
  );
  assert.equal(
    records.filter((r) => r.publisher != null).length,
    sqlRow("SELECT COUNT(*) AS n FROM books_publishers_link").n,
  );
  for (const record of records) {
    assert.ok(record.series === null || typeof record.series === "string");
    assert.ok(
      record.publisher === null || typeof record.publisher === "string",
    );
  }
});

test("formats: ORIGINAL_* hidden, preference order, download-only flagged", () => {
  const rank = (entry) => {
    const index = FORMAT_PREFERENCE.indexOf(entry.format);
    return index === -1 ? FORMAT_PREFERENCE.length : index;
  };
  assert.equal(
    records.reduce((sum, r) => sum + r.formats.length, 0),
    sqlRow("SELECT COUNT(*) AS n FROM data WHERE format NOT LIKE 'ORIGINAL_%'")
      .n,
  );
  for (const record of records) {
    for (const entry of record.formats) {
      assert.ok(!entry.format.startsWith("ORIGINAL_"));
      assert.equal(entry.renderable, FORMAT_PREFERENCE.includes(entry.format));
    }
    for (let i = 1; i < record.formats.length; i++) {
      const a = record.formats[i - 1];
      const b = record.formats[i];
      assert.ok(
        rank(a) < rank(b) || (rank(a) === rank(b) && a.format <= b.format),
        `${record.title}: ${a.format} must sort before ${b.format}`,
      );
    }
    assert.equal(record.size_hint, record.formats[0]?.size ?? null);
  }

  const epubAndPdf = sqlRows(`SELECT book FROM data WHERE format = 'EPUB'
        INTERSECT SELECT book FROM data WHERE format = 'PDF'`);
  assert.ok(epubAndPdf.length > 0, "library has an EPUB+PDF book");
  for (const { book } of epubAndPdf.slice(0, 10)) {
    assert.equal(
      preferredFormat(byId.get(book))?.format,
      "EPUB",
      "EPUB beats PDF",
    );
  }

  const downloadOnly = sqlRows(`SELECT b.id AS id FROM books b WHERE NOT EXISTS
        (SELECT 1 FROM data d WHERE d.book = b.id
         AND d.format IN ('EPUB', 'AZW3', 'AZW', 'MOBI', 'FB2', 'PDF'))`);
  assert.ok(downloadOnly.length > 0, "library has download-only books");
  for (const { id } of downloadOnly) {
    const record = byId.get(id);
    assert.equal(preferredFormat(record), null);
    assert.ok(record.formats.length > 0);
    assert.ok(record.formats.every((entry) => !entry.renderable));
  }
});

test("bookUrl encodes each path segment separately", () => {
  const record = { path: "Müller/Love & War #3", has_cover: true };
  const entry = { format: "EPUB", name: "O'Brien's Märchen" };
  assert.equal(
    bookUrl(record, entry),
    "M%C3%BCller/Love%20%26%20War%20%233/O'Brien's%20M%C3%A4rchen.epub",
  );
  assert.equal(
    bookUrl({ path: "a", has_cover: true }, { format: "PDF", name: "b" }),
    "a/b.pdf",
  );

  for (const rec of records) {
    for (const entry of rec.formats) {
      const url = bookUrl(rec, entry);
      assert.ok(!/[ #&?]/.test(url), `raw special character in ${url}`);
      assert.equal(
        decodeURIComponent(url),
        `${rec.path}/${entry.name}.${entry.format.toLowerCase()}`,
      );
    }
  }

  const hashPathCount = sqlRow(
    "SELECT COUNT(*) AS n FROM books WHERE path LIKE '%#%'",
  ).n;
  const hashNameCount = sqlRow(
    "SELECT COUNT(*) AS n FROM data WHERE name LIKE '%#%'",
  ).n;
  assert.ok(
    hashPathCount > 0 && hashNameCount > 0,
    "library has # in path and name",
  );
  for (const rec of records.filter((r) => r.path.includes("#"))) {
    const url = bookUrl(rec, rec.formats[0]);
    assert.ok(url.includes("%23") && !url.includes("#"), url);
  }
});

test("coverUrl gates on has_cover and tracks the path", () => {
  assert.equal(
    records.filter((r) => !r.has_cover).length,
    sqlRow("SELECT COUNT(*) AS n FROM books WHERE has_cover = 0").n,
  );
  for (const record of records) {
    const url = coverUrl(record);
    if (record.has_cover) {
      assert.ok(url.endsWith("/cover.jpg"));
      assert.equal(decodeURIComponent(url), `${record.path}/cover.jpg`);
    } else {
      assert.equal(url, null);
    }
  }
});

test("timestamp is T-normalized, pre-1970 pubdate is null", () => {
  const stamps = new Map(
    sqlRows("SELECT id, timestamp FROM books").map((row) => [
      row.id,
      row.timestamp,
    ]),
  );
  const pubdates = new Map(
    sqlRows("SELECT id, pubdate FROM books").map((row) => [
      row.id,
      row.pubdate,
    ]),
  );
  for (const record of records) {
    assert.equal(record.timestamp, stamps.get(record.id).replace(" ", "T"));
    assert.ok(!record.timestamp.includes(" "), record.timestamp);
    const rawPub = pubdates.get(record.id).replace(" ", "T");
    if (new Date(rawPub).getTime() >= 0) {
      assert.equal(record.pubdate, rawPub);
    } else {
      assert.equal(record.pubdate, null);
    }
  }
  assert.equal(
    records.filter((r) => r.pubdate === null).length,
    sqlRow("SELECT COUNT(*) AS n FROM books WHERE pubdate < '1970-01-01'").n,
  );
});

test("search keys fold NFKD, strip marks, lowercase", () => {
  assert.equal(normalizeSearch("İstanbul"), "istanbul");
  assert.equal(normalizeSearch("Müller Café"), "muller cafe");
  assert.equal(normalizeSearch("naïve"), "naive");
  assert.equal(normalizeSearch(null), "");
  const diacritic = records.find(
    (r) => normalizeSearch(r.title) !== r.title.toLowerCase(),
  );
  // The fold canary only applies to libraries that carry a
  // diacritic title (the real library does; the example library's
  // public-domain shelf happens not to). The search-key invariant
  // below always applies.
  for (const record of records) {
    const expected = normalizeSearch(
      [record.title, ...record.authors, record.series, ...record.tags]
        .filter(Boolean)
        .join(" "),
    );
    assert.equal(record.search_key, expected);
  }
  if (diacritic) {
    assert.ok(diacritic.search_key.includes(normalizeSearch(diacritic.title)));
  }
});

test("blurbs are null-safe", () => {
  assert.equal(
    records.filter((r) => r.blurb !== null).length,
    sqlRow("SELECT COUNT(*) AS n FROM comments").n,
  );
  const texts = new Map(
    sqlRows("SELECT book, text FROM comments").map((row) => [
      row.book,
      row.text,
    ]),
  );
  for (const record of records)
    assert.equal(record.blurb, texts.get(record.id) ?? null);
});

test("identifiers map type → val", () => {
  assert.equal(
    records.reduce((sum, r) => sum + Object.keys(r.identifiers).length, 0),
    sqlRow("SELECT COUNT(*) AS n FROM identifiers").n,
  );
});

test("languages follow item_order", () => {
  assert.equal(
    records.reduce((sum, r) => sum + r.languages.length, 0),
    sqlRow("SELECT COUNT(*) AS n FROM books_languages_link").n,
  );
  const ordered = sqlRows(`SELECT l.book AS book, lg.lang_code AS lang_code
        FROM books_languages_link l JOIN languages lg ON lg.id = l.lang_code
        ORDER BY l.book, l.item_order`);
  const grouped = new Map();
  for (const { book, lang_code } of ordered) {
    grouped.set(book, [...(grouped.get(book) ?? []), lang_code]);
  }
  for (const record of records)
    assert.deepEqual(record.languages, grouped.get(record.id) ?? []);
});

test("authors follow books_authors_link order (calibre display order)", () => {
  const ordered =
    sqlRows(`SELECT l.book AS book, a.name AS name FROM books_authors_link l
        JOIN authors a ON a.id = l.author ORDER BY l.book, l.id`);
  const grouped = new Map();
  for (const { book, name } of ordered) {
    grouped.set(book, [...(grouped.get(book) ?? []), name]);
  }
  for (const record of records)
    assert.deepEqual(record.authors, grouped.get(record.id) ?? []);
  const multi = records.filter((r) => r.authors.length > 1);
  assert.ok(multi.length > 0, "library has multi-author books");
  assert.ok(
    multi.some(
      (r) =>
        JSON.stringify(r.authors) !== JSON.stringify([...r.authors].sort()),
    ),
    "link order differs from sorted order somewhere, so this test can detect a wrong order",
  );
});

test("facets count distinct books per value", () => {
  for (const format of Object.keys(facets.formats)) {
    assert.equal(
      facets.formats[format],
      sqlRow("SELECT COUNT(DISTINCT book) AS n FROM data WHERE format = ?", [
        format,
      ]).n,
      `format facet ${format}`,
    );
  }
  for (const author of Object.keys(facets.authors).slice(0, 25)) {
    assert.equal(
      facets.authors[author],
      sqlRow(
        `SELECT COUNT(DISTINCT l.book) AS n
            FROM books_authors_link l JOIN authors a ON a.id = l.author
            WHERE a.name = ?`,
        [author],
      ).n,
      `author facet ${author}`,
    );
  }
  assert.equal(
    Object.keys(facets.authors).length,
    sqlRow(`SELECT COUNT(DISTINCT a.name) AS n
        FROM authors a JOIN books_authors_link l ON l.author = a.id`).n,
  );
  assert.equal(
    Object.keys(facets.series).length,
    sqlRow(`SELECT COUNT(DISTINCT s.name) AS n
        FROM series s JOIN books_series_link l ON l.series = s.id`).n,
  );
  assert.equal(
    Object.keys(facets.tags).length,
    sqlRow(`SELECT COUNT(DISTINCT t.name) AS n
        FROM tags t JOIN books_tags_link l ON l.tag = t.id`).n,
  );
});
