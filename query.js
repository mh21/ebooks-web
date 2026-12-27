// metadata.db → catalog records for the ebooks-web page.
//
// buildRecords/buildFacets/sanitizeBlurb are pure and node-testable;
// loadDb is browser glue that app.js drives with the CDN-pinned
// sql.js (`SQL_JS_URL`).

export const SQL_JS_URL = 'https://cdn.jsdelivr.net/npm/sql.js@1.17.0/+esm'
const SQL_WASM_DIR = 'https://cdn.jsdelivr.net/npm/sql.js@1.17.0/dist/'

export async function loadDb(initSqlJs, url = 'metadata.db') {
    const response = await fetch(url, { cache: 'no-cache' })
    if (!response.ok) throw new Error(`Fetching ${url} failed: HTTP ${response.status}`)
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength === 0) throw new Error(`Fetching ${url} returned an empty body`)
    // Transparent gzip/chunked responses shrink or drop Content-Length;
    // only compare when the response carries no Content-Encoding, and
    // only as a warning.
    if (!response.headers.get('content-encoding')) {
        const header = response.headers.get('content-length')
        const declared = header == null ? Number.NaN : Number(header)
        if (Number.isFinite(declared) && declared !== buffer.byteLength) {
            console.warn(`${url}: Content-Length ${declared}, received ${buffer.byteLength} bytes`)
        }
    }
    const SQL = await initSqlJs({ locateFile: file => SQL_WASM_DIR + file })
    try {
        return new SQL.Database(new Uint8Array(buffer))
    } catch (error) {
        throw new Error(`${url} is not a readable SQLite database: ${error.message}`)
    }
}

export const FORMAT_PREFERENCE = ['EPUB', 'AZW3', 'AZW', 'MOBI', 'FB2', 'PDF']
const RENDERABLE_RANK = new Map(FORMAT_PREFERENCE.map((format, index) => [format, index]))
const ORIGINAL_PREFIX = 'ORIGINAL_'

function* rows(db, sql) {
    const stmt = db.prepare(sql)
    try {
        while (stmt.step()) yield stmt.getAsObject()
    } finally {
        stmt.free()
    }
}

function normalizeDate(value) {
    return value == null ? null : String(value).replace(' ', 'T')
}

function pubdateOrNull(value) {
    if (value == null) return null
    const normalized = normalizeDate(value)
    // Invalid dates and calibre's pre-1970 placeholders (0101-01-01 …)
    // both yield time < 0; the drawer omits the date line for those.
    return new Date(normalized).getTime() >= 0 ? normalized : null
}

export function normalizeSearch(text) {
    return text == null
        ? ''
        : String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

export function buildRecords(db) {
    const records = new Map()
    for (const book of rows(db, `SELECT id, uuid, title, sort, timestamp, pubdate,
            series_index, author_sort, path, has_cover FROM books`)) {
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
            search_key: '',
        })
    }

    for (const { book, name } of rows(db, `SELECT l.book AS book, a.name AS name
            FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id`)) {
        records.get(book)?.authors.push(name)
    }
    for (const { book, name } of rows(db, `SELECT l.book AS book, s.name AS name
            FROM books_series_link l JOIN series s ON s.id = l.series`)) {
        const record = records.get(book)
        if (record) record.series = name
    }
    for (const { book, name } of rows(db, `SELECT l.book AS book, p.name AS name
            FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher`)) {
        const record = records.get(book)
        if (record) record.publisher = name
    }
    for (const { book, name } of rows(db, `SELECT l.book AS book, t.name AS name
            FROM books_tags_link l JOIN tags t ON t.id = l.tag
            ORDER BY t.name COLLATE NOCASE`)) {
        records.get(book)?.tags.push(name)
    }
    for (const { book, text } of rows(db, 'SELECT book, text FROM comments')) {
        const record = records.get(book)
        if (record && text != null) record.blurb = String(text)
    }
    for (const { book, format, name, uncompressed_size } of
        rows(db, 'SELECT book, format, name, uncompressed_size FROM data')) {
        const record = records.get(book)
        if (!record || format.startsWith(ORIGINAL_PREFIX)) continue
        const upper = format.toUpperCase()
        record.formats.push({
            format: upper,
            name,
            size: uncompressed_size,
            renderable: RENDERABLE_RANK.has(upper),
        })
    }
    for (const { book, type, val } of rows(db, 'SELECT book, type, val FROM identifiers')) {
        const record = records.get(book)
        if (record) record.identifiers[type] = val
    }
    for (const { book, lang_code } of rows(db, `SELECT l.book AS book, lg.lang_code AS lang_code
            FROM books_languages_link l JOIN languages lg ON lg.id = l.lang_code
            ORDER BY l.book, l.item_order`)) {
        records.get(book)?.languages.push(lang_code)
    }
    for (const { book, rating } of rows(db, `SELECT l.book AS book, r.rating AS rating
            FROM books_ratings_link l JOIN ratings r ON r.id = l.rating`)) {
        const record = records.get(book)
        if (record) record.rating = rating / 2
    }

    for (const record of records.values()) {
        const rank = entry => RENDERABLE_RANK.get(entry.format) ?? RENDERABLE_RANK.size
        record.formats.sort((a, b) => rank(a) - rank(b)
            || (a.format < b.format ? -1 : a.format > b.format ? 1 : 0))
        record.size_hint = record.formats[0]?.size ?? null
        record.search_key = normalizeSearch(
            [record.title, ...record.authors, record.series, ...record.tags]
                .filter(Boolean).join(' '))
    }
    return [...records.values()]
}

