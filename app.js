// The ebooks-web application: the catalog shell (search, facets,
// sort, cover grid, detail drawer) and the embedded foliate-js
// reader. Lit loads from the CDN pin recorded in the README; query.js
// is the pure data layer shared with the node tests. Types live in
// JSDoc and are checked by `make check` (see jsconfig.json).

import {
  LitElement,
  css,
  html,
  nothing,
} from "https://cdn.jsdelivr.net/npm/lit@3.3.3/+esm";
import {
  SQL_JS_URL,
  bookUrl,
  buildFacets,
  buildRecords,
  coverUrl,
  loadDb,
  normalizeSearch,
  sanitizeBlurb,
} from "./query.js";

/** Pinned foliate-js commit; importing view.js registers <foliate-view>. */
const FOLIATE_BASE =
  "https://cdn.jsdelivr.net/gh/johnfactotum/foliate-js@78914aef4466eb960965702401634c2cb348e9b1/";
export const FOLIATE_URL = `${FOLIATE_BASE}view.js`;
/** Vendored pdf.js inside the foliate-js pin; adapter and fallback share it. */
export const PDFJS_DIR = `${FOLIATE_BASE}vendor/pdfjs/`;

const THEME_KEY = "ebooks-web:theme";
const PROGRESS_PREFIX = "ebooks-web:progress:";
const PROGRESS_MAX = 1000;

/**
 * A stored reading position, keyed `ebooks-web:progress:<uuid>`.
 * @typedef {object} ProgressEntry
 * @property {string} cfi
 * @property {number} fraction
 * @property {number} updatedAt Epoch milliseconds of the last relocate.
 */

/** @typedef {import("./query.js").BookRecord} BookRecord */
/** @typedef {import("./query.js").FormatEntry} FormatEntry */
/** @typedef {import("./query.js").Facets} Facets */

const THEME_ORDER = /** @type {("auto" | "light" | "dark")[]} */ ([
  "auto",
  "light",
  "dark",
]);

/** @returns {"auto" | "light" | "dark"} */
function storedTheme() {
  const value = localStorage.getItem(THEME_KEY);
  return THEME_ORDER.includes(/** @type {"auto" | "light" | "dark"} */ (value))
    ? /** @type {"auto" | "light" | "dark"} */ (value)
    : "auto";
}

/** @returns {"light" | "dark"} */
function resolvedTheme() {
  const stored = storedTheme();
  if (stored !== "auto") return stored;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Apply the resolved theme to the document root. @returns {void} */
function applyTheme() {
  document.documentElement.dataset.theme = resolvedTheme();
}

/** Cycle auto → light → dark and persist. @returns {void} */
function cycleTheme() {
  const order = THEME_ORDER.indexOf(storedTheme());
  localStorage.setItem(
    THEME_KEY,
    THEME_ORDER[(order + 1) % THEME_ORDER.length],
  );
  applyTheme();
}

/**
 * @param {string} uuid
 * @returns {ProgressEntry | null}
 */
function readProgress(uuid) {
  try {
    const raw = localStorage.getItem(PROGRESS_PREFIX + uuid);
    return raw ? /** @type {ProgressEntry} */ (JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Drop progress entries beyond the newest PROGRESS_MAX, by updatedAt. */
function pruneProgress() {
  /** @type {{key: string, updatedAt: number}[]} */
  const entries = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PROGRESS_PREFIX)) continue;
    const entry = readProgress(key.slice(PROGRESS_PREFIX.length));
    if (entry) entries.push({ key, updatedAt: entry.updatedAt });
  }
  entries.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const { key } of entries.slice(PROGRESS_MAX))
    localStorage.removeItem(key);
}

/**
 * @param {number} size
 * @returns {string}
 */
