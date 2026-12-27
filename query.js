// metadata.db → catalog records for the ebooks-web page.
//
// buildRecords/buildFacets/sanitizeBlurb are pure and node-testable;
// loadDb is browser glue that app.js drives with the CDN-pinned
// sql.js (`SQL_JS_URL`).

/**
 * One readable format of a book, from the `data` table.
 * @typedef {object} FormatEntry
 * @property {string} format Uppercase format name (EPUB, MOBI, …).
 * @property {string} name Per-format file basename (`data.name`).
 * @property {number} size On-disk byte size (`data.uncompressed_size`).
 * @property {boolean} renderable Whether the reader opens this format.
 */

/**
 * A book assembled from the books row and every link table.
 * @typedef {object} BookRecord
 * @property {number} id
 * @property {string} uuid
 * @property {string} title
 * @property {string} sort
 * @property {string[]} authors Display order: books_authors_link order.
 * @property {string} author_sort Calibre's sort key for the author list.
 * @property {string|null} series Singular (books_series_link is UNIQUE(book)).
 * @property {number} series_index
 * @property {string[]} tags Alphabetical, case-insensitive.
 * @property {number} rating Stars 0–5 (ratings.rating / 2; no link = 0).
 * @property {string|null} timestamp T-normalized ISO string.
 * @property {string|null} pubdate T-normalized; null before 1970.
 * @property {string|null} publisher Singular (books_publishers_link is UNIQUE(book)).
 * @property {string[]} languages lang codes in item_order.
 * @property {Record<string, string>} identifiers type → val.
 * @property {string|null} blurb Raw comments.text; null when absent.
 * @property {string} path Library-relative directory (`books.path`).
 * @property {FormatEntry[]} formats Preference-sorted; ORIGINAL_* hidden.
 * @property {boolean} has_cover
 * @property {number|null} size_hint Byte size of the preferred format.
 * @property {string} search_key Folded title + authors + series + tags.
 */

/**
 * Distinct-book counts per facet value.
 * @typedef {object} Facets
 * @property {Record<string, number>} authors
 * @property {Record<string, number>} series
 * @property {Record<string, number>} tags
 * @property {Record<string, number>} formats
 */

/** Pinned CDN URL of the sql.js ESM build (single script host for the CSP). */
export const SQL_JS_URL = "https://cdn.jsdelivr.net/npm/sql.js@1.17.0/+esm";
const SQL_WASM_DIR = "https://cdn.jsdelivr.net/npm/sql.js@1.17.0/dist/";

/**
 * Fetch the library database and open it with sql.js.
 * Throws when the fetch fails, the body is empty, or the bytes are not
 * a readable SQLite database; the app renders its error banner.
 * @param {typeof import('sql.js')} initSqlJs
 * @param {string} [url] Relative URL of the database file.
 * @returns {Promise<import('sql.js').Database>}
 */
export async function loadDb(initSqlJs, url = "metadata.db") {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok)
    throw new Error(`Fetching ${url} failed: HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0)
    throw new Error(`Fetching ${url} returned an empty body`);
  // Transparent gzip/chunked responses shrink or drop Content-Length;
  // only compare when the response carries no Content-Encoding, and
  // only as a warning.
  if (!response.headers.get("content-encoding")) {
    const header = response.headers.get("content-length");
    const declared = header == null ? Number.NaN : Number(header);
    if (Number.isFinite(declared) && declared !== buffer.byteLength) {
      console.warn(
        `${url}: Content-Length ${declared}, received ${buffer.byteLength} bytes`,
      );
    }
  }
  const SQL = await initSqlJs({ locateFile: (file) => SQL_WASM_DIR + file });
  try {
    return new SQL.Database(new Uint8Array(buffer));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${url} is not a readable SQLite database: ${detail}`, {
      cause: error,
    });
  }
}

/** Renderable formats in preference order; everything else is download-only. */
export const FORMAT_PREFERENCE = ["EPUB", "AZW3", "AZW", "MOBI", "FB2", "PDF"];
const RENDERABLE_RANK = new Map(
  FORMAT_PREFERENCE.map((format, index) => [format, index]),
);
const ORIGINAL_PREFIX = "ORIGINAL_";

/**
 * Yield each result row of a statement as an object keyed by column.
 * sql.js types the values as SqlValue; the caller knows its columns,
 * so the boundary is loosened here on purpose.
 * @param {import('sql.js').Database} db
 * @param {string} sql
 * @returns {Generator<Record<string, any>>}
 */
function* rows(db, sql) {
  const stmt = db.prepare(sql);
  try {
    while (stmt.step())
      yield /** @type {Record<string, any>} */ (stmt.getAsObject());
  } finally {
    stmt.free();
  }
}