export function buildFacets(records) {
    const facets = { authors: {}, series: {}, tags: {}, formats: {} }
    const count = (group, key) => { group[key] = (group[key] ?? 0) + 1 }
    // Each book counts once per facet value it carries: a book with
    // EPUB+MOBI+PDF appears once in each of those format facets.
    for (const record of records) {
        for (const author of record.authors) count(facets.authors, author)
        if (record.series != null) count(facets.series, record.series)
        for (const tag of record.tags) count(facets.tags, tag)
        for (const { format } of record.formats) count(facets.formats, format)
    }
    return facets
}

export function preferredFormat(record) {
    return record.formats.find(entry => entry.renderable) ?? null
}

const encodePath = path => path.split('/').map(encodeURIComponent).join('/')

export function bookUrl(record, entry) {
    return `${encodePath(record.path)}/${encodeURIComponent(entry.name)}.${entry.format.toLowerCase()}`
}

export function coverUrl(record) {
    return record.has_cover ? `${encodePath(record.path)}/cover.jpg` : null
}

const ALLOWED_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL',
    'LI', 'EM', 'STRONG', 'BLOCKQUOTE', 'BR', 'HR', 'A'])
const DROP_WITH_CONTENT = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED',
    'LINK', 'META', 'BASE', 'TITLE', 'SVG', 'MATH', 'NOSCRIPT', 'TEMPLATE',
    'TEXTAREA', 'APPLET', 'INPUT', 'BUTTON', 'SELECT', 'OPTION'])
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const ELEMENT_NODE = 1
const TEXT_NODE = 3

export function sanitizeBlurb(html, DOMParser) {
    if (html == null) return null
    // Browsers always build <html><head><body> and place the content in
    // body; linkedom instead makes the parsed wrapper the document
    // element. Wrapping the input in <body> gives both engines one
    // element that owns the whole content.
    const doc = new DOMParser().parseFromString(`<body>${String(html)}</body>`, 'text/html')
    const root = doc.documentElement?.nodeName === 'HTML' ? doc.body : doc.documentElement
    cleanElement(root)
    return root.innerHTML
}

function cleanElement(element) {
    for (const child of [...element.childNodes]) {
        if (child.nodeType === ELEMENT_NODE) {
            if (DROP_WITH_CONTENT.has(child.tagName)) {
                child.remove()
            } else if (ALLOWED_TAGS.has(child.tagName)) {
                cleanAttributes(child)
                cleanElement(child)
            } else {
                // Everything else unwraps: benign wrappers (div, span,
                // i, table parts) and form controls keep their text,
                // void elements (img, input) simply vanish.
                cleanElement(child)
                for (const grandchild of [...child.childNodes]) {
                    element.insertBefore(grandchild, child)
                }
                child.remove()
            }
        } else if (child.nodeType !== TEXT_NODE) {
            child.remove()
        }
    }
}

function cleanAttributes(element) {
    const href = element.tagName === 'A' ? element.getAttribute('href') : null
    for (const { name } of [...element.attributes]) element.removeAttribute(name)
    if (href != null && safeHref(href)) element.setAttribute('href', href.trim())
}

function safeHref(value) {
    try {
        return SAFE_PROTOCOLS.has(new URL(value).protocol)
    } catch {
        return false
    }
}