function humanSize(size) {
  if (!Number.isFinite(size) || size <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * Identifier type → link template. Types outside the map render as
 * plain text in the drawer.
 * @type {Record<string, (value: string) => string>}
 */
const IDENTIFIER_LINKS = {
  isbn: (value) => `https://openlibrary.org/isbn/${encodeURIComponent(value)}`,
  "isbn-10": (value) =>
    `https://openlibrary.org/isbn/${encodeURIComponent(value)}`,
  "isbn-13": (value) =>
    `https://openlibrary.org/isbn/${encodeURIComponent(value)}`,
  google: (value) =>
    `https://books.google.com/books?id=${encodeURIComponent(value)}`,
  amazon: (value) => `https://www.amazon.com/dp/${encodeURIComponent(value)}`,
  "mobi-asin": (value) =>
    `https://www.amazon.com/dp/${encodeURIComponent(value)}`,
  asin: (value) => `https://www.amazon.com/dp/${encodeURIComponent(value)}`,
  amazon_uk: (value) =>
    `https://www.amazon.co.uk/dp/${encodeURIComponent(value)}`,
  goodreads: (value) =>
    `https://www.goodreads.com/book/show/${encodeURIComponent(value)}`,
};

const collator = new Intl.Collator(undefined, { sensitivity: "base" });
const countFormat = new Intl.NumberFormat();

/**
 * @param {Record<string, number>} counts
 * @returns {[string, number][]}
 */
const byCount = (counts) =>
  Object.entries(counts).sort(
    (a, b) => b[1] - a[1] || collator.compare(a[0], b[0]),
  );

// Theme variables live on the document root (constructed stylesheet,
// not an inline <style>) so every shadow tree inherits them.
const globalSheet = new CSSStyleSheet();
globalSheet.replaceSync(`
  :root { color-scheme: light;
    --bg: #f4f4f7; --surface: #ffffff; --fg: #1b1b1f; --muted: #66666e;
    --border: #d9d9e0; --accent: #3f51b5; --accent-fg: #ffffff;
    --scrim: rgb(0 0 0 / .45); }
  :root[data-theme="dark"] { color-scheme: dark;
    --bg: #101014; --surface: #1b1b21; --fg: #e7e7ec; --muted: #9c9ca6;
    --border: #31313b; --accent: #9fa8ff; --accent-fg: #14141a;
    --scrim: rgb(0 0 0 / .6); }
  html, body { margin: 0; min-height: 100%; }
  body { background: var(--bg); color: var(--fg);
    font-family: system-ui, sans-serif; }
`);
document.adoptedStyleSheets = [...document.adoptedStyleSheets, globalSheet];
applyTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (storedTheme() === "auto") applyTheme();
});

/**
 * The book detail drawer: sanitized blurb, metadata, identifier alias
 * links, and one Read/Download control per format.
 */
class BookDrawer extends LitElement {
  static properties = {
    record: { state: true },
    blurb: { state: true },
  };

  // Reactive defaults live in the constructor: native class fields
  // would shadow the reactive accessors (they initialize only after
  // super() returns) and later writes would stop scheduling updates.
  constructor() {
    super();
    this.record = /** @type {BookRecord | null} */ (null);
    this.blurb = /** @type {string | null} */ (null);
  }

  /**
   * @param {import("lit").PropertyValues} changed
   */
  willUpdate(changed) {
    if (changed.has("record")) {
      this.blurb =
        this.record?.blurb != null
          ? sanitizeBlurb(this.record.blurb, DOMParser)
          : null;
    }
  }

  /**
   * @param {import("lit").PropertyValues} changed
   */
  updated(changed) {
    if (!changed.has("blurb")) return;
    const el = this.renderRoot.querySelector(".blurb");
    if (el) el.innerHTML = this.blurb ?? "";
  }