/**
 * @param {string|null} value
 * @returns {string|null}
 */
function normalizeDate(value) {
  return value == null ? null : String(value).replace(" ", "T");
}

/**
 * @param {string|null} value
 * @returns {string|null}
 */
function pubdateOrNull(value) {
  const normalized = normalizeDate(value);
  if (normalized == null) return null;
  // Invalid dates and calibre's pre-1970 placeholders (0101-01-01 …)
  // both yield time < 0; the drawer omits the date line for those.
  return new Date(normalized).getTime() >= 0 ? normalized : null;
}

/**
 * Fold text for substring search: NFKD, strip combining marks,
 * lowercase — locale-invariant (no toLocaleLowerCase).
 * @param {string|null} [text]
 * @returns {string}
 */
export function normalizeSearch(text) {
  return text == null
    ? ""
    : String(text).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Assemble the full catalog from one pass per table.
 * @param {import('sql.js').Database} db
 * @returns {BookRecord[]}
 */
export function buildRecords(db) {
  /** @type {Map<number, BookRecord>} */
  const records = new Map();
  for (const book of rows(
    db,
    `SELECT id, uuid, title, sort, timestamp, pubdate,
            series_index, author_sort, path, has_cover FROM books`,
  )) {
    records.set(book.id, {
      id: book.id,
      uuid: book.uuid,
      title: book.title,
      sort: book.sort,
      authors: [],
      author_sort: book.author_sort,
      series: null,
      series_index: book.series_index,
      tags: [],
      rating: 0,
      timestamp: normalizeDate(book.timestamp),
      pubdate: pubdateOrNull(book.pubdate),
      publisher: null,
      languages: [],
      identifiers: {},
      blurb: null,
      path: book.path,
      formats: [],
      has_cover: !!book.has_cover,
      size_hint: null,
      search_key: "",
    });
  }

  for (const { book, name } of rows(
    db,
    `SELECT l.book AS book, a.name AS name
            FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id`,
  )) {
    records.get(book)?.authors.push(name);
  }
  for (const { book, name } of rows(
    db,
    `SELECT l.book AS book, s.name AS name
            FROM books_series_link l JOIN series s ON s.id = l.series`,
  )) {
    const record = records.get(book);
    if (record) record.series = name;
  }
  for (const { book, name } of rows(
    db,
    `SELECT l.book AS book, p.name AS name
            FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher`,
  )) {
    const record = records.get(book);
    if (record) record.publisher = name;
  }
  for (const { book, name } of rows(
    db,
    `SELECT l.book AS book, t.name AS name
            FROM books_tags_link l JOIN tags t ON t.id = l.tag
            ORDER BY t.name COLLATE NOCASE`,
  )) {
    records.get(book)?.tags.push(name);
  }
  for (const { book, text } of rows(db, "SELECT book, text FROM comments")) {
    const record = records.get(book);
    if (record && text != null) record.blurb = String(text);
  }
  for (const { book, format, name, uncompressed_size } of rows(
    db,
    "SELECT book, format, name, uncompressed_size FROM data",
  )) {
    const record = records.get(book);
    if (!record) continue;
    const upper = format.toUpperCase();
    if (upper.startsWith(ORIGINAL_PREFIX)) continue;
    record.formats.push({
      format: upper,
      name,
      size: uncompressed_size,
      renderable: RENDERABLE_RANK.has(upper),
    });
  }
  for (const { book, type, val } of rows(
    db,
    "SELECT book, type, val FROM identifiers",
  )) {
    const record = records.get(book);
    if (record) record.identifiers[type] = val;
  }
  for (const { book, lang_code } of rows(
    db,
    `SELECT l.book AS book, lg.lang_code AS lang_code
            FROM books_languages_link l JOIN languages lg ON lg.id = l.lang_code
            ORDER BY l.book, l.item_order`,
  )) {
    records.get(book)?.languages.push(lang_code);
  }
  for (const { book, rating } of rows(
    db,
    `SELECT l.book AS book, r.rating AS rating
            FROM books_ratings_link l JOIN ratings r ON r.id = l.rating`,
  )) {
    const record = records.get(book);
    if (record) record.rating = rating / 2;
  }

  for (const record of records.values()) {
    const rank = (/** @type {FormatEntry} */ entry) =>
      RENDERABLE_RANK.get(entry.format) ?? RENDERABLE_RANK.size;
    record.formats.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.format < b.format ? -1 : a.format > b.format ? 1 : 0),
    );
    record.size_hint = record.formats[0]?.size ?? null;
    record.search_key = normalizeSearch(
      [record.title, ...record.authors, record.series, ...record.tags]
        .filter(Boolean)
        .join(" "),
    );
  }
  return [...records.values()];
}

/**
 * @param {BookRecord[]} records
 * @returns {Facets}
 */