  render() {
    const record = this.record;
    if (!record) return nothing;
    const cover = coverUrl(record);
    const meta = [];
    if (record.series)
      meta.push(`${record.series} #${fmtSeriesIndex(record.series_index)}`);
    if (record.rating) meta.push(`★ ${fmtRating(record.rating)}`);
    const year = record.pubdate ? new Date(record.pubdate).getFullYear() : null;
    if (year) meta.push(String(year));
    if (record.publisher) meta.push(record.publisher);
    if (record.languages.length) meta.push(record.languages.join(", "));
    return html`
      <div class="scrim" @click=${this.#close}></div>
      <aside
        class="drawer"
        role="dialog"
        aria-label="Book details: ${record.title}"
      >
        <button class="close" aria-label="Close details" @click=${this.#close}>
          ✕
        </button>
        <header>
          ${
            cover
              ? html`<img class="cover" src=${cover} alt="" decoding="async" />`
              : html`<div class="cover placeholder">📚</div>`
          }
          <div>
            <h2>${record.title}</h2>
            ${
              record.authors.length
                ? html`<p class="authors">${record.authors.join(", ")}</p>`
                : nothing
            }
            ${meta.length ? html`<p class="meta">${meta.join(" · ")}</p>` : nothing}
          </div>
        </header>
        ${
          this.blurb
            ? html`<div class="blurb"></div>`
            : html`<p class="muted">No description.</p>`
        }
        ${
          record.tags.length
            ? html`<div class="tags">
                ${record.tags.map(
                  (tag) =>
                    html`<button
                      class="tag"
                      @click=${() => this.#filterTag(tag)}
                    >
                      ${tag}
                    </button>`,
                )}
              </div>`
            : nothing
        }
        ${
          Object.keys(record.identifiers).length
            ? html`<div class="identifiers">
                ${Object.entries(record.identifiers).map(([type, value]) => {
                  const link = IDENTIFIER_LINKS[type];
                  return html`<div class="identifier">
                    ${
                      link
                        ? html`<a
                            href=${link(value)}
                            target="_blank"
                            rel="noopener noreferrer"
                            >${type}</a
                          >`
                        : html`<span>${type}</span>`
                    }
                    <span class="value">${value}</span>
                  </div>`;
                })}
              </div>`
            : nothing
        }
        <div class="formats">
          ${record.formats.map(
            (entry) =>
              html`${
                entry.renderable
                  ? html`<button
                      class="primary"
                      @click=${() => this.#read(entry)}
                    >
                      Read
                      ${entry.format}${entry.size ? ` · ${humanSize(entry.size)}` : ""}
                    </button>`
                  : html`<a
                      class="secondary"
                      href=${bookUrl(record, entry)}
                      download
                    >
                      Download
                      ${entry.format}${entry.size ? ` · ${humanSize(entry.size)}` : ""}
                    </a>`
              }`,
          )}
        </div>
      </aside>
    `;
  }

  #close() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true }));
  }

  /**
   * @param {string} tag
   */
  #filterTag(tag) {
    this.dispatchEvent(
      new CustomEvent("filter-tag", { detail: tag, bubbles: true }),
    );
  }

  /**
   * @param {FormatEntry} entry
   */
  #read(entry) {
    const record = this.record;
    if (!record) return;
    this.dispatchEvent(
      new CustomEvent("read", {
        detail: { record, entry },
        bubbles: true,
      }),
    );
  }

  static styles = css`
    :host {
      font-family: system-ui, sans-serif;
      font-size: 0.95rem;
    }
    .scrim {
      position: fixed;
      inset: 0;
      background: var(--scrim);
    }
    .drawer {
      position: fixed;
      inset-block: 0;
      inset-inline-end: 0;
      box-sizing: border-box;
      width: min(32rem, 100vw);
      overflow-y: auto;
      padding: 1.5rem max(1.5rem, env(safe-area-inset-right))
        max(1.5rem, env(safe-area-inset-bottom));
      background: var(--surface);
      color: var(--fg);
      border-inline-start: 1px solid var(--border);
    }
    .close {
      position: absolute;
      inset-inline-end: max(0.75rem, env(safe-area-inset-right));
      top: 0.75rem;
      min-inline-size: 44px;
      min-block-size: 44px;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--fg);
      font-size: 1.1rem;
      cursor: pointer;
    }
    header {
      display: flex;
      gap: 1rem;
      padding-inline-end: 2rem;
    }
    .cover {
      flex: 0 0 auto;
      width: 96px;
      min-height: 144px;
      border-radius: 6px;
      background: var(--border);
    }
    .cover.placeholder {
      display: grid;
      place-items: center;
      font-size: 2rem;
    }
    h2 {
      margin: 0 0 0.25rem;
      font-size: 1.25rem;
    }
    .authors {
      margin: 0;
      color: var(--muted);
    }
    .meta {
      margin: 0.5rem 0 0;
      color: var(--muted);
      font-size: 0.9rem;
    }
    .blurb {
      margin: 1rem 0;
      line-height: 1.5;
    }
    .blurb:empty {
      display: none;
    }
    .muted {
      color: var(--muted);
      margin: 1rem 0;
    }
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      margin: 1rem 0;
    }
    .tag {
      min-block-size: 32px;
      padding: 0 0.7rem;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
      font-size: 0.85rem;
      cursor: pointer;
    }
    .identifiers {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      margin: 1rem 0;
      font-size: 0.9rem;
    }
    .identifier {
      display: flex;
      gap: 0.5rem;
    }
    .identifier .value {
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    a {
      color: var(--accent);
    }
    .formats {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      margin-top: 1.25rem;
    }
    .primary,
    .secondary {
      display: flex;
      align-items: center;
      justify-content: center;
      min-block-size: 48px;
      padding: 0 1rem;
      border-radius: 10px;
      border: 1px solid var(--accent);
      font: inherit;
      text-decoration: none;
      cursor: pointer;
    }
    .primary {
      background: var(--accent);
      color: var(--accent-fg);
    }
    .secondary {
      background: transparent;
      color: var(--accent);
    }
    @media (max-width: 699px) {
      .drawer {
        inset: auto 0 0 0;
        width: auto;
        max-height: 88dvh;
        border-radius: 16px 16px 0 0;
        border: 1px solid var(--border);
      }
    }
  `;
}