export function buildFacets(records) {
  const facets = { authors: {}, series: {}, tags: {}, formats: {} };
  const count = (
    /** @type {Record<string, number>} */ group,
    /** @type {string} */ key,
  ) => {
    group[key] = (group[key] ?? 0) + 1;
  };
  // Each book counts once per facet value it carries: a book with
  // EPUB+MOBI+PDF appears once in each of those format facets.
  for (const record of records) {
    for (const author of record.authors) count(facets.authors, author);
    if (record.series != null) count(facets.series, record.series);
    for (const tag of record.tags) count(facets.tags, tag);
    for (const { format } of record.formats) count(facets.formats, format);
  }
  return facets;
}

/**
 * The highest-preference renderable format, or null for download-only books.
 * @param {BookRecord} record
 * @returns {FormatEntry|null}
 */
export function preferredFormat(record) {
  return record.formats.find((entry) => entry.renderable) ?? null;
}

/**
 * Encode each path segment separately — paths contain #, &, spaces,
 * apostrophes, and parentheses, and encodeURI would leave # and & raw.
 * @param {string} path
 * @returns {string}
 */
const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

/**
 * URL of one format file: <path>/<name>.<format lowercase>.
 * @param {Pick<BookRecord, 'path'>} record
 * @param {Pick<FormatEntry, 'format' | 'name'>} entry
 * @returns {string}
 */
export function bookUrl(record, entry) {
  return `${encodePath(record.path)}/${encodeURIComponent(entry.name)}.${entry.format.toLowerCase()}`;
}

/**
 * Cover URL, or null when the book has none (placeholder tile then).
 * @param {Pick<BookRecord, 'path' | 'has_cover'>} record
 * @returns {string|null}
 */
export function coverUrl(record) {
  return record.has_cover ? `${encodePath(record.path)}/cover.jpg` : null;
}

const ALLOWED_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "LI",
  "EM",
  "STRONG",
  "I",
  "B",
  "BLOCKQUOTE",
  "BR",
  "HR",
  "A",
]);
const DROP_WITH_CONTENT = new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "LINK",
  "META",
  "BASE",
  "TITLE",
  "SVG",
  "MATH",
  "NOSCRIPT",
  "TEMPLATE",
  "TEXTAREA",
  "APPLET",
  "INPUT",
  "BUTTON",
  "SELECT",
  "OPTION",
]);
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/**
 * Sanitize a blurb to the allowlisted subset. The DOM implementation
 * is injected so node tests run the same code under linkedom; the
 * parameter is not named DOMParser because that would shadow the
 * global its type refers to.
 * @param {string|null} html
 * @param {typeof DOMParser} Parser
 * @returns {string|null}
 */
export function sanitizeBlurb(html, Parser) {
  if (html == null) return null;
  // Browsers always build <html><head><body> and place the content in
  // body; linkedom instead makes the parsed wrapper the document
  // element. Wrapping the input in <body> gives both engines one
  // element that owns the whole content.
  const doc = new Parser().parseFromString(
    `<body>${String(html)}</body>`,
    "text/html",
  );
  const root =
    doc.documentElement?.nodeName === "HTML" ? doc.body : doc.documentElement;
  if (!root) return "";
  cleanElement(root);
  return root.innerHTML;
}

/**
 * @param {Element} element
 * @returns {void}
 */
function cleanElement(element) {
  for (const node of [...element.childNodes]) {
    if (node.nodeType === ELEMENT_NODE) {
      // toUpperCase: SVG/MathML elements report lowercase tag names
      // in HTML documents; without it the foreign-content drop and
      // allowlist checks miss and script source unwraps into text.
      const child = /** @type {Element} */ (node);
      const tag = child.tagName.toUpperCase();
      if (DROP_WITH_CONTENT.has(tag)) {
        child.remove();
      } else if (ALLOWED_TAGS.has(tag)) {
        cleanAttributes(child);
        cleanElement(child);
      } else {
        // Everything else unwraps: benign wrappers (div, span,
        // i, table parts) and form keep their children, void
        // elements (img, video) simply vanish.
        cleanElement(child);
        for (const grandchild of [...child.childNodes]) {
          element.insertBefore(grandchild, child);
        }
        child.remove();
      }
    } else if (node.nodeType !== TEXT_NODE) {
      node.remove();
    }
  }
}

/**
 * @param {Element} element
 * @returns {void}
 */
function cleanAttributes(element) {
  const href = element.tagName === "A" ? element.getAttribute("href") : null;
  for (const { name } of [...element.attributes]) element.removeAttribute(name);
  if (href != null && safeHref(href)) element.setAttribute("href", href.trim());
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function safeHref(value) {
  try {
    return SAFE_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}