/**
 * @param {number} index
 * @returns {string}
 */
function fmtSeriesIndex(index) {
  return String(Number(index));
}

/**
 * @param {number} rating
 * @returns {string}
 */
function fmtRating(rating) {
  return String(Number(rating.toPrecision(2)));
}

/**
 * The application shell: db load with error banner and retry, search,
 * facets, sort, cover grid, drawer, and the reader dialog.
 */
class CatalogApp extends LitElement {
  static properties = {
    dbState: { state: true },
    dbError: { state: true },
    records: { state: true },
    facets: { state: true },
    search: { state: true },
    sort: { state: true },
    filters: { state: true },
    selected: { state: true },
    progressMap: { state: true },
    theme: { state: true },
    readerOpen: { state: true },
  };

  // Reactive defaults live in the constructor (see BookDrawer).
  constructor() {
    super();
    this.dbState = /** @type {"loading" | "ready" | "error"} */ ("loading");
    this.dbError = /** @type {string | null} */ (null);
    this.records = /** @type {BookRecord[]} */ ([]);
    this.facets = /** @type {Facets} */ ({
      authors: {},
      series: {},
      tags: {},
      formats: {},
    });
    this.search = "";
    this.sort = "title";
    this.filters =
      /** @type {{author: string, series: string, tag: string, format: string}} */ ({
        author: "",
        series: "",
        tag: "",
        format: "",
      });
    this.selected = /** @type {BookRecord | null} */ (null);
    this.progressMap = /** @type {Map<string, ProgressEntry>} */ (new Map());
    this.theme = storedTheme();
    this.readerOpen = false;
  }

  #searchTimer = 0;

  async connectedCallback() {
    super.connectedCallback();
    pruneProgress();
    this.#refreshProgress();
    document.addEventListener("keydown", this.#onKeydown);
    await this.#load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.#onKeydown);
  }

  async #load() {
    this.dbState = "loading";
    this.dbError = null;
    try {
      const initSqlJs = /** @type {typeof import("sql.js")} */ (
        (await import(SQL_JS_URL)).default
      );
      const db = await loadDb(initSqlJs);
      this.records = buildRecords(db);
      this.facets = buildFacets(this.records);
      db.close();
      this.dbState = "ready";
      this.#refreshProgress();
    } catch (error) {
      this.dbState = "error";
      this.dbError = error instanceof Error ? error.message : String(error);
    }
  }

  /** Re-read all stored positions so cards and sorts stay current. */
  #refreshProgress() {
    const map = new Map();
    for (const record of this.records) {
      const entry = readProgress(record.uuid);
      if (entry) map.set(record.uuid, entry);
    }
    this.progressMap = /** @type {Map<string, ProgressEntry>} */ (map);
  }

  /** @returns {BookRecord[]} */
  #visible() {
    const query = normalizeSearch(this.search.trim());
    const { author, series, tag, format } = this.filters;
    let list = this.records;
    if (author) list = list.filter((r) => r.authors.includes(author));
    if (series) list = list.filter((r) => r.series === series);
    if (tag) list = list.filter((r) => r.tags.includes(tag));
    if (format)
      list = list.filter((r) => r.formats.some((e) => e.format === format));
    if (query) list = list.filter((r) => r.search_key.includes(query));
    return this.#sorted(list);
  }

  /**
   * @param {BookRecord[]} list
   * @returns {BookRecord[]}
   */
  #sorted(list) {
    /**
     * @param {BookRecord} a
     * @param {BookRecord} b
     */
    const byTitle = (a, b) => collator.compare(a.sort, b.sort);
    /** @type {Record<string, (a: BookRecord, b: BookRecord) => number>} */
    const comparators = {
      title: byTitle,
      author: (a, b) =>
        collator.compare(a.author_sort, b.author_sort) || byTitle(a, b),
      series: (a, b) =>
        Number(b.series != null) - Number(a.series != null) ||
        (a.series && b.series
          ? collator.compare(a.series, b.series) ||
            a.series_index - b.series_index ||
            byTitle(a, b)
          : byTitle(a, b)),
      date: (a, b) =>
        (b.timestamp ? Date.parse(b.timestamp) : 0) -
          (a.timestamp ? Date.parse(a.timestamp) : 0) || byTitle(a, b),
      rating: (a, b) => b.rating - a.rating || byTitle(a, b),
      // Re-evaluated per query: the progress map mutates as books are read.
      recent: (a, b) =>
        (this.progressMap.get(b.uuid)?.updatedAt ?? 0) -
          (this.progressMap.get(a.uuid)?.updatedAt ?? 0) || byTitle(a, b),
    };
    return [...list].sort(comparators[this.sort] ?? byTitle);
  }

  /**
   * @param {BookRecord} record
   */
  #card(record) {
    const cover = coverUrl(record);
    const progress = this.progressMap.get(record.uuid);
    const pct = progress ? Math.round(progress.fraction * 100) : 0;
    return html`
      <div
        class="card"
        role="button"
        tabindex="0"
        @click=${() => (this.selected = record)}
        @keydown=${this.#cardKeydown}
      >
        ${
          cover
            ? html`<img src=${cover} alt="" loading="lazy" decoding="async" />`
            : html`<div class="nocover">📚</div>`
        }
        ${
          pct
            ? html`<div class="pbar" title="${pct}% read">
                <div style="width: ${pct}%"></div>
              </div>`
            : nothing
        }
        <div class="body">
          <div class="title">${record.title}</div>
          ${
            record.authors.length
              ? html`<div class="authors">${record.authors.join(", ")}</div>`
              : nothing
          }
          ${
            record.series
              ? html`<div class="series">
                  ${record.series} #${fmtSeriesIndex(record.series_index)}
                </div>`
              : nothing
          }
          ${
            record.rating
              ? html`<div
                  class="stars"
                  title="${fmtRating(record.rating)} of 5"
                >
                  ${"★".repeat(Math.floor(record.rating))}${record.rating % 1 ? "½" : ""}
                </div>`
              : nothing
          }
          ${record.size_hint ? html`<div class="size">${humanSize(record.size_hint)}</div>` : nothing}
        </div>
      </div>
    `;
  }

  #cardKeydown = (/** @type {KeyboardEvent} */ event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const card = event.currentTarget;
    if (!(card instanceof Element)) return;
    event.preventDefault();
    card.querySelector?.("");
    const index = [
      ...(this.renderRoot.querySelectorAll(".card") ?? []),
    ].indexOf(card);
    if (index >= 0) this.selected = this.#visible()[index];
  };

  #onKeydown = (/** @type {KeyboardEvent} */ event) => {
    if (event.defaultPrevented || this.readerOpen) return;
    if (
      event.target instanceof Element &&
      event.target.closest("input, select, textarea, [contenteditable]")
    )
      return;
    if (event.key === "Escape") {
      if (this.selected) this.selected = null;
    } else if (event.key === "/") {
      event.preventDefault();
      const input = /** @type {HTMLInputElement | null} */ (
        this.renderRoot.querySelector("input.search")
      );
      input?.focus();
    }
  };

  #onSearch = (/** @type {Event} */ event) => {
    const value = /** @type {HTMLInputElement} */ (event.target).value;
    clearTimeout(this.#searchTimer);
    this.#searchTimer = setTimeout(() => {
      this.search = value;
    }, 120);
  };

  /**
   * @param {keyof CatalogApp["filters"]} facet
   * @param {Event} event
   */
  #setFilter(facet, event) {
    const value = /** @type {HTMLSelectElement} */ (event.target).value;
    this.filters = { ...this.filters, [facet]: value };
  }

  #clearFilters() {
    this.filters = { author: "", series: "", tag: "", format: "" };
    this.search = "";
    const input = /** @type {HTMLInputElement | null} */ (
      this.renderRoot.querySelector("input.search")
    );
    if (input) input.value = "";
  }

  #cycleTheme() {
    cycleTheme();
    this.theme = storedTheme();
  }

  render() {
    const list = this.#visible();
    const activeFilters = Object.values(this.filters).filter(Boolean).length;
    const themeIcon = { auto: "◐", light: "☀", dark: "☾" }[this.theme];
    return html`
      <header class="header">
        <h1>Ebooks</h1>
        <input
          class="search"
          type="search"
          placeholder="Search title, author, series, tag…"
          aria-label="Search books"
          @input=${this.#onSearch}
        />
        <select
          class="sort"
          aria-label="Sort books"
          @change=${(/** @type {Event} */ e) =>
            (this.sort = /** @type {HTMLSelectElement} */ (e.target).value)}
        >
          ${["title", "author", "series", "date", "rating", "recent"].map(
            (key) =>
              html`<option value=${key} ?selected=${this.sort === key}>
                ${{ title: "Title", author: "Author", series: "Series", date: "Date added", rating: "Rating", recent: "Recently read" }[key]}
              </option>`,
          )}
        </select>
        <button
          class="theme"
          @click=${this.#cycleTheme}
          aria-label="Theme: ${this.theme}"
          title="Theme: ${this.theme}"
        >
          ${themeIcon}
        </button>
      </header>
      <div class="facets">
        ${this.#facetSelect("author", "Author", this.facets.authors)}
        ${this.#facetSelect("series", "Series", this.facets.series)}
        ${this.#facetSelect("tag", "Tag", this.facets.tags)}
        ${this.#facetSelect("format", "Format", this.facets.formats)}
        <span class="count">
          ${countFormat.format(list.length)}
          ${list.length === 1 ? "book" : "books"}
          ${
            activeFilters
              ? html` · ${activeFilters}
                ${activeFilters === 1 ? "filter" : "filters"}`
              : nothing
          }
        </span>
        ${
          activeFilters || this.search
            ? html`<button
                class="clear"
                @click=${this.#clearFilters}
                aria-label="Clear filters"
              >
                ✕
              </button>`
            : nothing
        }
      </div>
      ${
        this.dbState === "error"
          ? html`<div class="error-banner" role="alert">
              <p>
                <strong>Could not load the catalog database.</strong>
                ${this.dbError}
              </p>
              <p class="hint">
                Author and title subdirectories keep their plain directory
                listings while this persists.
              </p>
              <button class="retry" @click=${() => this.#load()}>Retry</button>
            </div>`
          : nothing
      }
      ${
        this.dbState === "loading"
          ? html`<p class="status">Loading the catalog…</p>`
          : nothing
      }
      <main class="grid" aria-label="Books">
        ${list.map((record) => this.#card(record))}
      </main>
      <book-drawer
        .record=${this.selected}
        @close=${() => (this.selected = null)}
        @filter-tag=${(/** @type {CustomEvent<string>} */ event) => {
          this.filters = { ...this.filters, tag: event.detail };
          this.selected = null;
        }}
      ></book-drawer>
    `;
  }

  /**
   * @param {keyof CatalogApp["filters"]} facet
   * @param {string} label
   * @param {Record<string, number>} counts
   */
  #facetSelect(facet, label, counts) {
    const current = this.filters[facet];
    return html`
      <select
        class="facet"
        aria-label="Filter by ${label}"
        @change=${(/** @type {Event} */ e) => this.#setFilter(facet, e)}
      >
        <option value="" ?selected=${!current}>${label}: all</option>
        ${byCount(counts).map(
          ([name, count]) =>
            html`<option value=${name} ?selected=${current === name}>
              ${name} (${count})
            </option>`,
        )}
      </select>
    `;
  }

  static styles = css`
    :host {
      display: block;
      min-height: 100dvh;
    }
    .header {
      position: sticky;
      top: 0;
      z-index: 10;
      display: flex;
      gap: 0.6rem;
      align-items: center;
      padding: 0.5rem max(1rem, env(safe-area-inset-right)) 0.5rem
        max(1rem, env(safe-area-inset-left));
      background: var(--surface);
      border-bottom: 1px solid var(--border);
    }
    h1 {
      margin: 0;
      font-size: 1.15rem;
      white-space: nowrap;
    }
    .search {
      flex: 1;
      min-inline-size: 7rem;
      min-block-size: 44px;
      box-sizing: border-box;
      padding: 0 0.75rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
    }
    select,
    .theme {
      min-block-size: 44px;
      box-sizing: border-box;
      padding: 0 0.5rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
    }
    .theme {
      inline-size: 44px;
      cursor: pointer;
    }
    .facets {
      display: flex;
      gap: 0.5rem;
      align-items: center;
      padding: 0.5rem max(1rem, env(safe-area-inset-right)) 0.5rem
        max(1rem, env(safe-area-inset-left));
      overflow-x: auto;
      border-bottom: 1px solid var(--border);
    }
    .facet {
      min-block-size: 44px;
      box-sizing: border-box;
      padding: 0 0.4rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
      max-inline-size: 30vw;
    }
    .count {
      margin-inline-start: auto;
      color: var(--muted);
      white-space: nowrap;
    }
    .clear {
      min-block-size: 44px;
      min-inline-size: 44px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      cursor: pointer;
    }
    .error-banner {
      margin: 1rem max(1rem, env(safe-area-inset-right)) 0
        max(1rem, env(safe-area-inset-left));
      padding: 1rem;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface);
    }
    .error-banner p {
      margin: 0 0 0.5rem;
      overflow-wrap: anywhere;
    }
    .error-banner .hint {
      color: var(--muted);
    }
    .retry {
      min-block-size: 44px;
      padding: 0 1.2rem;
      border: 0;
      border-radius: 10px;
      background: var(--accent);
      color: var(--accent-fg);
      font: inherit;
      cursor: pointer;
    }
    .status {
      padding: 2rem;
      text-align: center;
      color: var(--muted);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(140px, 220px));
      gap: 1rem;
      justify-content: center;
      padding: 1rem max(1rem, env(safe-area-inset-right)) 2rem
        max(1rem, env(safe-area-inset-left));
    }
    .card {
      display: flex;
      flex-direction: column;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: var(--surface);
      overflow: hidden;
      cursor: pointer;
      content-visibility: auto;
      contain-intrinsic-size: auto 320px;
    }
    .card:hover {
      border-color: var(--accent);
    }
    .card:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    img,
    .nocover {
      inline-size: 100%;
      aspect-ratio: 2 / 3;
      object-fit: cover;
      display: block;
      background: var(--border);
    }
    .nocover {
      display: grid;
      place-items: center;
      font-size: 2rem;
    }
    .pbar {
      block-size: 3px;
      background: var(--border);
    }
    .pbar > div {
      block-size: 100%;
      background: var(--accent);
    }
    .body {
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
      padding: 0.5rem 0.6rem 0.6rem;
    }
    .title {
      font-weight: 600;
      font-size: 0.9rem;
      line-height: 1.25;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .authors,
    .series,
    .size {
      color: var(--muted);
      font-size: 0.8rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .stars {
      color: #e2a03f;
      font-size: 0.85rem;
    }
    @media (max-width: 699px) {
      .header {
        flex-wrap: wrap;
      }
      .search {
        order: 3;
        flex-basis: 100%;
      }
      .facet {
        max-inline-size: 45vw;
      }
    }
  `;
}

customElements.define("book-drawer", BookDrawer);
customElements.define("catalog-app", CatalogApp);
