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
  buildRecords,
  coverUrl,
  loadDb,
  normalizeSearch,
  preferredFormat,
  sanitizeBlurb,
} from "./query.js";

/** Pinned foliate-js commit; importing view.js registers <foliate-view>. */
const FOLIATE_BASE =
  "https://cdn.jsdelivr.net/gh/johnfactotum/foliate-js@78914aef4466eb960965702401634c2cb348e9b1/";
export const FOLIATE_URL = `${FOLIATE_BASE}view.js`;
/** Vendored pdf.js inside the foliate-js pin; adapter and fallback share it. */
export const PDFJS_DIR = `${FOLIATE_BASE}vendor/pdfjs/`;
export const PDFJS_URL = `${PDFJS_DIR}pdf.mjs`;
export const PDFJS_WORKER_URL = `${PDFJS_DIR}pdf.worker.mjs`;

/**
 * The deployed version, parsed from this module's own URL: make
 * deploy rewrites the script tag to app.js?v=<sha8> and the browser
 * carries that query into import.meta.url. Unversioned serving (dev
 * preview, smoke suite) leaves it null and the version stamp stays
 * hidden.
 */
const VERSION = new URL(import.meta.url).searchParams.get("v");
/** Set to the deploy date by make deploy in the copied file only. */
const DEPLOY_DATE = null;

const THEME_KEY = "ebooks-web:theme";
const PROGRESS_PREFIX = "ebooks-web:progress:";
const PROGRESS_MAX = 1000;

/**
 * A stored reading position, keyed `ebooks-web:progress:<uuid>`.
 * @typedef {object} ProgressEntry
 * @property {string} cfi
 * @property {number} fraction
 * @property {number} [page] The 1-based page for PDFs (page-granular
 * resume; the pager never carries a foliate CFI).
 * @property {number} updatedAt Epoch milliseconds of the last relocate.
 */

/** @typedef {import("./query.js").BookRecord} BookRecord */
/** @typedef {import("./query.js").FormatEntry} FormatEntry */

const THEME_ORDER = /** @type {("auto" | "light" | "dark")[]} */ ([
  "auto",
  "light",
  "dark",
]);

/** @returns {"auto" | "light" | "dark"} */
function storedTheme() {
  // A context with storage blocked throws on access; auto is the
  // safe default (this runs at module load).
  try {
    const value = localStorage.getItem(THEME_KEY);
    return THEME_ORDER.includes(
      /** @type {"auto" | "light" | "dark"} */ (value),
    )
      ? /** @type {"auto" | "light" | "dark"} */ (value)
      : "auto";
  } catch {
    return "auto";
  }
}

/** @returns {"light" | "dark"} */
function resolvedTheme() {
  const stored = storedTheme();
  if (stored !== "auto") return stored;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * The three theme states with their distinct icons and labels —
 * auto resolves to the system scheme, the others override it.
 * @type {Record<"auto" | "light" | "dark", {icon: string, label: string}>}
 */
const THEME_META = {
  auto: { icon: "◐", label: "Theme: follow system" },
  light: { icon: "☀", label: "Theme: light" },
  dark: { icon: "☾", label: "Theme: dark" },
};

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
  document.dispatchEvent(new CustomEvent("ebooks-theme"));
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

/** @param {string} uuid @returns {void} */
function removeProgress(uuid) {
  localStorage.removeItem(PROGRESS_PREFIX + uuid);
}

/**
 * @param {string} uuid
 * @param {string} cfi
 * @param {number} fraction
 * @returns {void}
 */
/**
 * Persist a reading position. PDFs pass a null CFI and their page.
 * @param {string} uuid
 * @param {string | null} cfi
 * @param {number} fraction
 * @param {number} [page]
 */
function writeProgress(uuid, cfi, fraction, page) {
  try {
    localStorage.setItem(
      PROGRESS_PREFIX + uuid,
      JSON.stringify({ cfi, fraction, page, updatedAt: Date.now() }),
    );
  } catch {
    // Private-mode quota errors drop the position; reading still works.
    return;
  }
  pruneProgress();
}

/**
 * @typedef {object} ReaderPrefs
 * @property {number} [fontSize] Font size percent (70–200).
 * @property {"paginated" | "scrolled"} [flow]
 */

const PREFS_KEY = "ebooks-web:prefs";

/** @returns {ReaderPrefs} */
function readPrefs() {
  try {
    return {
      .../** @type {ReaderPrefs} */ (
        JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}")
      ),
    };
  } catch {
    return {};
  }
}

/** @param {ReaderPrefs} prefs @returns {void} */
function writePrefs(prefs) {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ ...readPrefs(), ...prefs }),
    );
  } catch {
    // Same quota posture as positions.
  }
}

/**
 * Drop progress entries beyond the newest PROGRESS_MAX, by
 * updatedAt, and purge malformed entries readProgress cannot parse
 * (they would otherwise accumulate past the cap forever).
 * @returns {void}
 */
function pruneProgress() {
  /** @type {{key: string, updatedAt: number}[]} */
  const entries = [];
  /** @type {string[]} */
  const malformed = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(PROGRESS_PREFIX)) continue;
    const entry = readProgress(key.slice(PROGRESS_PREFIX.length));
    if (entry) entries.push({ key, updatedAt: entry.updatedAt });
    else malformed.push(key);
  }
  entries.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const key of [
    ...entries.slice(PROGRESS_MAX).map((entry) => entry.key),
    ...malformed,
  ])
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
 * Human name for a calibre language code (2- or 3-letter ISO);
 * anything Intl does not know falls back to the raw code.
 * @param {string} code
 * @returns {string}
 */
function langDisplayName(code) {
  try {
    const names = new Intl.DisplayNames(undefined, { type: "language" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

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
  if (storedTheme() === "auto") {
    applyTheme();
    document.dispatchEvent(new CustomEvent("ebooks-theme"));
  }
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
    if (!el) return;
    // SAFETY: sanitizeBlurb output only — never assign anything else
    // to this element's innerHTML.
    el.innerHTML = this.blurb ?? "";
  }

  render() {
    const record = this.record;
    if (!record) return nothing;
    const cover = coverUrl(record);
    const year = record.pubdate ? new Date(record.pubdate).getFullYear() : null;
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
                ? html`<p class="authors">
                    ${record.authors.map(
                      (author, index) =>
                        html`${index ? ", " : ""}${this.#facetLink(
                          "author",
                          author,
                        )}`,
                    )}
                  </p>`
                : nothing
            }
            <p class="meta">
              ${
                record.series
                  ? html`${this.#facetLink("series", record.series)}
                      <span class="series-index">
                        #${fmtSeriesIndex(record.series_index)}
                      </span>
                      · `
                  : nothing
              }
              ${record.rating ? html`★ ${fmtRating(record.rating)} · ` : nothing}
              ${year ? html`${year} · ` : nothing}
              ${
                record.publisher
                  ? html`${this.#facetLink("publisher", record.publisher)} · `
                  : nothing
              }
              ${
                record.languages.length
                  ? html`${record.languages.map(
                      (code, index) =>
                        html`${index ? ", " : ""}${this.#facetLink(
                          "lang",
                          code,
                          langDisplayName(code),
                        )}`,
                    )}`
                  : nothing
              }
            </p>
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
                    html`<span class="tag"
                      >${this.#facetLink("tag", tag)}</span
                    >`,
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
                    <span class="type">${type}</span>
                    ${
                      link
                        ? html`<a
                            class="value"
                            href=${link(value)}
                            target="_blank"
                            rel="noopener noreferrer"
                            >${value}<span aria-hidden="true"> ↗</span></a
                          >`
                        : html`<span class="value">${value}</span>`
                    }
                  </div>`;
                })}
              </div>`
            : nothing
        }
        <div class="formats">
          ${record.formats.map(
            (entry) =>
              html`<div class="format-row">
                ${
                  entry.renderable
                    ? html`<button
                        class="primary"
                        @click=${() => this.#read(entry)}
                      >
                        Read
                        ${entry.format}${entry.size ? ` · ${humanSize(entry.size)}` : ""}
                      </button>`
                    : nothing
                }
                <a
                  class="download"
                  href=${bookUrl(record, entry)}
                  download
                  aria-label="Download ${entry.format}${entry.size ? ` · ${humanSize(entry.size)}` : ""}"
                  title="Download ${entry.format}"
                  >⬇</a
                >
              </div>`,
          )}
        </div>
      </aside>
    `;
  }

  #close() {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true }));
  }

  /**
   * A facet link: a real href (shareable, middle-clickable) whose
   * activation is intercepted for SPA navigation by the app.
   * @param {string} facet
   * @param {string} value
   * @param {string} [label]
   */
  #facetLink(facet, value, label) {
    return html`<a
      class="facet-link"
      href=${`?${facet}=${encodeURIComponent(value)}`}
      @click=${(/** @type {Event} */ event) => {
        event.preventDefault();
        this.dispatchEvent(
          new CustomEvent("facet-go", {
            detail: { facet, value },
            bubbles: true,
          }),
        );
      }}
      >${label ?? value}</a
    >`;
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
      z-index: 20;
    }
    .drawer {
      position: fixed;
      inset-block: 0;
      inset-inline-end: 0;
      z-index: 21;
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
    .meta .facet-link {
      color: var(--fg);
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
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg);
      font-size: 0.85rem;
    }
    .facet-link {
      color: inherit;
      text-decoration: none;
      border-radius: 4px;
      padding: 2px 1px;
    }
    .facet-link:hover,
    .facet-link:focus-visible {
      color: var(--accent);
      text-decoration: underline;
      outline-offset: 2px;
    }
    .tag .facet-link {
      display: inline-block;
      min-block-size: 44px;
      line-height: 44px;
      padding: 0 0.7rem;
      color: var(--fg);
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
    .identifier .type {
      color: var(--muted);
      /* Natural width, never wrapping: a long value must wrap
      (below), not push the label into "mobi-" / "asin" pieces. */
      flex: none;
      white-space: nowrap;
    }
    .identifier .value {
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
    .format-row {
      display: flex;
      align-items: stretch;
      gap: 0.6rem;
    }
    .format-row .primary {
      flex: 1;
    }
    /* The icon-only download anchor: same row as the Read button,
    right-aligned; a download-only row renders it alone (the
    aria-label carries the format and size). 48px matches the
    primary's target. */
    .format-row .download {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-block-size: 48px;
      min-inline-size: 48px;
      border: 1px solid var(--border);
      border-radius: 8px;
      text-decoration: none;
      color: var(--fg);
      margin-inline-start: auto;
    }
    .format-row .download:hover,
    .format-row .download:focus-visible {
      border-color: var(--accent);
      color: var(--accent);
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

/** Structural subset of WakeLockSentinel the dialog uses. */
/** @typedef {{released: boolean, release: () => Promise<void>}} WakeLockLike */

/** One page position from the fallback pager. */
/** @typedef {"fit-width" | "fit-page" | number} ZoomMode */

/**
 * The fixed-layout zoom ladder: − walks toward context, + toward
 * detail, clamped at both ends. The numeric rungs are viewport-
 * relative multipliers of the fit-width scale, so the ladder behaves
 * the same on any device and (re-resolved per spread) on any page.
 * @type {readonly ("fit-page" | "fit-width" | number)[]}
 */
const ZOOM_LADDER = /** @type {const} */ ([
  "fit-page",
  "fit-width",
  1.25,
  1.5,
  2,
  3,
  4,
]);

/**
 * Pinch hysteresis: the two-finger span must change by this
 * factor against the re-anchored span before one ladder rung
 * commits — the wave-26 ctrl+scroll accumulation idea applied to
 * a gesture, so mid-gesture jitters inside the band never hop
 * rungs. Each committed rung re-anchors, so one long decisive
 * pinch walks several rungs, one per band.
 */
const PINCH_HYSTERESIS = 1.2;

/** The public repository the version stamps link to (repo root). */
const REPO_URL = "https://github.com/mh21/ebooks-web";

/**
 * The ladder rung's toast label.
 * @param {ZoomMode} mode
 * @returns {string}
 */
function zoomRungLabel(mode) {
  if (mode === "fit-page") return "fit page";
  if (mode === "fit-width") return "fit width";
  return `${Math.round(mode * 100)}%`;
}

/**
 * The paginator parses its max-inline-size with parseFloat — a bare
 * px number ("42rem" would render 42 px-wide scrolled text). Compute
 * px from rem so the browser font scale still applies; the board's
 * measure design is 32–44 rem per column.
 * @param {number} rem
 * @returns {string}
 */
function measurePx(rem) {
  const font =
    parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return `${Math.round(font * rem)}px`;
}

/**
 * The pdf.js fallback pager for PDFs the foliate adapter cannot
 * render. Uses the same vendored pdf.js as the adapter (no second
 * pdfjs-dist pin) and lives in the same dialog.
 */
class PdfFallback extends LitElement {
  static properties = {
    page: { state: true },
    pageCount: { state: true },
    error: { state: true },
    rendering: { state: true },
    mode: {},
    pages: { state: true },
    outline: { state: true },
  };

  constructor() {
    super();
    this.file = /** @type {File | null} */ (null);
    this.page = 1;
    this.pageCount = 0;
    this.error = /** @type {string | null} */ (null);
    this.rendering = false;
    this.painted = false;
    // "single" renders one page at a time; "spread" pairs adjacent
    // pages (the cover alone, then 2–3, 4–5 — the open-book
    // convention); "continuous" renders a lazily-painted scrolling
    // column. The one PDF engine; EPUBs never reach this component.
    this.mode = /** @type {"single" | "spread" | "continuous"} */ ("single");
    this.pages = /** @type {{width: number, height: number}[]} */ ([]);
    this.outline = /** @type {FoliateTocItem[]} */ ([]);
    this.#doc = null;
    this.#zoom = /** @type {ZoomMode} */ ("fit-width");
    this.#renderToken = 0;
    this.#task = null;
    this.#painting = Promise.resolve();
    this.#observer = null;
    this.#paintedPages = new Set();
    this.#paintEpoch = 0;
    this.#pendingScroll = 0;
    this.#startPage = 1;
    this.#spreads = /** @type {number[][]} */ ([]);
  }

  #doc = /** @type {{
      numPages: number,
      getPage: (n: number) => Promise<any>,
      getOutline: () => Promise<any[] | null>,
      getDestination: (dest: unknown) => Promise<any>,
      getPageIndex: (ref: unknown) => Promise<number>,
    } | null} */ (null);
  #zoom;
  #renderToken;
  #task = /** @type {{cancel: () => void} | null} */ (null);
  #painting = Promise.resolve();
  painted = false;
  #observer = /** @type {IntersectionObserver | null} */ (null);
  #paintedPages = new Set();
  #paintEpoch = 0;
  #pendingScroll = 0;
  #startPage = 1;
  #spreads = /** @type {number[][]} */ ([]);

  async connectedCallback() {
    super.connectedCallback();
    this.#load().catch((error) => this.#fail(error));
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.#observer?.disconnect();
    this.#observer = null;
  }

  /**
   * A layout-mode switch re-initializes the view around the page
   * already showing — the mode is arrangement, the position is not.
   * @param {import("lit").PropertyValues} changed
   */
  async updated(changed) {
    super.updated(changed);
    if (!changed.has("mode") || !this.#doc) return;
    this.#observer?.disconnect();
    this.#observer = null;
    this.#paintedPages.clear();
    this.#painting = Promise.resolve();
    this.#task?.cancel?.();
    if (this.mode === "continuous") {
      await this.updateComplete;
      this.#initContinuous().catch((error) => this.#fail(error));
    } else if (this.mode === "spread") {
      await this.updateComplete;
      this.#paintSpread();
    } else {
      await this.updateComplete;
      this.#render();
      this.#reportPage();
    }
  }

  /**
   * The open-book pairing: the cover alone, then adjacent pairs —
   * mirroring the fxl renderer's grouping (2–3, 4–5 in 1-based
   * display terms). Spread indices are 0-based over this table.
   * @returns {number[][]}
   */
  get #spreadTable() {
    if (this.#spreads.length) return this.#spreads;
    const spreads = [];
    for (let n = 0; n < this.pageCount; n++) {
      if (n === 0) spreads.push([0]);
      else if (spreads[spreads.length - 1].length === 1 && spreads.length > 1)
        spreads[spreads.length - 1].push(n);
      else spreads.push([n]);
    }
    this.#spreads = spreads;
    return spreads;
  }

  /**
   * The spread containing a 1-based page.
   * @param {number} n
   * @returns {number}
   */
  #spreadOf(n) {
    return this.#spreadTable.findIndex(
      (pages) => n - 1 >= pages[0] && n - 1 <= pages[pages.length - 1],
    );
  }

  /**
   * @param {ZoomMode} mode
   */
  setZoom(mode) {
    this.#zoom = mode;
    if (this.mode === "continuous") this.#relayoutContinuous();
    else if (this.mode === "spread") this.#paintSpread();
    else this.#render();
  }

  next() {
    if (this.mode === "continuous") {
      this.#scrollByPage(1);
      return;
    }
    if (this.mode === "spread") {
      const at = this.#spreadOf(this.page);
      const next = this.#spreadTable[at + 1];
      if (next) {
        this.page = next[0] + 1;
        this.#paintSpread();
        this.#reportPage();
      }
      return;
    }
    if (this.page < this.pageCount) {
      this.page += 1;
      this.#render();
      this.#reportPage();
    }
  }

  prev() {
    if (this.mode === "continuous") {
      this.#scrollByPage(-1);
      return;
    }
    if (this.mode === "spread") {
      const at = this.#spreadOf(this.page);
      const prev = this.#spreadTable[at - 1];
      if (prev) {
        this.page = prev[0] + 1;
        this.#paintSpread();
        this.#reportPage();
      }
      return;
    }
    if (this.page > 1) {
      this.page -= 1;
      this.#render();
      this.#reportPage();
    }
  }

  /**
   * Jump the continuous column to a page (1-based), before or
   * after the pages are laid out.
   * @param {number} n
   */
  scrollToPage(n) {
    if (this.mode !== "continuous") return;
    const slot =
      this.renderRoot?.querySelector(`.page-slot[data-page="${n}"]`) ?? null;
    if (slot) {
      slot.scrollIntoView({ block: "start" });
      this.page = n;
      this.#reportPage();
    } else this.#pendingScroll = n;
  }

  /**
   * The page label for the current arrangement: "4 of 24" or, in
   * spread mode, the pair "4–5 of 24".
   * @returns {string}
   */
  pageLabel() {
    if (this.mode !== "spread") return "";
    const at = this.#spreadOf(this.page);
    const pages = this.#spreadTable[at] ?? [];
    if (pages.length < 2) return `${pages[0] + 1}`;
    return `${pages[0] + 1}–${pages[pages.length - 1] + 1}`;
  }

  /** Tell the host which page is showing (it updates the position). */
  #reportPage() {
    this.dispatchEvent(
      new CustomEvent("page", {
        detail: {
          page: this.page,
          label: this.pageLabel(),
          total: this.pageCount,
        },
        bubbles: true,
      }),
    );
  }

  /**
   * Paint the current spread: one canvas per page, side by side,
   * centered; the wrap scrolls both axes (safe center). The rung
   * semantics apply to the arrangement — fit-width fills the
   * container with the pair's combined width, fit-page shows the
   * whole spread, numeric rungs magnify within it.
   */
  async #paintSpread() {
    const doc = /** @type {any} */ (this.#doc);
    if (!doc) return;
    const at = Math.max(0, this.#spreadOf(this.page));
    const indices = this.#spreadTable[at] ?? [];
    const wrap = this.renderRoot?.querySelector(".spread-wrap");
    if (!(wrap instanceof HTMLElement)) return;
    for (const canvas of wrap.querySelectorAll("canvas")) canvas.remove();
    const token = ++this.#renderToken;
    this.#task?.cancel?.();
    const wrapStyle = getComputedStyle(wrap);
    const contentWidth = Math.max(
      wrap.clientWidth -
        parseFloat(wrapStyle.paddingLeft) -
        parseFloat(wrapStyle.paddingRight),
      1,
    );
    const contentHeight = Math.max(
      wrap.clientHeight -
        parseFloat(wrapStyle.paddingTop) -
        parseFloat(wrapStyle.paddingBottom),
      1,
    );
    const pairWidth = indices.reduce(
      (sum, index) => sum + (this.pages[index]?.width ?? 0),
      0,
    );
    const fitWidth = contentWidth / (pairWidth || 1);
    const maxHeight = Math.max(
      ...indices.map((index) => this.pages[index]?.height ?? 1),
    );
    const zoom =
      this.#zoom === "fit-width"
        ? fitWidth
        : this.#zoom === "fit-page"
          ? Math.min(fitWidth, contentHeight / maxHeight)
          : (typeof this.#zoom === "number" ? this.#zoom : 1) * fitWidth;
    const ratio = window.devicePixelRatio || 1;
    const tasks = [];
    for (const index of indices) {
      try {
        const pdfPage = await doc.getPage(index + 1);
        if (token !== this.#renderToken) return;
        const viewport = pdfPage.getViewport({ scale: zoom * ratio });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
        canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
        tasks.push(
          pdfPage
            .render({
              canvasContext: /** @type {CanvasRenderingContext2D} */ (
                canvas.getContext("2d")
              ),
              viewport,
            })
            .promise.then(() => {
              if (token !== this.#renderToken) return;
              wrap.querySelector(".spread-row")?.append(canvas);
              this.painted = true;
            }),
        );
      } catch (error) {
        if (!this.#isCancel(error)) this.#fail(error);
      }
    }
    await Promise.allSettled(tasks);
    if (token === this.#renderToken) this.rendering = false;
  }

  /**
   * Page-wise text search over the pdf.js document: yields per-page
   * hit groups ({label, subitems}) and progress ({progress}), the
   * shape the dialog's search loop consumes.
   * @param {string} query
   */
  async *search(query) {
    const doc = /** @type {any} */ (this.#doc);
    const needle = query.toLowerCase();
    if (!doc || !needle) return;
    for (let n = 1; n <= doc.numPages; n++) {
      const text = (await (await doc.getPage(n)).getTextContent()).items
        .map((/** @type {{str: string}} */ item) => item.str)
        .join(" ");
      const lower = text.toLowerCase();
      const excerpts = [];
      let at = lower.indexOf(needle);
      while (at !== -1 && excerpts.length < 5) {
        excerpts.push(
          text.slice(Math.max(0, at - 40), at + needle.length + 40).trim(),
        );
        at = lower.indexOf(needle, at + needle.length);
      }
      if (excerpts.length)
        yield {
          label: `Page ${n}`,
          subitems: excerpts.map((excerpt) => ({ page: n, excerpt })),
        };
      yield { progress: n / doc.numPages };
    }
  }

  /**
   * In continuous mode the tap zones are gone (they would block the
   * native scroll); a tap on the content toggles the chrome, so the
   * wrap reports taps to the dialog. The browser suppresses the
   * click after a real pan gesture — only taps arrive here.
   */
  #onWrapTap = () => {
    if (this.mode === "continuous")
      this.dispatchEvent(
        new CustomEvent("reader-tap", { bubbles: true, composed: true }),
      );
  };

  /**
   * @param {number} direction
   */
  #scrollByPage(direction) {
    const slots = this.#slotList();
    const current = slots.findIndex(
      (slot) => Number(slot.dataset.page) === this.page,
    );
    const target = slots[current + direction];
    if (target) this.scrollToPage(Number(target.dataset.page));
  }

  /**
   * @returns {HTMLElement | null}
   */
  #wrap() {
    const el = this.renderRoot?.querySelector(".scroll-wrap");
    return el instanceof HTMLElement ? el : null;
  }

  /**
   * @returns {HTMLElement[]}
   */
  #slotList() {
    const wrap = this.#wrap();
    return wrap
      ? /** @type {HTMLElement[]} */ ([...wrap.querySelectorAll(".page-slot")])
      : [];
  }

  /** Continuous mode: lay out the column from the measured sizes. */
  async #initContinuous() {
    const doc = /** @type {any} */ (this.#doc);
    if (!doc) return;
    await this.updateComplete;
    this.#relayoutContinuous();
    this.#observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting)
            this.#paintSlot(/** @type {HTMLElement} */ (entry.target));
      },
      { root: this.#wrap(), rootMargin: "150% 0px" },
    );
    for (const slot of this.#slotList()) this.#observer.observe(slot);
    if (this.#pendingScroll) {
      this.scrollToPage(this.#pendingScroll);
      this.#pendingScroll = 0;
    }
  }

  /**
   * The resolved scale for one continuous-mode page. Ladder
   * semantics: numeric rungs are multipliers of the fit-width scale.
   * The fit math measures the wrap's CONTENT box — clientWidth and
   * clientHeight are padding-inclusive, and a fit rung sized against
   * them overflows its own padding (U58: a 32 px residual
   * horizontal scroll at fit-width, exactly twice the wrap padding).
   * @param {number} baseWidth
   * @param {number} baseHeight
   * @returns {number}
   */
  #continuousScale(baseWidth, baseHeight) {
    const wrap = this.#wrap();
    if (!wrap) return 1;
    const style = getComputedStyle(wrap);
    const cssWidth = Math.max(
      wrap.clientWidth -
        (parseFloat(style.paddingLeft) || 0) -
        (parseFloat(style.paddingRight) || 0),
      1,
    );
    const cssHeight = Math.max(
      wrap.clientHeight -
        (parseFloat(style.paddingTop) || 0) -
        (parseFloat(style.paddingBottom) || 0),
      1,
    );
    if (this.#zoom === "fit-width") return cssWidth / baseWidth;
    if (this.#zoom === "fit-page")
      return Math.min(cssWidth / baseWidth, cssHeight / baseHeight);
    const rung = typeof this.#zoom === "number" ? this.#zoom : 1;
    return rung * (cssWidth / baseWidth);
  }

  /** Re-size every slot for the current zoom and repaint the visible. */
  #relayoutContinuous() {
    const wrap = this.#wrap();
    if (!wrap) return;
    const ratio = wrap.scrollHeight ? wrap.scrollTop / wrap.scrollHeight : 0;
    this.#paintEpoch++;
    for (const slot of this.#slotList()) {
      const size = this.pages[Number(slot.dataset.page) - 1];
      if (!size) continue;
      const scale = this.#continuousScale(size.width, size.height);
      // Floored (the wave-27 sub-pixel insurance): a fractional
      // slot width would scroll a hair even at a fit rung.
      slot.style.width = `${Math.floor(size.width * scale)}px`;
      slot.style.height = `${Math.floor(size.height * scale)}px`;
    }
    // Stale canvases carry the old zoom; the visible range repaints
    // immediately, the rest stay blank for the observer to fill.
    this.#paintedPages.clear();
    for (const canvas of wrap.querySelectorAll("canvas")) canvas.remove();
    wrap.scrollTop = ratio * wrap.scrollHeight;
    this.#paintVisible();
    // The observer only fires on intersection flips, but a slot that
    // stays inside the margin window across the relayout still lost
    // its canvas — re-observing forces fresh entries for every slot,
    // repainting the whole margin band around the viewport.
    if (this.#observer)
      for (const slot of this.#slotList()) {
        this.#observer.unobserve(slot);
        this.#observer.observe(slot);
      }
  }

  #paintVisible() {
    const wrap = this.#wrap();
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    for (const slot of this.#slotList()) {
      const rect = slot.getBoundingClientRect();
      if (rect.bottom > wrapRect.top && rect.top < wrapRect.bottom)
        this.#paintSlot(slot);
    }
  }

  /**
   * Lazily paint one continuous-mode slot; skipped when already
   * painted or superseded by a newer zoom relayout.
   * @param {HTMLElement} slot
   */
  async #paintSlot(slot) {
    const n = Number(slot.dataset.page);
    if (!this.#doc || this.#paintedPages.has(n)) return;
    this.#paintedPages.add(n);
    const epoch = this.#paintEpoch;
    try {
      const size = this.pages[n - 1];
      if (!size) return;
      const pdfPage = await /** @type {any} */ (this.#doc).getPage(n);
      const scale = this.#continuousScale(size.width, size.height);
      const ratio = window.devicePixelRatio || 1;
      const viewport = pdfPage.getViewport({ scale: scale * ratio });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      // Floored like the paged canvas: a fractional CSS size on a
      // canvas inside a floored slot would overflow it sub-pixel.
      canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
      canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
      await pdfPage.render({
        canvasContext: /** @type {CanvasRenderingContext2D} */ (
          canvas.getContext("2d")
        ),
        viewport,
      }).promise;
      if (epoch !== this.#paintEpoch || !slot.isConnected) return;
      slot.replaceChildren(canvas);
      this.painted = true;
    } catch (error) {
      this.#paintedPages.delete(n);
      if (!this.#isCancel(error)) this.#fail(error);
    }
  }

  /** Track the page at the top of the continuous viewport. */
  #onScroll = () => {
    const wrap = this.#wrap();
    if (!wrap) return;
    // At the very bottom the last page's top cannot reach the
    // viewport top (the scroll range ends short) — report it.
    if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 2) {
      const last = this.pageCount;
      if (last && this.page !== last) {
        this.page = last;
        this.#reportPage();
      }
      return;
    }
    const top = wrap.getBoundingClientRect().top;
    for (const slot of this.#slotList()) {
      const rect = slot.getBoundingClientRect();
      if (rect.top <= top + 4 && rect.bottom > top + 4) {
        const n = Number(slot.dataset.page);
        if (n !== this.page) {
          this.page = n;
          this.#reportPage();
        }
        break;
      }
    }
  };

  async #load() {
    const { getDocument, GlobalWorkerOptions } = await import(PDFJS_URL);
    GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    const doc = await getDocument({
      data: await /** @type {File} */ (this.file).arrayBuffer(),
      cMapUrl: `${PDFJS_DIR}cmaps/`,
      standardFontDataUrl: `${PDFJS_DIR}standard_fonts/`,
      isEvalSupported: false,
    }).promise;
    this.#doc = doc;
    this.pageCount = doc.numPages;
    // Every arrangement needs the page sizes: continuous lays out
    // slots, paged and spread resolve fit rungs against them.
    const sizes = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const base = (await doc.getPage(n)).getViewport({ scale: 1 });
      sizes.push({ width: base.width, height: base.height });
    }
    this.pages = sizes;
    const docAny = /** @type {any} */ (doc);
    /**
     * @param {any} item
     * @returns {{label: string, href: string, subitems: unknown}}
     */
    const mapOutline = (item) => ({
      label: item.title,
      href: JSON.stringify(item.dest),
      subitems: item.items?.length ? item.items.map(mapOutline) : null,
    });
    this.outline =
      (await docAny.getOutline().catch(() => null))?.map(mapOutline) ?? [];
    if (this.mode === "continuous") {
      this.#pendingScroll = this.#pendingScroll || this.#startPage;
      await this.updateComplete;
      await this.#initContinuous();
    } else if (this.mode === "spread") {
      if (this.#startPage > 1) this.page = this.#startPage;
      await this.updateComplete;
      await this.#paintSpread();
      this.#reportPage();
    } else {
      if (this.#startPage > 1) this.page = this.#startPage;
      await this.#render();
      this.#reportPage();
    }
  }

  /**
   * Resume: the stored page (1-based) the reader opens at, set
   * before load; continuous picks it up via the pending scroll.
   * @param {number} n
   */
  startAt(n) {
    this.#startPage = Math.max(1, Math.min(this.pageCount || n, n));
    if (this.#doc && this.mode === "continuous") {
      this.scrollToPage(this.#startPage);
    } else if (this.#doc) {
      this.page = this.#startPage;
    }
  }

  /**
   * TOC navigation: an outline href resolves through pdf.js to the
   * page index, then the current arrangement shows that page.
   * @param {string} href
   */
  async goToHref(href) {
    const doc = this.#doc;
    if (!doc) return;
    try {
      const dest = JSON.parse(href);
      const resolved =
        typeof dest === "string" ? await doc.getDestination(dest) : dest;
      const index = await doc.getPageIndex(resolved[0]);
      this.showPage(index + 1);
    } catch {
      // An unresolvable TOC entry leaves the view as it is.
    }
  }

  /**
   * Jump to a 1-based page in whatever arrangement is active.
   * @param {number} n
   */
  showPage(n) {
    const page = Math.max(1, Math.min(this.pageCount, n));
    this.#startPage = page;
    if (this.mode === "continuous") {
      this.scrollToPage(page);
      return;
    }
    this.page = page;
    if (this.mode === "spread") this.#paintSpread();
    else this.#render();
    this.#reportPage();
  }

  /**
   * @param {unknown} error
   */
  #fail(error) {
    this.error = error instanceof Error ? error.message : String(error);
    this.dispatchEvent(
      new CustomEvent("fallback-error", { detail: this.error, bubbles: true }),
    );
  }

  /**
   * @param {unknown} error
   * @returns {boolean}
   */
  #isCancel(error) {
    return (
      error instanceof Error &&
      (error.name === "RenderingCancelledException" ||
        /cancel/i.test(error.message))
    );
  }

  /**
   * Serialize paints: cancel the in-flight RenderTask and queue the
   * new paint behind the old one's settlement, so two renders can
   * never hit "Cannot use the same canvas during multiple render()
   * operations".
   */
  async #render() {
    const doc = this.#doc;
    if (!doc || !this.file) return;
    const token = ++this.#renderToken;
    this.#task?.cancel();
    const run = this.#painting.then(() => this.#paintPage(token));
    this.#painting = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
  }

  /**
   * @param {number} token
   */
  async #paintPage(token) {
    if (token !== this.#renderToken) return;
    try {
      const pdfPage = await /** @type {any} */ (this.#doc).getPage(this.page);
      if (token !== this.#renderToken) return;
      // The canvas/wrap exist only in the non-error render branch;
      // the first paint (or a paint racing an error swap) must wait
      // for the DOM.
      let canvas = /** @type {HTMLCanvasElement | null} */ (
        this.renderRoot.querySelector("canvas")
      );
      if (!canvas) {
        await this.updateComplete;
        if (token !== this.#renderToken) return;
        canvas = /** @type {HTMLCanvasElement | null} */ (
          this.renderRoot.querySelector("canvas")
        );
        if (!canvas) return;
      }
      const wrap = this.renderRoot.querySelector(".canvas-wrap");
      const base = pdfPage.getViewport({ scale: 1 });
      // The content box, not the client box: the wrap's 1rem padding
      // must never become scrollable overflow at a fit rung.
      const wrapStyle = wrap ? getComputedStyle(wrap) : null;
      const cssWidth = Math.max(
        (wrap?.clientWidth ?? 0) -
          (wrapStyle
            ? parseFloat(wrapStyle.paddingLeft) +
              parseFloat(wrapStyle.paddingRight)
            : 0),
        1,
      );
      const cssHeight = Math.max(
        (wrap?.clientHeight ?? 0) -
          (wrapStyle
            ? parseFloat(wrapStyle.paddingTop) +
              parseFloat(wrapStyle.paddingBottom)
            : 0),
        1,
      );
      // Ladder semantics: numeric rungs are multipliers of the
      // fit-width scale, not absolute pdf.js scales.
      const zoom =
        this.#zoom === "fit-width"
          ? cssWidth / base.width
          : this.#zoom === "fit-page"
            ? Math.min(cssWidth / base.width, cssHeight / base.height)
            : this.#zoom * (cssWidth / base.width);
      const ratio = window.devicePixelRatio || 1;
      const viewport = pdfPage.getViewport({ scale: zoom * ratio });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      // Floor the CSS size: a fractional canvas a sub-pixel larger
      // than the wrap at a fit rung would expose a scrollable sliver
      // (the Firefox phantom scrollbar); the pixel buffer stays exact.
      canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
      canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
      this.rendering = true;
      const task = pdfPage.render({
        canvasContext: /** @type {CanvasRenderingContext2D} */ (
          canvas.getContext("2d")
        ),
        viewport,
      });
      this.#task = task;
      await task.promise;
      if (token === this.#renderToken) {
        this.rendering = false;
        this.painted = true;
      }
    } catch (error) {
      // A superseded paint's cancellation is expected, not an error.
      if (token === this.#renderToken && !this.#isCancel(error))
        this.#fail(error);
    }
  }

  render() {
    if (this.error) {
      return html`<div class="fallback-error" role="alert">${this.error}</div>`;
    }
    if (this.mode === "continuous") {
      return html`
        <div
          class="scroll-wrap"
          @scroll=${this.#onScroll}
          @click=${this.#onWrapTap}
        >
          ${this.pages.map(
            (size, index) =>
              html`<div
                class="page-slot"
                data-page=${index + 1}
                style="width:${size.width}px;height:${size.height}px"
              ></div>`,
          )}
        </div>
      `;
    }
    if (this.mode === "spread") {
      return html`
        <div class="canvas-wrap spread-wrap">
          <div class="spread-row"></div>
        </div>
      `;
    }
    return html`
      <div class="canvas-wrap">
        <canvas></canvas>
      </div>
    `;
  }

  static styles = css`
    :host {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg);
    }
    .canvas-wrap {
      flex: 1;
      min-height: 0;
      overflow: auto;
      display: grid;
      /* safe center keeps zoomed overflow natively scrollable on
      both axes (plain center clips the start edges). */
      place-items: safe center;
      padding: 1rem;
    }
    canvas {
      /* No page shadows: pages render edge-to-edge clean. */
    }
    /* The U14 dark-theme pattern on a raster: the page area carries
    the theme inversion (the page bed goes dark-mode like the EPUB
    container filter does), and the canvas counter-inverts — the
    net rendering is the page as printed, artwork true-color, in a
    dark surround. */
    :host([dark]) .canvas-wrap,
    :host([dark]) .spread-wrap,
    :host([dark]) .scroll-wrap {
      filter: invert(1) hue-rotate(180deg);
    }
    :host([dark]) canvas {
      filter: invert(1) hue-rotate(180deg);
    }
    .scroll-wrap {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      /* safe center: a zoomed slot wider than the wrap must keep
      its start edge scrollable — plain center leaves the left
      border unreachable by construction (the flexbox trap). */
      align-items: safe center;
      /* Seamless flow: no gap between pages in the column. */
      gap: 0;
      padding: 1rem;
      /* Native scroll keeps both axes; the browser's pinch-zoom is
      excluded so a two-finger gesture reaches the app's pointer
      handlers, which drive the zoom ladder (U56). The zones carry
      touch-action: none in the paginated/spread arrangements for
      the same reason. */
      touch-action: pan-x pan-y;
    }
    .page-slot {
      flex-shrink: 0;
      background: white;
    }
    .page-slot canvas {
      display: block;
    }
    .spread-wrap {
      display: flex;
      align-items: safe center;
      justify-content: safe center;
    }
    .spread-row {
      display: flex;
      /* The pair butts edge-to-edge at the spine — an open book
      has no gutter between its pages; the wrap's padding keeps
      the outer framing. */
      gap: 0;
    }
    .spread-row canvas {
      display: block;
    }
    .fallback-error {
      flex: 1;
      display: grid;
      place-items: center;
      color: var(--muted);
      padding: 2rem;
      text-align: center;
      overflow-wrap: anywhere;
    }
  `;
}

/**
 * Counter-invert book media under the dark theme: the theme filter
 * on ::part(filter) inverts the whole rendered book (text, page
 * backgrounds, artwork); applying the same filter again to media
 * elements restores their authored colors while the page goes dark.
 * picture wrappers are excluded on purpose — their img child would
 * match both and double-invert back to inverted. Theoretical
 * residual: an element with an inline background-image CONTAINING
 * an img double-counters; books essentially never do that.
 */
const MEDIA_COUNTER_CSS = `
  img, video, canvas, svg image, [style*="background-image"] {
    filter: invert(1) hue-rotate(180deg);
  }
`;

/**
 * The full-viewport reader dialog: the app-side book fetch with byte
 * progress and abort, the <foliate-view> embed, auto-hiding chrome,
 * tap zones, TOC and in-book search drawers, CFI-exact progress
 * persistence, and the wake-lock and fullscreen lifecycles.
 */
class ReaderDialog extends LitElement {
  static properties = {
    state: { state: true },
    phase: { state: true },
    download: { state: true },
    error: { state: true },
    chromeVisible: { state: true },
    tocOpen: { state: true },
    searchOpen: { state: true },
    searchQuery: { state: true },
    searchResults: { state: true },
    searchProgress: { state: true },
    searching: { state: true },
    location: { state: true },
    fixed: { state: true },
    flow: { state: true },
    columns: { state: true },
    fontSize: { state: true },
    narrow: { state: true },
    coarse: { state: true },
    dark: { state: true },
    themeState: { state: true },
    fallback: { state: true },
    zoomMode: { state: true },
    layoutMode: { state: true },
    sheetOpen: { state: true },
    detailOpen: { state: true },
  };

  constructor() {
    super();
    // Reactive defaults in the constructor (see BookDrawer).
    this.state = /** @type {"closed" | "loading" | "open" | "error"} */ (
      "closed"
    );
    this.phase = /** @type {"download" | "parse"} */ ("download");
    this.download = /** @type {{received: number, total: number} | null} */ (
      null
    );
    this.error = /** @type {string | null} */ (null);
    this.chromeVisible = true;
    this.tocOpen = false;
    this.searchOpen = false;
    this.searchQuery = "";
    this.searchResults =
      /** @type {{label: string, subitems: {cfi?: string, page?: number, excerpt: string}[]}[]} */ ([]);
    this.searchProgress = 0;
    this.searching = false;
    this.location = /** @type {FoliateLocation | null} */ (null);
    this.fixed = false;
    this.flow = /** @type {"paginated" | "scrolled"} */ ("paginated");
    this.columns = 2;
    this.fontSize = 100;
    this.narrow = false;
    this.coarse = false;
    this.dark = resolvedTheme() === "dark";
    this.themeState = storedTheme();
    this.fallback = false;
    this.zoomMode = /** @type {ZoomMode} */ ("fit-width");
    this.layoutMode = /** @type {"spread" | "single" | "continuous"} */ (
      "spread"
    );
    this.sheetOpen = false;
    this.detailOpen = false;

    this.#view = null;
    this.#controller = null;
    this.#target = null;
    this.#file = null;
    this.#sentinel = null;
    this.#toc = [];
    this.#searchToken = 0;
    this.#hideTimer = 0;
    this.#columnsTouched = false;
    this.#searchTimer = 0;
    const prefs = readPrefs();
    this.fontSize = prefs.fontSize ?? 100;
    this.flow = prefs.flow ?? "paginated";
  }

  #view = /** @type {FoliateView | null} */ (null);
  #controller = /** @type {AbortController | null} */ (null);
  #target = /** @type {{record: BookRecord, entry: FormatEntry} | null} */ (
    null
  );
  #file = /** @type {File | null} */ (null);
  #sentinel = /** @type {WakeLockLike | null} */ (null);
  #toc = /** @type {FoliateTocItem[]} */ ([]);
  #searchToken;
  #hideTimer;
  #columnsTouched;
  #searchTimer;
  #scrubTimer = 0;
  #generation = 0;
  #wheelAcc = 0;
  #wheelAt = 0;
  #toastTimer = 0;
  #holdTimer = 0;
  #gesture = /** @type {{
    zone: Element | null,
    pointerId: number,
    x: number,
    y: number,
    moved: boolean,
    holdFired: boolean,
    vx: number,
    vy: number,
    t: number,
    surface: HTMLElement | null,
  } | null} */ (null);
  #flingRAF = 0;
  #swallowClick = false;
  #swallowTimer = 0;
  /**
   * A live pinch: two coarse pointers on a fixed-layout surface,
   * driving the zoom ladder by span hysteresis. A pinch never
   * pans and a pan never pinches — pointer count decides.
   */
  #pinch = /** @type {{
    a: {id: number, x: number, y: number},
    b: {id: number, x: number, y: number},
    anchor: number,
  } | null} */ (null);
  #narrowQuery = matchMedia("(max-width: 699px)");
  #coarseQuery = matchMedia("(pointer: coarse)");

  connectedCallback() {
    super.connectedCallback();
    this.narrow = this.#narrowQuery.matches;
    this.coarse = this.#coarseQuery.matches;
    this.columns = this.narrow ? 1 : 2;
    this.toggleAttribute("data-dark", this.dark);
    document.addEventListener("keydown", this.#handleKey);
    document.addEventListener("ebooks-theme", this.#syncTheme);
    document.addEventListener("visibilitychange", this.#onVisibility);
    window.addEventListener("pagehide", this.#releaseWakeLock);
    this.addEventListener("pointerdown", this.#onPanStart);
    this.addEventListener("pointermove", this.#onPanMove);
    this.addEventListener("pointerup", this.#onPanEnd);
    this.addEventListener("pointercancel", this.#onPanEnd);
    this.addEventListener("click", this.#swallowPanClick, true);
    this.addEventListener("contextmenu", this.#onZoneContextMenu);
    this.#narrowQuery.addEventListener("change", this.#onBreakpoint);
    this.#coarseQuery.addEventListener("change", this.#onBreakpoint);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.#handleKey);
    document.removeEventListener("ebooks-theme", this.#syncTheme);
    document.removeEventListener("visibilitychange", this.#onVisibility);
    window.removeEventListener("pagehide", this.#releaseWakeLock);
    this.removeEventListener("pointerdown", this.#onPanStart);
    this.removeEventListener("pointermove", this.#onPanMove);
    this.removeEventListener("pointerup", this.#onPanEnd);
    this.removeEventListener("pointercancel", this.#onPanEnd);
    this.removeEventListener("click", this.#swallowPanClick, true);
    this.removeEventListener("contextmenu", this.#onZoneContextMenu);
    this.#narrowQuery.removeEventListener("change", this.#onBreakpoint);
    this.#coarseQuery.removeEventListener("change", this.#onBreakpoint);
    // A dialog removed while open must not leave the page locked.
    document.documentElement.style.overflow = "";
  }

  /**
   * @param {BookRecord} record
   * @param {FormatEntry} entry
   */
  async open(record, entry) {
    // Generation token: every close/supersede bumps it, and each
    // stage of this open bails once it no longer matches — a stale
    // fetch or init must neither resurrect state nor surface as a
    // real error. The teardown for a replaced open runs before the
    // token capture so this open's token survives it.
    if (this.state === "loading" || this.state === "open") this.#teardown();
    const token = ++this.#generation;
    this.#target = { record, entry };
    this.#controller = new AbortController();
    this.state = "loading";
    this.phase = "download";
    this.download = { received: 0, total: entry.size };
    this.error = null;
    this.chromeVisible = true;
    this.tocOpen = false;
    this.searchOpen = false;
    this.sheetOpen = false;
    this.detailOpen = false;
    this.searchResults = [];
    this.location = null;
    this.fallback = false;
    // Fixed layout opens at the breakpoint default: desktop renders
    // two-up spreads, where fit-page shows the whole spread at once
    // (fit-width would scale the spread's combined width into the
    // container, halving each page); mobile portrait shows single
    // pages, where fit-width fills the screen.
    this.zoomMode = this.narrow
      ? /** @type {ZoomMode} */ ("fit-width")
      : /** @type {ZoomMode} */ ("fit-page");
    this.layoutMode = /** @type {"spread" | "single" | "continuous"} */ (
      "single"
    );
    this.dispatchEvent(new CustomEvent("opened", { bubbles: true }));
    try {
      this.#file = await this.#fetchBook(bookUrl(record, entry), entry, token);
      if (token !== this.#generation) return;
      this.phase = "parse";
      // PDFs ride the one pdf.js pager — every layout mode, no
      // adapter to fall back from.
      if (entry.format === "PDF") {
        await this.#startPager();
        return;
      }
      await this.#openView(token);
      if (token !== this.#generation) return;
    } catch (error) {
      // A superseded open belongs to whatever replaced it — teardown
      // already shaped the dialog's state.
      if (token !== this.#generation) return;
      if (this.#isAbort(error)) return;
      this.error = error instanceof Error ? error.message : String(error);
      this.state = "error";
    }
  }

  /** Close and reset; safe to call from anywhere. */
  close() {
    this.#teardown();
  }

  #teardown() {
    if (this.state === "closed") return;
    this.#generation++;
    this.#releaseWakeLock();
    this.#controller?.abort();
    this.#controller = null;
    this.#teardownViewOnly();
    this.#file = null;
    this.#target = null;
    this.#toc = [];
    this.state = "closed";
    this.fallback = false;
    this.sheetOpen = false;
    this.detailOpen = false;
    clearTimeout(this.#hideTimer);
    clearTimeout(this.#toastTimer);
    clearTimeout(this.#holdTimer);
    cancelAnimationFrame(this.#flingRAF);
    this.#flingRAF = 0;
    this.#gesture = null;
    this.dispatchEvent(new CustomEvent("closed", { bubbles: true }));
  }

  /**
   * Fetch the book with byte progress; the signal belongs to the
   * dialog's AbortController, and the generation token stops the
   * progress loop once a superseding close replaces this open.
   * @param {string} url
   * @param {FormatEntry} entry
   * @param {number} token
   * @returns {Promise<File>}
   */
  async #fetchBook(url, entry, token) {
    const signal = this.#controller?.signal;
    const response = await fetch(url, { signal, cache: "no-cache" });
    if (token !== this.#generation)
      throw new DOMException("open superseded", "AbortError");
    if (!response.ok)
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    // entry.size is the db's on-disk size, so the bar also works under
    // transparent encoding where Content-Length describes the wire
    // form. Without a body, fall back to a single blob read.
    const total = entry.size || 0;
    let blob;
    if (response.body) {
      /** @type {Uint8Array<ArrayBuffer>[]} */
      const chunks = [];
      let received = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (token !== this.#generation)
          throw new DOMException("open superseded", "AbortError");
        if (done) break;
        if (!value) continue;
        chunks.push(value);
        received += value.length;
        this.download = { received, total };
      }
      blob = new Blob(chunks);
    } else {
      blob = await response.blob();
    }
    const name = decodeURIComponent(url.split("/").pop() ?? "book");
    return new File([blob], name);
  }

  /**
   * @param {number} token
   */
  async #openView(token) {
    await import(FOLIATE_URL);
    if (token !== this.#generation) return;
    const view = document.createElement("foliate-view");
    this.#view = view;
    view.addEventListener("relocate", this.#onRelocate);
    view.addEventListener("load", this.#onLoad);
    view.addEventListener("external-link", this.#onExternalLink);
    await this.updateComplete;
    const stage = this.renderRoot.querySelector(".stage");
    stage?.append(view);
    try {
      await view.open(/** @type {File} */ (this.#file));
      if (token !== this.#generation) return;
      this.fixed = view.isFixedLayout;
      this.#toc = view.book.toc ?? [];
      this.#applyLayout();
      this.#applyStyles();
      if (this.fixed) {
        // The fxl host's own :host { justify-content: center } has the
        // flexbox centering trap: overflow toward the start edge is
        // unreachable by native scroll. safe center falls back to
        // start alignment when the content overflows, so the whole
        // zoomed spread stays natively scrollable (the vertical axis
        // already escapes the trap via the frames' margin-block:
        // auto). The pan gesture drives this native scroll.
        view.renderer.style.justifyContent = "safe center";
        this.#setZoom(this.zoomMode);
      }
      const record = /** @type {{record: BookRecord, entry: FormatEntry}} */ (
        this.#target
      ).record;
      const stored = readProgress(record.uuid);
      // CFI-exact resume. A stored CFI that no longer resolves, or
      // one that resolves to a target the renderer silently drops
      // (paginator.goTo no-ops on unrenderable indices), leaves
      // lastLocation unset — that is the stale signal: reset to
      // unread and start fresh.
      let resumed = false;
      if (stored?.cfi) {
        try {
          await view.init({ lastLocation: stored.cfi });
          resumed = view.lastLocation != null;
        } catch {
          resumed = false;
        }
        if (token !== this.#generation) return;
      }
      if (!resumed) {
        if (stored) removeProgress(record.uuid);
        await view.init({});
        if (token !== this.#generation) return;
      }
    } catch (error) {
      this.#teardownViewOnly();
      throw error;
    }
    // The book is rendered: the parse spinner yields to the reader.
    this.state = "open";
    this.#showChrome();
    this.#acquireWakeLock();
  }

  #teardownViewOnly() {
    // view.close() can itself throw when the renderer never finished
    // its first render (foliate's paginator destroy() assumes a
    // rendered view); never let it mask the original error or wedge
    // a teardown racing the parse phase.
    try {
      this.#view?.close();
    } catch (error) {
      console.error("ebooks-web: closing a failed view", error);
    }
    this.#view?.remove();
    this.#view = null;
  }

  /**
   * Start the pdf.js pager for the open PDF: one engine, every
   * layout mode, no adapter to fall back from. Page-granular resume
   * jumps to the stored page.
   * @returns {Promise<void>}
   */
  async #startPager() {
    this.#teardownViewOnly();
    this.fallback = true;
    this.fixed = true;
    this.state = "open";
    const record = this.#target?.record;
    const stored = record ? readProgress(record.uuid) : null;
    await this.updateComplete;
    const pager = this.#fallbackEl();
    pager?.setZoom(this.zoomMode);
    if (stored?.page) pager?.startAt(stored.page);
    this.#toc = [];
    this.#showChrome();
    this.#acquireWakeLock();
  }

  /**
   * Switch the layout mode — an arrangement change on the one
   * pager, keeping the page showing. (EPUBs never reach this: the
   * controls render only for the pager.)
   * @param {"spread" | "single" | "continuous"} mode
   * @returns {Promise<void>}
   */
  async #setLayout(mode) {
    if (!this.fallback || this.layoutMode === mode) return;
    this.layoutMode = mode;
    await this.updateComplete;
    const pager = this.#fallbackEl();
    // The pager's updated() re-initializes around this.page; the
    // position bar follows its page event.
    pager?.showPage(pager?.page ?? 1);
  }

  /**
   * The arrangement segmented control: Pages | Spread (fixed
   * only) | Continuous — one vocabulary over foliate's flow
   * attribute and the pager's modes, both of which stay
   * implementation details. Cols stays its own EPUB-only control.
   * The sheet keeps the mobile pair (Spread stays a desktop
   * toolbar offering, as before this wave).
   * @param {boolean} [inSheet] Wrap clicks in the sheet's
   * auto-close semantics.
   */
  #arrangementTpl(inSheet = false) {
    const wrap = (/** @type {() => void} */ fn) =>
      inSheet ? () => this.#sheetAction(fn) : fn;
    if (this.fallback) {
      const pressed =
        this.layoutMode === "continuous"
          ? "continuous"
          : this.layoutMode === "spread" && !inSheet
            ? "spread"
            : "pages";
      return html`
        <span class="segmented" role="group" aria-label="Arrangement">
          <button
            class="control"
            aria-label="Pages"
            aria-pressed=${pressed === "pages"}
            @click=${wrap(() => this.#setLayout("single"))}
          >
            Pages
          </button>
          ${
            inSheet
              ? nothing
              : html`<button
                  class="control"
                  aria-label="Spread"
                  aria-pressed=${pressed === "spread"}
                  @click=${wrap(() => this.#setLayout("spread"))}
                >
                  Spread
                </button>`
          }
          <button
            class="control"
            aria-label="Continuous"
            aria-pressed=${pressed === "continuous"}
            @click=${wrap(() => this.#setLayout("continuous"))}
          >
            Continuous
          </button>
        </span>
      `;
    }
    const pressed = this.flow === "paginated" ? "pages" : "continuous";
    return html`
      <span class="segmented" role="group" aria-label="Arrangement">
        <button
          class="control"
          aria-label="Pages"
          aria-pressed=${pressed === "pages"}
          @click=${wrap(() => this.#setArrangement("pages"))}
        >
          Pages
        </button>
        <button
          class="control"
          aria-label="Continuous"
          aria-pressed=${pressed === "continuous"}
          @click=${wrap(() => this.#setArrangement("continuous"))}
        >
          Continuous
        </button>
      </span>
    `;
  }

  /**
   * A navigation failure mid-book is an EPUB renderer error; the
   * position stays where it was.
   * @param {Promise<unknown>} promise
   */
  #nav(promise) {
    promise.catch((error) =>
      console.error("ebooks-web: navigation failed", error),
    );
  }

  #pageBack() {
    if (this.fallback) {
      this.#fallbackEl()?.prev();
      return;
    }
    this.#nav(this.#view?.goLeft() ?? Promise.resolve());
  }

  #pageForward() {
    if (this.fallback) {
      this.#fallbackEl()?.next();
      return;
    }
    this.#nav(this.#view?.goRight() ?? Promise.resolve());
  }

  /**
   * @returns {PdfFallback | null}
   */
  #fallbackEl() {
    const el = this.renderRoot.querySelector("pdf-fallback");
    return el instanceof PdfFallback ? el : null;
  }

  /**
   * @param {ZoomMode} mode
   */
  #setZoom(mode) {
    this.zoomMode = mode;
    if (this.fallback) {
      this.#fallbackEl()?.setZoom(mode);
      return;
    }
    // The fit rungs are renderer-native strings; the numeric rungs
    // are viewport-relative multipliers that resolve against the
    // current spread's fit-width scale.
    const scale =
      typeof mode === "number" ? this.#fxlFitWidthScale() * mode : mode;
    this.#view?.renderer.setAttribute("zoom", String(scale));
  }

  /**
   * The foliate fixed-layout fit-width scale for the current spread:
   * the renderer width over the combined width of the mounted,
   * visible page frames (portrait rendering hides the non-target
   * frame's wrapper, blank frames carry no viewport meta).
   * @returns {number}
   */
  #fxlFitWidthScale() {
    const renderer = this.#view?.renderer;
    if (!renderer) return 1;
    const containerWidth = renderer.getBoundingClientRect().width || 1;
    let pageWidth = 0;
    for (const { doc } of renderer.getContents?.() ?? []) {
      const meta =
        doc?.querySelector('meta[name="viewport"]')?.getAttribute("content") ??
        "";
      const width = Number((/width=([\d.]+)/.exec(meta) ?? [])[1]);
      if (!width) continue;
      const wrap = doc.defaultView?.frameElement?.parentElement;
      if (wrap && getComputedStyle(wrap).display === "none") continue;
      pageWidth += width;
    }
    return pageWidth ? containerWidth / pageWidth : 1;
  }

  /**
   * Walk the zoom ladder one rung; clamped presses change nothing.
   * @param {number} direction 1 zooms in, -1 zooms out.
   */
  #bumpZoom(direction) {
    let index = ZOOM_LADDER.indexOf(this.zoomMode);
    if (index === -1) index = 1;
    const next =
      ZOOM_LADDER[
        Math.min(ZOOM_LADDER.length - 1, Math.max(0, index + direction))
      ];
    if (next === this.zoomMode) return;
    this.#setZoom(next);
    this.#showZoomToast();
  }

  /**
   * Ctrl+scroll steps the ladder like the steppers: one rung per
   * accumulated gesture, so a trackpad burst or a mouse notch both
   * land on a single rung.
   */
  #onWheel = (/** @type {WheelEvent} */ event) => {
    if (!this.fixed || !event.ctrlKey || this.state !== "open") return;
    event.preventDefault();
    const now = Date.now();
    if (now - this.#wheelAt > 400) this.#wheelAcc = 0;
    this.#wheelAt = now;
    this.#wheelAcc += event.deltaY;
    if (Math.abs(this.#wheelAcc) >= 80) {
      this.#bumpZoom(this.#wheelAcc < 0 ? 1 : -1);
      this.#wheelAcc = 0;
    }
  };

  /**
   * The toast is the only zoom-level display: a fading pill that
   * names the rung, announced to assistive tech via role=status.
   */
  #showZoomToast() {
    const el = this.renderRoot?.querySelector(".zoom-toast");
    if (!(el instanceof HTMLElement)) return;
    el.textContent = zoomRungLabel(this.zoomMode);
    el.classList.remove("show");
    // The reflow restarts the appear; the timer fades it out.
    void el.offsetWidth;
    el.classList.add("show");
    clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => el.classList.remove("show"), 1200);
  }

  #onFallbackError = (/** @type {CustomEvent<string>} */ event) => {
    this.error = event.detail;
    this.fallback = false;
    this.state = "error";
  };

  /**
   * The fallback pager's page reports flow into the position bar.
   * In-memory only: the stored foliate CFI stays authoritative for
   * the next open (a null-CFI progress write would read as stale).
   * @param {CustomEvent<number>} event
   */
  #onFallbackPage = (
    /** @type {CustomEvent<{page: number, label: string, total: number}>} */ event,
  ) => {
    const { page, label, total } = event.detail;
    if (!total || !page) return;
    this.location = {
      ...(this.location ?? { cfi: "", fraction: 0 }),
      section: { current: page - 1, total, label: label || undefined },
      fraction: page / total,
    };
    // Page-granular resume: the pager reports, the progress store
    // keeps the page (PDFs never carry a foliate CFI).
    const record = this.#target?.record;
    if (record) writeProgress(record.uuid, null, page / total, page);
  };

  #onPagerOutline = (/** @type {CustomEvent<FoliateTocItem[]>} */ event) => {
    this.#toc = event.detail;
  };

  /** Paginator attributes per breakpoint; fixed layout ignores these. */
  #applyLayout() {
    const view = this.#view;
    if (!view) return;
    const renderer = view.renderer;
    renderer.setAttribute("flow", this.flow);
    // px, via measurePx: the paginator's parseFloat must never see
    // a rem value (42rem parsed as 42 px gives ~4-character lines
    // in scrolled flow).
    renderer.setAttribute("max-inline-size", measurePx(this.narrow ? 34 : 42));
    renderer.setAttribute(
      "max-column-count",
      String(this.fixed ? 1 : this.columns),
    );
  }

  /** Font size through the paginator's setStyles; a no-op on fixed layout. */
  #applyStyles() {
    // Under the dark theme the media counter-filter rides along the
    // same channel: setStyles restyles every section the paginator
    // renders, current and future.
    let css = `html { font-size: ${this.fontSize}%; }`;
    if (this.dark) css += MEDIA_COUNTER_CSS;
    this.#view?.renderer.setStyles?.(css);
  }

  /**
   * Fixed-layout (PDF) pages get no setStyles channel — inject the
   * media counter-filter as a style element into each loaded doc.
   * @param {Document} doc
   */
  #applyMediaCounter(doc) {
    doc.getElementById("ebooks-media-counter")?.remove();
    if (!this.dark) return;
    const style = doc.createElement("style");
    style.id = "ebooks-media-counter";
    style.textContent = MEDIA_COUNTER_CSS;
    doc.documentElement.append(style);
  }

  /** Re-apply the media counter to the fixed-layout pages on view. */
  #applyMediaCounterToContents() {
    if (!this.fixed) return;
    const contents = this.#view?.renderer?.getContents?.() ?? [];
    for (const { doc } of contents) {
      if (doc) this.#applyMediaCounter(doc);
    }
  }

  #onRelocate = (/** @type {CustomEvent<FoliateLocation>} */ event) => {
    this.location = event.detail;
    const record = this.#target?.record;
    if (record)
      writeProgress(record.uuid, event.detail.cfi, event.detail.fraction);
    // A numeric rung is viewport-relative, so a new spread re-resolves
    // it against its own pages (the rung itself is unchanged).
    if (this.fixed && !this.fallback && typeof this.zoomMode === "number")
      this.#view?.renderer.setAttribute(
        "zoom",
        String(this.#fxlFitWidthScale() * this.zoomMode),
      );
  };

  #onLoad = (
    /** @type {CustomEvent<{doc: Document, index: number}>} */ event,
  ) => {
    const { doc } = event.detail;
    // Events inside the blob iframe do not reach the parent document.
    doc.addEventListener("mousemove", this.#wakeChrome);
    doc.addEventListener("keydown", this.#handleKey);
    doc.addEventListener("wheel", this.#onWheel, { passive: false });
    // Fixed-layout pages have no setStyles channel; the dark-theme
    // media counter rides in as a style element per loaded page.
    if (this.fixed) this.#applyMediaCounter(doc);
  };

  /**
   * @param {import("lit").PropertyValues} changed
   */
  willUpdate(changed) {
    if (changed.has("dark")) this.toggleAttribute("data-dark", this.dark);
    if (changed.has("state")) {
      this.toggleAttribute("hidden", this.state === "closed");
      // The reader is a fullscreen modal: while it is open the page
      // behind must not scroll (touchpad gestures at fit rungs would
      // chain to the catalog and move a scrollbar with nothing the
      // user can see moving). clip over hidden: no scrollbar, no
      // scroll container, no chaining.
      document.documentElement.style.overflow =
        this.state === "closed" ? "" : "clip";
    }
    if (changed.has("narrow") || changed.has("coarse")) this.#applyLayout();
  }

  /**
   * @param {import("lit").PropertyValues} changed
   */
  updated(changed) {
    super.updated(changed);
    if (this.state !== "open") return;
    // The TOC and search drawers start below the top bar; publish
    // its measured height so the CSS does not hardcode it.
    const bar = /** @type {HTMLElement | null} */ (
      this.renderRoot.querySelector(".toolbar.top")
    );
    if (bar)
      this.style.setProperty(
        "--reader-top-bar",
        `${Math.ceil(bar.offsetHeight)}px`,
      );
  }

  #handleKey = (/** @type {KeyboardEvent} */ event) => {
    if (this.state === "closed" || event.defaultPrevented) return;
    if (
      event.target instanceof Element &&
      event.target.closest("input, select, textarea, [contenteditable]")
    )
      return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        if (this.state === "loading") this.close();
        else if (this.detailOpen) this.detailOpen = false;
        else if (this.sheetOpen) this.sheetOpen = false;
        else if (this.searchOpen) this.#closeSearch();
        else if (this.tocOpen) this.tocOpen = false;
        else this.close();
        return;
      case "/":
        if (this.state === "open" && plain) {
          event.preventDefault();
          this.#openSearch();
        }
        return;
      case "f":
        if (this.state === "open" && plain && this.#fullscreenSupported) {
          event.preventDefault();
          this.#toggleFullscreen();
        }
        return;
      case "t":
        if (this.state === "open" && plain) {
          event.preventDefault();
          cycleTheme();
        }
        return;
      case " ":
      case "ArrowRight":
        if (this.state === "open" && !this.searchOpen) {
          event.preventDefault();
          this.#pageForward();
          this.#armHide();
        }
        return;
      case "ArrowLeft":
        if (this.state === "open" && !this.searchOpen) {
          event.preventDefault();
          this.#pageBack();
          this.#armHide();
        }
        return;
    }
  };

  get #fullscreenSupported() {
    return document.fullscreenEnabled === true;
  }

  #toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      this.requestFullscreen().catch(() => {});
    }
  }

  #syncTheme = () => {
    const wasDark = this.dark;
    this.themeState = storedTheme();
    this.dark = resolvedTheme() === "dark";
    if (wasDark !== this.dark) {
      // Restyle the rendered book: setStyles covers reflowable
      // sections; the fixed-layout pages carry a style element.
      this.#applyStyles();
      this.#applyMediaCounterToContents();
    }
  };

  #onBreakpoint = () => {
    this.narrow = this.#narrowQuery.matches;
    this.coarse = this.#coarseQuery.matches;
    if (!this.#columnsTouched) this.columns = this.narrow ? 1 : 2;
    this.#applyLayout();
  };

  #onVisibility = () => {
    if (document.visibilityState === "visible") this.#acquireWakeLock();
  };

  async #acquireWakeLock() {
    if (
      this.state !== "open" ||
      document.visibilityState !== "visible" ||
      !("wakeLock" in navigator) ||
      this.#sentinel?.released === false
    )
      return;
    try {
      this.#sentinel = /** @type {WakeLockLike} */ (
        await navigator.wakeLock.request("screen")
      );
    } catch {
      // System denials (power save, hidden tab) degrade silently.
    }
  }

  #releaseWakeLock = () => {
    const sentinel = this.#sentinel;
    this.#sentinel = null;
    if (sentinel && sentinel.released === false)
      sentinel.release().catch(() => {});
  };

  #showChrome() {
    this.chromeVisible = true;
    this.#armHide();
  }

  #armHide() {
    clearTimeout(this.#hideTimer);
    if (
      this.state !== "open" ||
      this.tocOpen ||
      this.searchOpen ||
      this.detailOpen ||
      this.sheetOpen
    )
      return;
    this.#hideTimer = setTimeout(
      () => {
        this.chromeVisible = false;
      },
      this.coarse ? 3500 : 2500,
    );
  }

  #wakeChrome = () => {
    // Touch input synthesizes mousemove; only mouse use shows chrome.
    if (this.coarse) return;
    if (!this.chromeVisible) this.chromeVisible = true;
    this.#armHide();
  };

  #toggleChrome() {
    // Symmetric on coarse pointers: hidden → show and arm the idle
    // timer; visible → hide now and cancel it. Panels own the screen
    // while open — their surfaces consume taps and the toggle stays
    // inert behind them. Desktop never reaches this (tap zones are
    // coarse-only; mouse-move wake + auto-hide own the chrome there).
    if (this.tocOpen || this.searchOpen || this.detailOpen || this.sheetOpen)
      return;
    this.chromeVisible = !this.chromeVisible;
    if (this.chromeVisible) this.#armHide();
    else clearTimeout(this.#hideTimer);
  }

  /**
   * The scrollable element a touch drag pans: the fxl renderer host
   * (its own overflow: auto) or the paged fallback's canvas wrap.
   * Continuous mode never gets here — it scrolls natively.
   * @returns {HTMLElement | null}
   */
  #panSurface() {
    if (this.fallback) {
      const wrap =
        this.#fallbackEl()?.shadowRoot?.querySelector(".canvas-wrap");
      return wrap instanceof HTMLElement ? wrap : null;
    }
    const renderer = this.#view?.renderer;
    return renderer instanceof HTMLElement ? renderer : null;
  }

  /**
   * A touch on a zone is one gesture with three outcomes: a short
   * tap keeps the zone's click (paging, chrome), a drag pans the
   * zoomed fixed-layout page through the surface's NATIVE scroll
   * (browser clamps at the content edges, no rubber-banding; a
   * release with velocity adds a decaying fling for momentum), and
   * a still press held past 400 ms drops the zone out of hit-testing
   * (pointer-events: none) so the browser's ~500 ms long-press
   * gesture re-hit-tests the point against the content and selects
   * the pressed word natively — no synthesis, pure pass-through.
   * Pointer capture keeps this dialog's own pointer events flowing
   * to the zone while it is transparent, so the lifecycle (restore
   * on release, swallow the trailing click) always completes.
   * Host-level listeners see shadow-internal events retargeted to
   * the host; composedPath() exposes the original target.
   *
   * Two pointers are a pinch (fixed layout only): the gesture
   * converts, the pan stops, and the span drives the zoom ladder
   * by hysteresis. Continuous mode has no zones — a wrap touch
   * records the gesture only so a second finger can convert it;
   * its single-finger scroll stays native (U56).
   */
  #onPanStart = (/** @type {PointerEvent} */ event) => {
    this.#swallowClick = false;
    if (!this.coarse || this.state !== "open") return;
    const first = event.composedPath()[0];
    const zone = first instanceof Element ? first.closest(".tapzone") : null;
    const wrap =
      zone == null && first instanceof Element
        ? first.closest(".scroll-wrap")
        : null;
    if (!zone && !wrap) return;
    const live = this.#gesture;
    // A second finger converts the live gesture into a pinch —
    // unless the long-press already gave the gesture away (the
    // selection flow owns it) or this is reflowable content (the
    // ladder is fixed-layout; an EPUB pinch stays inert).
    if (live && !live.holdFired && event.pointerId !== live.pointerId) {
      if (this.fixed) this.#beginPinch(live, event, zone);
      return;
    }
    if (live) return;
    if (zone) zone.setPointerCapture?.(event.pointerId);
    this.#gesture = {
      zone,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      holdFired: false,
      vx: 0,
      vy: 0,
      t: Date.now(),
      surface: null,
    };
    clearTimeout(this.#holdTimer);
    if (zone) {
      this.#holdTimer = setTimeout(() => {
        const g = this.#gesture;
        if (!g || g.moved) return;
        g.holdFired = true;
        /** @type {HTMLElement} */ (zone).style.pointerEvents = "none";
        // Clear any selection the content carries BEFORE the engine's
        // ~500 ms native long-press can fire: a stale selection (a
        // previous press's word) must not read as "native already
        // selected" at release, and native has not fired yet at this
        // point on any engine.
        this.#clearFrameSelection(g);
      }, 400);
    }
    // Wrap gestures never pan through the handler — the native
    // scroll owns them; the recording exists for pinch detection.
    if (!zone) return;
    if (!this.fixed) return;
    const surface = this.#panSurface();
    if (!surface) return;
    cancelAnimationFrame(this.#flingRAF);
    this.#flingRAF = 0;
    this.#gesture.surface = surface;
  };

  /**
   * Two fingers on a fixed-layout surface: capture the second
   * pointer, drop the pan, and anchor the span. The ladder walks
   * one rung per hysteresis band crossed; the toast announces
   * each rung like every other ladder driver.
   * @param {{pointerId: number, x: number, y: number, moved: boolean, surface: HTMLElement | null}} gesture
   * @param {PointerEvent} event
   * @param {Element | null} zone
   */
  #beginPinch(gesture, event, zone) {
    zone?.setPointerCapture?.(event.pointerId);
    clearTimeout(this.#holdTimer);
    this.#pinch = {
      a: { id: gesture.pointerId, x: gesture.x, y: gesture.y },
      b: { id: event.pointerId, x: event.clientX, y: event.clientY },
      anchor: Math.max(
        1,
        Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y),
      ),
    };
    // A pinch never pans: the pan state stands down.
    gesture.surface = null;
    gesture.moved = true;
  }

  #onPanMove = (/** @type {PointerEvent} */ event) => {
    const pinch = this.#pinch;
    if (pinch) {
      const point =
        event.pointerId === pinch.a.id
          ? pinch.a
          : event.pointerId === pinch.b.id
            ? pinch.b
            : null;
      if (!point) return;
      point.x = event.clientX;
      point.y = event.clientY;
      const span = Math.hypot(pinch.b.x - pinch.a.x, pinch.b.y - pinch.a.y);
      if (span >= pinch.anchor * PINCH_HYSTERESIS) {
        this.#bumpZoom(1);
        pinch.anchor = span;
      } else if (span <= pinch.anchor / PINCH_HYSTERESIS) {
        this.#bumpZoom(-1);
        pinch.anchor = span;
      }
      return;
    }
    const g = this.#gesture;
    if (!g || event.pointerId !== g.pointerId) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < 8) return;
    if (!g.moved) clearTimeout(this.#holdTimer);
    // Movement past the threshold after the flip converts the
    // gesture into a drag: the zone restores (the pan needs it not)
    // and the release takes the pan path, not the selection.
    if (g.moved === false && g.holdFired) {
      g.holdFired = false;
      if (g.zone)
        /** @type {HTMLElement} */ (g.zone).style.pointerEvents = "";
    }
    g.moved = true;
    if (!g.surface) {
      g.x = event.clientX;
      g.y = event.clientY;
      return;
    }
    const now = Date.now();
    const dt = Math.max(1, now - g.t);
    // px/ms, smoothed; the content moves against the finger.
    g.vx = g.vx * 0.6 - (dx / dt) * 0.4;
    g.vy = g.vy * 0.6 - (dy / dt) * 0.4;
    g.surface.scrollLeft -= dx;
    g.surface.scrollTop -= dy;
    g.x = event.clientX;
    g.y = event.clientY;
    g.t = now;
  };

  #onPanEnd = (/** @type {PointerEvent} */ event) => {
    const pinch = this.#pinch;
    if (
      pinch &&
      (event.pointerId === pinch.a.id || event.pointerId === pinch.b.id)
    ) {
      // Either finger ends the pinch; both fingers' trailing
      // clicks are swallowed (two fingers can tap twice).
      this.#pinch = null;
      this.#gesture = null;
      this.#swallowClick = true;
      return;
    }
    const g = this.#gesture;
    if (!g || event.pointerId !== g.pointerId) return;
    this.#gesture = null;
    clearTimeout(this.#holdTimer);
    // A held press restored the zone as the touch lifted; its
    // trailing click must not page or toggle chrome — the user was
    // selecting.
    if (g.holdFired) {
      if (g.zone) /** @type {HTMLElement} */ (g.zone).style.pointerEvents = "";
      this.#swallowClick = true;
      this.#selectPressedWord(g);
      return;
    }
    if (!g.moved || !g.surface) return;
    this.#swallowClick = true;
    // Momentum: continue the native scroll, decaying; the native
    // clamps end it at the content edges.
    let vx = g.vx * 16;
    let vy = g.vy * 16;
    if (Math.hypot(vx, vy) < 1) return;
    const surface = g.surface;
    const step = () => {
      vx *= 0.92;
      vy *= 0.92;
      const before = surface.scrollLeft + surface.scrollTop;
      surface.scrollLeft += vx;
      surface.scrollTop += vy;
      const moved = surface.scrollLeft + surface.scrollTop !== before;
      if (Math.hypot(vx, vy) < 0.4 || !moved) {
        this.#flingRAF = 0;
        return;
      }
      this.#flingRAF = requestAnimationFrame(step);
    };
    this.#flingRAF = requestAnimationFrame(step);
  };

  /** A drag's, hold's, or pinch's trailing clicks are not taps. */
  #swallowPanClick = (/** @type {Event} */ event) => {
    if (!this.#swallowClick) return;
    event.stopPropagation();
    event.preventDefault();
    // Two fingers can produce two trailing clicks; the flag clears
    // on a short timer so both die.
    clearTimeout(this.#swallowTimer);
    this.#swallowTimer = setTimeout(() => {
      this.#swallowClick = false;
    }, 300);
  };

  /**
   * A real touch long-press also fires the context menu on the
   * pressed (non-text) zone — the browser's byproduct of the same
   * gesture that selects. Suppress it on coarse pointers so a hold
   * shows the selection, not a menu; desktop right-click keeps its
   * menu (fine pointers pass through).
   */
  #onZoneContextMenu = (/** @type {Event} */ event) => {
    if (!this.coarse || this.state !== "open") return;
    const first = event.composedPath()[0];
    const zone = first instanceof Element ? first.closest(".tapzone") : null;
    if (zone) event.preventDefault();
  };

  /**
   * The content iframe under a page point, if any: the visible
   * sections' docs are checked for a frame rect containing the
   * point (the fallback renders canvases — no docs, no synthesis).
   * @param {{x: number, y: number}} press
   * @returns {{doc: Document, selection: Selection | null} | null}
   */
  #frameAt(press) {
    for (const { doc } of this.#view?.renderer?.getContents?.() ?? []) {
      const frame = doc?.defaultView?.frameElement;
      if (!(frame instanceof HTMLElement) || !doc.body) continue;
      const rect = frame.getBoundingClientRect();
      if (
        press.x < rect.left ||
        press.x > rect.right ||
        press.y < rect.top ||
        press.y > rect.bottom
      )
        continue;
      return { doc, selection: doc.defaultView?.getSelection() ?? null };
    }
    return null;
  }

  /**
   * Drop whatever selection the content frame under the press
   * carries (see the hold timer: runs before any native long-press).
   * @param {{x: number, y: number}} press
   */
  #clearFrameSelection(press) {
    this.#frameAt(press)?.selection?.removeAllRanges();
  }

  /**
   * A still press released after the hold: where the engine's
   * native long-press did not select — Firefox commits the gesture
   * target at pointerdown and never re-hit-tests into the content;
   * headless Chromium anchors but never expands the word —
   * synthesize the word selection at the press point. Engines whose
   * native selection ran keep theirs: a non-empty selection at
   * release means native won and this does nothing.
   * @param {{x: number, y: number}} press
   */
  #selectPressedWord(press) {
    const found = this.#frameAt(press);
    if (!found) return;
    const { doc, selection } = found;
    if (selection && selection.toString().length > 0) return;
    const frame = /** @type {HTMLElement} */ (doc.defaultView?.frameElement);
    // Focus the frame before selecting: Firefox paints the
    // touch-selection UI only for the active selection's document,
    // and no part of this gesture stack ever focuses the content
    // (pointer capture keeps every event on the zone) — without
    // this, the first press's synthesized selection is set in the
    // DOM but invisible, and only the NEXT press (operating with
    // the frame already the active selection context) shows one.
    doc.defaultView?.focus?.();
    const rect = frame.getBoundingClientRect();
    const scaleX = rect.width / (doc.defaultView?.innerWidth || rect.width);
    const scaleY = rect.height / (doc.defaultView?.innerHeight || rect.height);
    const localX = (press.x - rect.left) / (scaleX || 1);
    const localY = (press.y - rect.top) / (scaleY || 1);
    const caret = this.#caretAt(doc, localX, localY);
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return;
    const text = /** @type {Text} */ (caret.node).textContent ?? "";
    const word = this.#wordAround(text, caret.offset);
    if (!word || !selection) return;
    const range = doc.createRange();
    range.setStart(caret.node, word.start);
    range.setEnd(caret.node, word.end);
    selection.removeAllRanges();
    selection.addRange(range);
    // The touch stream's default focus resolution lands after this
    // handler (touchend focuses the pressed target, blurring the
    // frame the synchronous call had focused); re-establish the
    // frame as the active selection context once it settles.
    setTimeout(() => doc.defaultView?.focus?.(), 0);
  }

  /**
   * The caret position at a frame-local point: the standard
   * caretPositionFromPoint first, Chromium's legacy
   * caretRangeFromPoint as the fallback shape.
   * @param {Document} doc
   * @param {number} x
   * @param {number} y
   * @returns {{node: Node, offset: number} | null}
   */
  #caretAt(doc, x, y) {
    if (typeof doc.caretPositionFromPoint === "function") {
      const pos = doc.caretPositionFromPoint(x, y);
      return pos ? { node: pos.offsetNode, offset: pos.offset } : null;
    }
    if (typeof doc.caretRangeFromPoint === "function") {
      const range = doc.caretRangeFromPoint(x, y);
      return range
        ? { node: range.startContainer, offset: range.startOffset }
        : null;
    }
    return null;
  }

  /**
   * The pressed word's bounds around a caret offset: letters and
   * digits, matching the native word-selection feel — never more.
   * @param {string} text
   * @param {number} offset
   * @returns {{start: number, end: number} | null}
   */
  #wordAround(text, offset) {
    const isWord = (/** @type {string} */ ch) => /[\p{L}\p{N}]/u.test(ch);
    let start = offset;
    let end = offset;
    while (start > 0 && isWord(text[start - 1])) start -= 1;
    while (end < text.length && isWord(text[end])) end += 1;
    return start < end ? { start, end } : null;
  }

  /**
   * The unified arrangement vocabulary for reflowable content.
   * foliate's `flow` attribute stays the implementation detail;
   * the controls speak Pages and Continuous.
   * @param {"pages" | "continuous"} mode
   */
  #setArrangement(mode) {
    const flow = mode === "continuous" ? "scrolled" : "paginated";
    if (this.flow === flow) return;
    this.flow = flow;
    writePrefs({ flow: this.flow });
    this.#applyLayout();
  }

  #cycleColumns() {
    this.columns = this.columns >= 3 ? 1 : this.columns + 1;
    this.#columnsTouched = true;
    this.#applyLayout();
  }

  /**
   * @param {number} delta
   */
  #bumpFont(delta) {
    this.fontSize = Math.min(200, Math.max(70, this.fontSize + delta));
    writePrefs({ fontSize: this.fontSize });
    this.#applyStyles();
  }

  #openSearch() {
    this.searchOpen = true;
    this.tocOpen = false;
    this.#armHide();
    this.updateComplete.then(() => {
      const input = /** @type {HTMLInputElement | null} */ (
        this.renderRoot.querySelector(".search-panel input")
      );
      input?.focus();
      input?.select();
    });
  }

  #closeSearch() {
    this.searchOpen = false;
    this.searchResults = [];
    this.searchProgress = 0;
    this.searchQuery = "";
    this.#searchToken++;
    this.#view?.clearSearch();
    const input = /** @type {HTMLInputElement | null} */ (
      this.renderRoot.querySelector(".search-panel input")
    );
    if (input) input.value = "";
  }

  #onSearchInput = (/** @type {Event} */ event) => {
    const value = /** @type {HTMLInputElement} */ (event.target).value;
    this.searchQuery = value;
    clearTimeout(this.#searchTimer);
    this.#searchTimer = setTimeout(() => this.#runSearch(), 250);
  };

  async #runSearch() {
    const query = this.searchQuery.trim();
    if (!query) return;
    const token = ++this.#searchToken;
    this.searchResults = [];
    this.searching = true;
    this.searchProgress = 0;
    try {
      const generator = this.fallback
        ? this.#fallbackEl()?.search(query)
        : this.#view?.search({ query });
      for await (const result of generator ?? []) {
        if (token !== this.#searchToken) return;
        if (result === "done") break;
        if ("progress" in result) {
          this.searchProgress = result.progress ?? 0;
          continue;
        }
        if ("subitems" in result) {
          this.searchResults = [
            ...this.searchResults,
            { label: result.label, subitems: result.subitems },
          ];
        }
      }
    } catch (error) {
      console.error("ebooks-web: search failed", error);
    }
    if (token === this.#searchToken) this.searching = false;
  }

  /**
   * A TOC entry lands on its target: the foliate view navigates by
   * href; continuous mode resolves the href through the kept-alive
   * book and jumps the column to the page.
   * @param {string} target
   */
  async #goTo(target) {
    if (this.fallback) {
      this.#fallbackEl()?.goToHref(target);
    } else if (this.#view) {
      this.#nav(this.#view.goTo(target));
    }
    this.tocOpen = false;
    this.#armHide();
  }

  /**
   * A search hit lands on its target: the foliate view navigates by
   * CFI; continuous mode jumps the column to the hit's page.
   * @param {{cfi?: string, page?: number, excerpt: string}} hit
   */
  #goToResult(hit) {
    if (this.fallback) {
      if (hit.page) this.#fallbackEl()?.showPage(hit.page);
    } else if (this.#view && hit.cfi) {
      this.#nav(this.#view.goTo(hit.cfi));
    }
    this.#armHide();
  }

  /**
   * A scrub lands on a position: the foliate view navigates by
   * fraction; the continuous fallback scrolls to the page the
   * fraction names.
   * @param {number} value
   */
  #scrubTo(value) {
    if (!Number.isFinite(value)) return;
    if (this.fallback) {
      const pager = this.#fallbackEl();
      if (pager?.pageCount)
        pager.showPage(
          Math.min(
            pager.pageCount,
            Math.max(1, Math.ceil(value * pager.pageCount)),
          ),
        );
      return;
    }
    if (this.#view) this.#nav(this.#view.goToFraction(value));
  }

  #onScrub = (/** @type {Event} */ event) => {
    const value = parseFloat(
      /** @type {HTMLInputElement} */ (event.target).value,
    );
    this.#scrubTo(value);
  };

  /** Throttled drag scrubbing: navigate after the drag settles. */
  #onScrubInput = (/** @type {Event} */ event) => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    const value = parseFloat(input.value);
    if (!Number.isFinite(value)) return;
    input.style.setProperty("--progress", String(value));
    clearTimeout(this.#scrubTimer);
    this.#scrubTimer = setTimeout(() => this.#scrubTo(value), 200);
  };

  /** The release: commit the drag position immediately. */
  #onScrubChange = (/** @type {Event} */ event) => {
    clearTimeout(this.#scrubTimer);
    this.#onScrub(event);
  };

  #toggleSheet() {
    this.sheetOpen = !this.sheetOpen;
    if (this.sheetOpen) this.#showChrome();
  }

  /**
   * Toggle-type sheet actions close the menu; the steppers (font
   * size, zoom) stay open for repeated taps.
   * @param {() => void} action
   */
  #sheetAction(action) {
    action();
    this.sheetOpen = false;
    this.#armHide();
  }

  /**
   * @param {unknown} error
   * @returns {boolean}
   */
  #isAbort(error) {
    // Classify by the signal this open actually used — a superseded
    // open's AbortError is filtered by the generation token in
    // open(), so this only catches a real signal abort (browser
    // cancel) while the dialog still owns the open.
    const signal = this.#controller?.signal;
    return (
      (signal?.aborted ?? false) &&
      error instanceof DOMException &&
      error.name === "AbortError"
    );
  }

  /**
   * foliate's default external-link handling calls globalThis.open
   * with whatever scheme the book wrote (its isExternal matches
   * javascript:, data:, file:); the page owns the scheme policy.
   * @param {CustomEvent<{a: HTMLAnchorElement, href_: string}>} event
   */
  #onExternalLink = (event) => {
    event.preventDefault();
    const href = event.detail.href_;
    let url;
    try {
      url = new URL(href, location.href);
    } catch {
      return;
    }
    if (
      url.protocol !== "http:" &&
      url.protocol !== "https:" &&
      url.protocol !== "mailto:"
    )
      return;
    globalThis.open(url.href, "_blank", "noopener");
  };

  /**
   * @param {FoliateTocItem[]} items
   * @returns {import("lit").TemplateResult}
   */
  #tocList(items) {
    return html`
      <ol>
        ${items.map(
          (item) => html`
            <li>
              <a
                href="#"
                @click=${(/** @type {Event} */ event) => {
                  event.preventDefault();
                  this.#goTo(item.href);
                }}
                >${item.label}</a
              >
              ${item.subitems?.length ? this.#tocList(item.subitems) : nothing}
            </li>
          `,
        )}
      </ol>
    `;
  }

  render() {
    if (this.state === "closed") return nothing;
    const record = this.#target?.record ?? null;
    return html`
      <div
        class="backdrop"
        @mousemove=${this.#wakeChrome}
        @wheel=${this.#onWheel}
      >
        ${
          this.fallback && this.#file
            ? html`<pdf-fallback
                .file=${this.#file}
                .mode=${this.layoutMode}
                ?dark=${this.dark}
                @fallback-error=${this.#onFallbackError}
                @page=${this.#onFallbackPage}
                @outline=${this.#onPagerOutline}
                @reader-tap=${() => this.#toggleChrome()}
              ></pdf-fallback>`
            : html`<div class="stage"></div>`
        }
        ${this.state === "loading" ? this.#loadingTpl(record) : nothing}
        ${this.state === "error" ? this.#errorTpl(record) : nothing}
        ${this.state === "open" && record ? this.#openTpl(record) : nothing}
      </div>
    `;
  }

  /**
   * @param {BookRecord | null} record
   */
  #loadingTpl(record) {
    const { received, total } = this.download ?? { received: 0, total: 0 };
    const pct = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
    return html`
      <div class="overlay">
        <h2>${record?.title ?? ""}</h2>
        ${
          this.phase === "download"
            ? html`<div class="bar">
                  ${total ? html`<div style="width: ${pct}%"></div>` : nothing}
                </div>
                <p class="loading-detail">
                  ${humanSize(received)}${total ? ` of ${humanSize(total)}` : ""}
                </p>`
            : html`<div class="spinner"></div>
                <p class="loading-detail">Opening book…</p>`
        }
        <button class="secondary" @click=${() => this.close()}>Cancel</button>
      </div>
    `;
  }

  /**
   * @param {BookRecord | null} record
   */
  #errorTpl(record) {
    const entry = this.#target?.entry;
    return html`
      <div class="overlay" role="alert">
        <h2>Could not open this book</h2>
        <p class="loading-detail">${this.error}</p>
        ${
          record && entry
            ? html`<a class="primary" href=${bookUrl(record, entry)} download>
                Download ${entry.format}
              </a>`
            : nothing
        }
        <button class="secondary" @click=${() => this.close()}>Close</button>
      </div>
    `;
  }

  /**
   * @param {BookRecord} record
   */
  #openTpl(record) {
    const fraction = this.location?.fraction ?? 0;
    const pct = Math.round(fraction * 100);
    const section = this.location?.section;
    const loc = this.location?.location;
    const chapter = this.location?.tocItem?.label;
    const position = this.fixed
      ? `Page ${section?.label ?? (section?.current ?? 0) + 1} of ${section?.total ?? "?"}`
      : `${loc ? `Loc ${loc.current} / ${loc.total} · ` : ""}${pct}%`;
    return html`
      ${
        // Continuous mode scrolls natively: the zones would block the
        // scroll surface, so a tap on the content itself toggles the
        // chrome (the fallback's reader-tap event).
        this.coarse && this.layoutMode !== "continuous"
          ? html`<div
                class="tapzone left"
                data-tapzone="left"
                data-active
                @click=${() => {
                  this.#pageBack();
                  this.#armHide();
                }}
              ></div>
              <div
                class="tapzone right"
                data-tapzone="right"
                data-active
                @click=${() => {
                  this.#pageForward();
                  this.#armHide();
                }}
              ></div>
              <div
                class="tapzone center"
                data-tapzone="center"
                data-active
                @click=${() => this.#toggleChrome()}
              ></div>`
          : nothing
      }
      <header
        class="toolbar top ${this.chromeVisible ? "" : "hide"}"
        @mousemove=${this.#wakeChrome}
      >
        <button
          class="icon"
          aria-label="Close reader"
          title="Close (Escape)"
          @click=${() => this.close()}
        >
          ✕
        </button>
        ${html`<button
            class="icon toc-btn"
            aria-label="Table of contents"
            title="Contents"
            @click=${() => {
              this.tocOpen = !this.tocOpen;
              if (this.tocOpen) this.searchOpen = false;
              this.#armHide();
            }}
          >
            ☰
          </button>
          <button
            class="icon search-btn"
            aria-label="Search in book"
            title="Search (/)"
            @click=${() =>
              this.searchOpen ? this.#closeSearch() : this.#openSearch()}
          >
            ⌕
          </button>`}
        <span class="grow title" title=${record.title}>${record.title}</span>
        <button
          class="icon info-btn"
          aria-label="Book details"
          title="Details"
          @click=${() => {
            this.detailOpen = !this.detailOpen;
            this.#armHide();
          }}
        >
          ℹ
        </button>
        <span class="mobile-controls">
          ${
            this.fixed
              ? html`<button
                    class="control"
                    aria-label="Zoom out"
                    @click=${() => this.#bumpZoom(-1)}
                  >
                    −
                  </button>
                  <button
                    class="control"
                    aria-label="Zoom in"
                    @click=${() => this.#bumpZoom(1)}
                  >
                    +
                  </button>`
              : html`<button
                    class="control"
                    aria-label="Decrease text size"
                    @click=${() => this.#bumpFont(-10)}
                  >
                    A−
                  </button>
                  <button
                    class="control"
                    aria-label="Increase text size"
                    @click=${() => this.#bumpFont(10)}
                  >
                    A+
                  </button>`
          }
          ${
            this.#fullscreenSupported
              ? html`<button
                  class="control"
                  aria-label="Toggle fullscreen"
                  title="Fullscreen (f)"
                  @click=${() => this.#toggleFullscreen()}
                >
                  ⛶
                </button>`
              : nothing
          }
        </span>
        <span class="desktop-controls">
          ${
            this.fallback
              ? html`${this.#arrangementTpl()}
                  <button
                    class="control"
                    title="Zoom out (ctrl+scroll)"
                    aria-label="Zoom out"
                    @click=${() => this.#bumpZoom(-1)}
                  >
                    −
                  </button>
                  <button
                    class="control"
                    title="Zoom in (ctrl+scroll)"
                    aria-label="Zoom in"
                    @click=${() => this.#bumpZoom(1)}
                  >
                    +
                  </button>`
              : html`${this.#arrangementTpl()}
                  <button
                    class="control"
                    title="Columns"
                    @click=${() => this.#cycleColumns()}
                  >
                    Cols: ${this.columns}
                  </button>
                  <button
                    class="control"
                    title="Decrease text size"
                    @click=${() => this.#bumpFont(-10)}
                  >
                    A−
                  </button>
                  <button
                    class="control"
                    title="Increase text size"
                    @click=${() => this.#bumpFont(10)}
                  >
                    A+
                  </button>`
          }
          ${
            this.#fullscreenSupported
              ? html`<button
                  class="control"
                  title="Fullscreen (f)"
                  aria-label="Toggle fullscreen"
                  @click=${() => this.#toggleFullscreen()}
                >
                  ⛶
                </button>`
              : nothing
          }
        </span>
        <button
          class="icon more-toggle"
          aria-label="More controls"
          @click=${() => this.#toggleSheet()}
        >
          ⋮
        </button>
      </header>
      ${
        this.sheetOpen
          ? html`<div
              class="panel-scrim"
              @click=${() => (this.sheetOpen = false)}
              @mousemove=${this.#wakeChrome}
            ></div>`
          : nothing
      }
      <div class="sheet ${this.sheetOpen ? "open" : ""}">
        ${html`<button
            class="control"
            @click=${() =>
              this.#sheetAction(() => {
                this.tocOpen = true;
                this.searchOpen = false;
              })}
          >
            TOC
          </button>
          <button
            class="control"
            @click=${() => this.#sheetAction(() => this.#openSearch())}
          >
            Search
          </button>`}
        ${
          this.fixed
            ? nothing
            : html`${this.#arrangementTpl(true)}
                <button
                  class="control"
                  @click=${() => this.#sheetAction(() => this.#cycleColumns())}
                >
                  Cols: ${this.columns}
                </button>`
        }
        ${
          // The pager's mobile arrangement control: the same
          // Pages | Continuous pair (Spread stays a desktop
          // toolbar offering).
          this.fallback ? this.#arrangementTpl(true) : nothing
        }
        ${
          // The unified tail: the theme control (the menus are its
          // home — the toolbars carry no visible toggle) and the
          // version stamp.
          html`<button
            class="control theme-row"
            data-state=${this.themeState}
            aria-label=${THEME_META[this.themeState].label}
            @click=${() =>
              this.#sheetAction(() => {
                cycleTheme();
                this.themeState = storedTheme();
              })}
          >
            <span class="theme-icon" aria-hidden="true"
              >${THEME_META[this.themeState].icon}</span
            >
            ${THEME_META[this.themeState].label}
          </button>`
        }
        ${
          VERSION || DEPLOY_DATE
            ? html`<div class="sheet-version">
                <a href=${REPO_URL} target="_blank" rel="noopener noreferrer"
                  >${VERSION ? `v${VERSION}` : ""}${VERSION && DEPLOY_DATE ? " · " : ""}${DEPLOY_DATE ?? ""}</a
                >
              </div>`
            : nothing
        }
      </div>
      ${
        this.tocOpen
          ? html`<div
              class="panel-scrim"
              @click=${() => (this.tocOpen = false)}
              @mousemove=${this.#wakeChrome}
            ></div>`
          : nothing
      }
      <nav
        class="toc ${this.tocOpen ? "open" : ""}"
        aria-label="Table of contents"
        aria-hidden=${!this.tocOpen}
      >
        ${
          this.#toc.length
            ? this.#tocList(this.#toc)
            : html`<p class="loading-detail">No table of contents.</p>`
        }
      </nav>
      ${
        this.searchOpen
          ? html`<div
              class="panel-scrim"
              @click=${() => this.#closeSearch()}
              @mousemove=${this.#wakeChrome}
            ></div>`
          : nothing
      }
      <div
        class="search-panel ${this.searchOpen ? "open" : ""}"
        aria-hidden=${!this.searchOpen}
      >
        <input
          type="search"
          placeholder="Search in book…"
          aria-label="Search in book"
          @input=${this.#onSearchInput}
          @keydown=${(/** @type {KeyboardEvent} */ event) => {
            if (event.key === "Escape") this.#closeSearch();
          }}
        />
        <div class="results">
          ${
            this.searching
              ? html`<p class="loading-detail">
                  Searching… ${Math.round(this.searchProgress * 100)}%
                </p>`
              : nothing
          }
          ${this.searchResults.map(
            (group) => html`
              <div class="group">
                <div class="group-label">${group.label}</div>
                ${group.subitems.map(
                  (hit) =>
                    html`<button
                      class="hit"
                      @click=${() => this.#goToResult(hit)}
                    >
                      ${hit.excerpt}
                    </button>`,
                )}
              </div>
            `,
          )}
        </div>
      </div>
      ${
        // The scrub bar scrubs every mode — EPUB fractions, pager
        // page jumps (the arrangement picks the page).
        this.narrow
          ? html`<footer
              class="scrubbar ${this.chromeVisible ? "" : "hide"}"
              @mousemove=${this.#wakeChrome}
            >
              <span class="position compact">
                ${
                  this.fixed
                    ? `${section?.label ?? (section?.current ?? 0) + 1}/${section?.total ?? "?"}`
                    : `${pct}%`
                }
              </span>
              <input
                class="scrubber"
                type="range"
                min="0"
                max="1"
                step="0.001"
                .value=${String(fraction)}
                style="--progress: ${fraction}"
                aria-label="Position in book"
                @input=${this.#onScrubInput}
                @change=${this.#onScrubChange}
              />
            </footer>`
          : html`<footer
              class="toolbar bottom ${this.chromeVisible ? "" : "hide"}"
              @mousemove=${this.#wakeChrome}
            >
              <button
                class="icon"
                aria-label="Previous page"
                @click=${() => {
                  this.#pageBack();
                  this.#armHide();
                }}
              >
                ◀
              </button>
              <input
                class="scrubber"
                type="range"
                min="0"
                max="1"
                step="0.001"
                .value=${String(fraction)}
                aria-label="Position in book"
                @change=${this.#onScrub}
              />
              <span class="position">
                ${chapter ? `${chapter} · ` : ""}${position}
              </span>
              <button
                class="icon"
                aria-label="Next page"
                @click=${() => {
                  this.#pageForward();
                  this.#armHide();
                }}
              >
                ▶
              </button>
            </footer>`
      }
      ${
        this.detailOpen && record
          ? html`<book-drawer
              .record=${record}
              @close=${() => (this.detailOpen = false)}
              @facet-go=${(
                /** @type {CustomEvent<{facet: string, value: string}>} */ event,
              ) => {
                // Re-dispatch on the dialog host: non-composed events
                // stop at the shadow boundary, but the catalog listens
                // on the reader-dialog element itself.
                this.detailOpen = false;
                this.dispatchEvent(
                  new CustomEvent("facet-go", {
                    detail: event.detail,
                    bubbles: true,
                  }),
                );
              }}
              @read=${(
                /** @type {CustomEvent<{record: BookRecord, entry: FormatEntry}>} */ event,
              ) => {
                this.detailOpen = false;
                this.open(event.detail.record, event.detail.entry);
              }}
            ></book-drawer>`
          : nothing
      }
      <div class="zoom-toast" role="status"></div>
    `;
  }

  static styles = css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 100;
      font-family: system-ui, sans-serif;
    }
    .backdrop {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      background: var(--bg);
      color: var(--fg);
    }
    .stage {
      flex: 1;
      position: relative;
      min-height: 0;
    }
    pdf-fallback {
      flex: 1;
      min-height: 0;
    }
    foliate-view {
      display: block;
      inline-size: 100%;
      block-size: 100%;
    }
    :host([data-dark]) foliate-view::part(filter) {
      filter: invert(1) hue-rotate(180deg);
    }
    .tapzone {
      position: absolute;
      top: 0;
      bottom: 0;
      inline-size: 33.33%;
      z-index: 3;
      pointer-events: none;
    }
    .tapzone.left {
      inset-inline-start: 0;
    }
    .tapzone.right {
      inset-inline-end: 0;
    }
    .tapzone.center {
      inset-inline-start: 33.33%;
      inset-inline-end: 33.33%;
    }
    .tapzone[data-active] {
      pointer-events: auto;
      /* Chromium's compositor claims a touch drag for its native pan
      the moment the finger moves — one pointermove, then
      pointercancel, and with nothing scrollable above the zone the
      pan dies (measured). touch-action: none keeps the whole
      pointer stream with the reader's drag-to-pan handlers;
      Firefox delivers the stream either way. Long-press selection
      survives: the release synthesis (plus focus) covers what the
      suppressed native gesture would have selected. */
      touch-action: none;
    }
    .toolbar {
      position: absolute;
      inset-inline: 0;
      z-index: 7;
      display: flex;
      gap: 0.35rem;
      align-items: center;
      box-sizing: border-box;
      padding: 0.4rem max(0.75rem, env(safe-area-inset-right)) 0.4rem
        max(0.75rem, env(safe-area-inset-left));
      background: color-mix(in srgb, var(--surface) 85%, transparent);
      backdrop-filter: blur(10px);
      border-bottom: 1px solid var(--border);
      transition:
        opacity 0.2s ease,
        visibility 0.2s;
    }
    .toolbar.top {
      top: 0;
    }
    .toolbar.bottom {
      bottom: 0;
      border-top: 1px solid var(--border);
      border-bottom: 0;
      padding-block-end: max(0.4rem, env(safe-area-inset-bottom));
    }
    .toolbar.hide {
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
    }
    .toolbar button {
      min-block-size: 44px;
      min-inline-size: 44px;
      box-sizing: border-box;
      padding: 0 0.55rem;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--fg);
      font: inherit;
      cursor: pointer;
      /* Flex-center every glyph; a plain inline button box leaves
      flex-displayed glyphs (⋮) top-aligned in the 44 px box. */
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .toolbar button:hover {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
    }
    .toolbar .grow {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }
    .position {
      color: var(--muted);
      white-space: nowrap;
      font-size: 0.9rem;
    }
    .scrubber {
      flex: 1;
      min-inline-size: 3rem;
      accent-color: var(--accent);
    }
    .overlay {
      position: absolute;
      inset: 0;
      z-index: 8;
      display: flex;
      flex-direction: column;
      gap: 0.9rem;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 1.5rem;
      background: var(--bg);
    }
    .overlay h2 {
      margin: 0;
      font-size: 1.2rem;
      max-inline-size: 34rem;
    }
    .loading-detail {
      color: var(--muted);
      margin: 0;
      overflow-wrap: anywhere;
    }
    .bar {
      inline-size: min(24rem, 80vw);
      block-size: 6px;
      border-radius: 3px;
      background: var(--border);
      overflow: hidden;
    }
    .bar > div {
      block-size: 100%;
      background: var(--accent);
      transition: width 0.15s ease;
    }
    .spinner {
      inline-size: 32px;
      block-size: 32px;
      border-radius: 50%;
      border: 3px solid var(--border);
      border-top-color: var(--accent);
      animation: spin 0.9s linear infinite;
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    .primary,
    .secondary {
      min-block-size: 48px;
      padding: 0 1.4rem;
      border-radius: 10px;
      font: inherit;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--accent);
    }
    .primary {
      background: var(--accent);
      color: var(--accent-fg);
    }
    .secondary {
      background: transparent;
      color: var(--accent);
      border: 1px solid var(--border);
      cursor: pointer;
    }
    .panel-scrim {
      position: absolute;
      inset: 0;
      z-index: 5;
      background: transparent;
    }
    .sheet {
      position: absolute;
      inset-inline-end: 0.5rem;
      top: calc(var(--reader-top-bar, 57px) + 0.5rem);
      z-index: 6;
      display: none;
      flex-direction: column;
      gap: 0.3rem;
      padding: 0.5rem;
      border-radius: 12px;
      background: var(--surface);
      border: 1px solid var(--border);
      box-shadow: 0 8px 32px rgb(0 0 0 / 0.25);
    }
    .sheet.open {
      display: flex;
    }
    .sheet-version {
      padding: 0.4rem 0.6rem 0.2rem;
      color: var(--muted);
      font-size: 0.78rem;
      text-align: end;
      border-top: 1px solid var(--border);
    }
    /* The stamp reads as metadata first; the link affordance is a
    quiet underline in its own muted color, the accent on hover. */
    .sheet-version a {
      color: inherit;
      text-decoration: underline;
      text-decoration-color: color-mix(in srgb, currentColor 45%, transparent);
    }
    .sheet-version a:hover,
    .sheet-version a:focus-visible {
      color: var(--accent);
      text-decoration-color: currentColor;
    }
    .sheet button,
    .desktop-controls {
      display: contents;
    }
    .mobile-controls {
      display: none;
    }
    .desktop-controls .control,
    .mobile-controls .control,
    .sheet .control {
      display: inline-flex;
      align-items: center;
      min-block-size: 44px;
      padding: 0 0.7rem;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--fg);
      font: inherit;
      white-space: nowrap;
      cursor: pointer;
    }
    /* Compact 44 px icon squares keep seven bar targets inside the
    narrowest viewport. */
    .mobile-controls .control {
      min-inline-size: 44px;
      padding: 0;
      justify-content: center;
    }
    /* The arrangement segmented control: Pages | Spread (fixed
    only) | Continuous — one vocabulary in toolbar and sheet. */
    .segmented {
      display: inline-flex;
      align-items: stretch;
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }
    .segmented .control {
      border-radius: 0;
    }
    .segmented .control + .control {
      border-inline-start: 1px solid var(--border);
    }
    .desktop-controls .control:hover,
    .sheet .control:hover {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
    }
    /* The sheet's unified tail: the theme row (icon + label, the
    wave-17 state indicator) above the version stamp. */
    .sheet .theme-row {
      gap: 0.6rem;
    }
    .sheet .theme-row .theme-icon {
      inline-size: 1.2em;
      text-align: center;
    }
    /* The active arrangement reads as a pressed toggle, not a
    text label. */
    .desktop-controls .control[aria-pressed="true"],
    .sheet .segmented .control[aria-pressed="true"] {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      color: var(--accent);
      box-shadow: inset 0 0 0 1px var(--accent);
    }
    /* The zoom rung's fading pill — the only zoom-level display. */
    .zoom-toast {
      position: absolute;
      inset-block-end: max(3.5rem, env(safe-area-inset-bottom));
      inset-inline: 0;
      margin-inline: auto;
      width: max-content;
      max-width: 80%;
      padding: 0.35rem 1.1rem;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.3);
      font-size: 0.95rem;
      text-align: center;
      opacity: 0;
      pointer-events: none;
      z-index: 30;
      transition: opacity 0.35s;
    }
    .zoom-toast.show {
      opacity: 1;
      transition: none;
    }
    .toc {
      position: absolute;
      /* Starts below the top bar so the bar stays visible and
      hittable while the TOC is open. */
      inset-block-start: var(--reader-top-bar, 57px);
      inset-block-end: 0;
      inset-inline-start: 0;
      z-index: 6;
      inline-size: min(20rem, 85vw);
      box-sizing: border-box;
      overflow-y: auto;
      padding: 1rem max(1rem, env(safe-area-inset-right)) 2rem
        max(1rem, env(safe-area-inset-left));
      background: var(--surface);
      border-inline-end: 1px solid var(--border);
      transform: translateX(-105%);
      visibility: hidden;
      transition:
        transform 0.2s ease,
        visibility 0.2s;
    }
    .toc.open {
      transform: translateX(0);
      visibility: visible;
    }
    .toc ol {
      margin: 0;
      padding-inline-start: 1rem;
      list-style: none;
    }
    .toc > ol {
      padding-inline-start: 0;
    }
    .toc li {
      margin-block: 0.1rem;
    }
    .toc a {
      display: block;
      padding: 0.5rem 0.4rem;
      border-radius: 6px;
      color: var(--fg);
      text-decoration: none;
      overflow-wrap: anywhere;
    }
    .toc a:hover {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
    }
    .search-panel {
      position: absolute;
      /* Starts below the top bar, matching the TOC drawer. */
      inset-block-start: var(--reader-top-bar, 57px);
      inset-block-end: 0;
      inset-inline-end: 0;
      z-index: 6;
      inline-size: min(24rem, 100vw);
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      background: var(--surface);
      border-inline-start: 1px solid var(--border);
      transform: translateX(105%);
      visibility: hidden;
      transition:
        transform 0.2s ease,
        visibility 0.2s;
    }
    .search-panel.open {
      transform: translateX(0);
      visibility: visible;
    }
    .search-panel input {
      box-sizing: border-box;
      margin: 0.75rem;
      min-block-size: 44px;
      padding: 0 0.75rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
    }
    .results {
      flex: 1;
      overflow-y: auto;
      padding: 0 0.75rem 1rem;
    }
    .group-label {
      padding: 0.4rem 0;
      color: var(--muted);
      font-size: 0.85rem;
    }
    .hit {
      display: block;
      inline-size: 100%;
      box-sizing: border-box;
      margin-block: 0.2rem;
      min-block-size: 44px;
      padding: 0.5rem 0.6rem;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--fg);
      font: inherit;
      text-align: start;
      cursor: pointer;
      overflow-wrap: anywhere;
    }
    .hit:hover {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
    }
    /* The unified ⋮ menu lives on both breakpoints — the theme
    control's only home since the toolbars dropped their toggles
    (the wave-1 centering applies here too). */
    .toolbar button.more-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    /* Mobile scrub bar: full-width drag-to-scrub progress. */
    .scrubbar {
      position: absolute;
      inset-inline: 0;
      bottom: 0;
      z-index: 5;
      display: flex;
      align-items: center;
      gap: 0.75rem;
      box-sizing: border-box;
      min-block-size: 44px;
      padding: 0 max(0.75rem, env(safe-area-inset-right))
        max(0.4rem, env(safe-area-inset-bottom))
        max(0.75rem, env(safe-area-inset-left));
      background: color-mix(in srgb, var(--surface) 85%, transparent);
      backdrop-filter: blur(10px);
      border-top: 1px solid var(--border);
      transition:
        opacity 0.2s ease,
        visibility 0.2s;
    }
    .scrubbar.hide {
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
    }
    .position.compact {
      min-inline-size: 3.25rem;
      text-align: end;
      color: var(--muted);
      font-size: 0.9rem;
      white-space: nowrap;
    }
    .scrubbar .scrubber {
      flex: 1;
      min-inline-size: 6rem;
      block-size: 44px;
      appearance: none;
      -webkit-appearance: none;
      background: transparent;
      cursor: pointer;
    }
    .scrubbar .scrubber::-webkit-slider-runnable-track {
      block-size: 10px;
      border-radius: 5px;
      background: linear-gradient(
        to right,
        var(--accent) calc(var(--progress, 0) * 100%),
        var(--border) calc(var(--progress, 0) * 100%)
      );
    }
    .scrubbar .scrubber::-webkit-slider-thumb {
      -webkit-appearance: none;
      inline-size: 28px;
      block-size: 28px;
      margin-block-start: -9px;
      border-radius: 50%;
      background: var(--accent);
      border: 2px solid var(--surface);
    }
    .scrubbar .scrubber::-moz-range-track {
      block-size: 10px;
      border-radius: 5px;
      background: var(--border);
    }
    .scrubbar .scrubber::-moz-range-progress {
      block-size: 10px;
      border-radius: 5px;
      background: var(--accent);
    }
    .scrubbar .scrubber::-moz-range-thumb {
      inline-size: 26px;
      block-size: 26px;
      border-radius: 50%;
      background: var(--accent);
      border: 2px solid var(--surface);
    }
    @media (max-width: 699px) {
      .desktop-controls {
        display: none;
      }
      .mobile-controls {
        display: contents;
      }
      .toolbar button.toc-btn,
      .toolbar button.search-btn {
        display: none;
      }
      /* The title keeps the flex spacing so the promoted controls
      sit at the right edge, but paints nothing. */
      .toolbar .title {
        visibility: hidden;
      }
      .search-panel {
        inset-inline: 0;
        inset-block-start: auto;
        inline-size: auto;
        max-block-size: 70dvh;
        border-inline-start: 0;
        border-top: 1px solid var(--border);
        transform: translateY(105%);
        padding-block-end: max(0.5rem, env(safe-area-inset-bottom));
      }
      .search-panel.open {
        transform: translateY(0);
      }
      .toc {
        inline-size: min(20rem, 88vw);
      }
    }
  `;
}

/**
 * The facet dropdowns: rest order, their select labels, and
 * (languages only) the display-name mapper. `keyof` the filters
 * record, so the bar template stays type-checked against it.
 * @type {ReadonlyArray<{
 *   key: "author" | "series" | "tag" | "format" | "lang",
 *   label: string,
 *   labelFn?: (value: string) => string,
 * }>}
 */
const FACETS = [
  { key: "author", label: "Author" },
  { key: "series", label: "Series" },
  { key: "tag", label: "Tag" },
  { key: "format", label: "Format" },
  { key: "lang", label: "Language", labelFn: langDisplayName },
];

/**
 * Tag pills shown on a tile before the +N indicator: enough to
 * read the book's flavor at the card's smallest width without
 * breaking its line rhythm — wider cards fit the budget on one
 * line, narrow ones wrap to two. The drawer lists every tag.
 */
const TAG_TILE_BUDGET = 3;

/**
 * The application shell: db load with error banner and retry, search,
 * facets, sort, cover grid, drawer, and the reader dialog.
 */
class CatalogApp extends LitElement {
  static properties = {
    dbState: { state: true },
    dbError: { state: true },
    records: { state: true },
    search: { state: true },
    sort: { state: true },
    filters: { state: true },
    selected: { state: true },
    progressMap: { state: true },
    theme: { state: true },
    readerOpen: { state: true },
    menuOpen: { state: true },
    toastVisible: { state: true },
    narrow: { state: true },
  };

  // Reactive defaults live in the constructor (see BookDrawer).
  constructor() {
    super();
    this.dbState = /** @type {"loading" | "ready" | "error"} */ ("loading");
    this.dbError = /** @type {string | null} */ (null);
    this.records = /** @type {BookRecord[]} */ ([]);
    this.search = "";
    this.sort = "date";
    this.filters =
      /** @type {{author: string, series: string, tag: string, format: string, lang: string}} */ ({
        author: "",
        series: "",
        tag: "",
        format: "",
        lang: "",
      });
    this.sortExplicit = false;
    this.selected = /** @type {BookRecord | null} */ (null);
    this.progressMap = /** @type {Map<string, ProgressEntry>} */ (new Map());
    this.theme = storedTheme();
    this.readerOpen = false;
    this.menuOpen = false;
    this.toastVisible = false;
    this.narrow = this.#narrowQuery.matches;
    this.#applyingUrl = false;
  }

  #applyingUrl;

  #searchTimer = 0;

  /** Narrow (single-column phone) state: the sort lives in the menu there. */
  #narrowQuery = matchMedia("(max-width: 699px)");

  #onBreakpoint = () => {
    this.narrow = this.#narrowQuery.matches;
  };

  sortExplicit = false;

  /**
   * Firefox does not reflect a later-toggled option `selected`
   * attribute into the live select value (the app state and the
   * DOM control can diverge after a programmatic sort change);
   * sync the control explicitly. The facet bar needs the same
   * sync: active-first reordering rewrites each select node's
   * options positionally, so no user interaction ever set the
   * live value the state now asks for.
   * @param {import("lit").PropertyValues} changed
   */
  updated(changed) {
    super.updated(changed);
    if (changed.has("sort")) {
      const select = /** @type {HTMLSelectElement | null} */ (
        this.renderRoot.querySelector("select.sort")
      );
      if (select && select.value !== this.sort) select.value = this.sort;
    }
    if (changed.has("filters")) {
      for (const select of this.renderRoot.querySelectorAll("select.facet")) {
        const control = /** @type {HTMLSelectElement} */ (select);
        const facet = /** @type {keyof CatalogApp["filters"]} */ (
          control.dataset.facet
        );
        if (control.value !== this.filters[facet])
          control.value = this.filters[facet];
      }
    }
  }

  async connectedCallback() {
    super.connectedCallback();
    pruneProgress();
    this.#refreshProgress();
    document.addEventListener("keydown", this.#onKeydown);
    window.addEventListener("popstate", this.#onPopState);
    document.addEventListener("ebooks-theme", this.#onThemeChange);
    this.#narrowQuery.addEventListener("change", this.#onBreakpoint);
    await this.#load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.#onKeydown);
    window.removeEventListener("popstate", this.#onPopState);
    document.removeEventListener("ebooks-theme", this.#onThemeChange);
    this.#narrowQuery.removeEventListener("change", this.#onBreakpoint);
  }

  /**
   * The theme lives in the ⋮ menu now — with no always-visible
   * toggle, the toast (role=status) announces every change, from
   * the menu row, the reader's t keybind, or the reader sheet.
   * This also syncs this.theme with reader-initiated changes (the
   * button era left it stale until the next catalog-side cycle).
   */
  #onThemeChange = () => {
    this.theme = storedTheme();
    this.toastVisible = true;
    clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      this.toastVisible = false;
    }, 1500);
  };

  #toastTimer = 0;

  /**
   * The ⋮ menu: opens over everything (a drawer closes first —
   * the header's stacking context cannot outpaint the drawer
   * panel) and closes on its scrim, Escape, or any toggle.
   */
  #toggleMenu = () => {
    this.menuOpen = !this.menuOpen;
    if (this.menuOpen && this.selected) this.#closeDrawer();
  };

  async #load() {
    this.dbState = "loading";
    this.dbError = null;
    // A retry must not keep serving the previous catalog behind the
    // loading/error state.
    this.records = [];
    this.progressMap = new Map();
    try {
      const initSqlJs = /** @type {typeof import("sql.js")} */ (
        (await import(SQL_JS_URL)).default
      );
      const db = await loadDb(initSqlJs);
      this.records = buildRecords(db);
      db.close();
      this.dbState = "ready";
      this.#refreshProgress();
      // A deep link (query state and/or a #book/#read hash) restores
      // the view once the records it addresses exist.
      this.#applyUrl();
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

  /**
   * Conjunctive facet counts: each dropdown lists the distinct
   * values over the books matching all OTHER active facets — never
   * its own — so an empty combination is unreachable through the
   * dropdowns. The search box is not part of this (a conflicting
   * search reaches the empty state instead).
   * @param {"author" | "series" | "tag" | "format"} facet
   * @returns {Record<string, number>}
   */
  /**
   * @param {"author" | "series" | "tag" | "format" | "lang"} facet
   */
  #facetCounts(facet) {
    const { author, series, tag, format, lang } = this.filters;
    let list = this.records;
    if (author && facet !== "author")
      list = list.filter((r) => r.authors.includes(author));
    if (series && facet !== "series")
      list = list.filter((r) => r.series === series);
    if (tag && facet !== "tag") list = list.filter((r) => r.tags.includes(tag));
    if (format && facet !== "format")
      list = list.filter((r) => r.formats.some((e) => e.format === format));
    if (lang && facet !== "lang")
      list = list.filter((r) => r.languages.includes(lang));
    const counts =
      /** @type {Record<"author" | "series" | "tag" | "format" | "lang", Record<string, number>>} */ ({
        author: {},
        series: {},
        tag: {},
        format: {},
        lang: {},
      });
    for (const record of list) {
      for (const name of record.authors)
        counts.author[name] = (counts.author[name] ?? 0) + 1;
      if (record.series != null)
        counts.series[record.series] = (counts.series[record.series] ?? 0) + 1;
      for (const name of record.tags)
        counts.tag[name] = (counts.tag[name] ?? 0) + 1;
      for (const { format: name } of record.formats)
        counts.format[name] = (counts.format[name] ?? 0) + 1;
      for (const name of record.languages)
        counts.lang[name] = (counts.lang[name] ?? 0) + 1;
    }
    return counts[facet];
  }

  /**
   * Serialize the catalog state (search, facets, sort; defaults
   * omitted) plus a panel hash into the current URL.
   * @param {"replace" | "push"} mode replaceState while typing and
   * filtering (no history spam); pushState when a panel opens so
   * the back button closes it.
   * @param {string} [hash] The #book/#read hash to carry; omit to
   * keep the current one.
   * @returns {void}
   */
  #writeUrl(mode, hash) {
    const params = new URLSearchParams();
    if (this.search) params.set("q", this.search);
    for (const [key, value] of Object.entries(this.filters))
      if (value) params.set(key, value);
    if (this.sort !== "date") params.set("sort", this.sort);
    // The derived sort serializes too, so arrival states share and
    // back-restore; the URL sort is contextual unless it disagrees
    // with the facet set (see #applyUrl).
    const query = params.toString();
    const target = `${location.pathname}${query ? `?${query}` : ""}${hash === undefined ? location.hash : hash}`;
    if (mode === "push") history.pushState(null, "", target);
    else history.replaceState(null, "", target);
  }

  #onPopState = () => {
    this.#applyUrl();
  };

  /**
   * Parse the current URL into the view: query state first, then
   * the panel hash. Never writes the URL back — the action sites
   * own that, so popstate cannot loop.
   * @returns {void}
   */
  #applyUrl() {
    this.#applyingUrl = true;
    try {
      const params = new URLSearchParams(location.search);
      this.search = params.get("q") ?? "";
      const input = /** @type {HTMLInputElement | null} */ (
        this.renderRoot.querySelector("input.search")
      );
      if (input) input.value = this.search;
      this.filters = {
        author: params.get("author") ?? "",
        series: params.get("series") ?? "",
        tag: params.get("tag") ?? "",
        format: params.get("format") ?? "",
        lang: params.get("lang") ?? "",
      };
      // A URL sort that differs from what the facet set would derive
      // is user-explicit; an absent or matching one re-derives. A
      // retired key (the removed "recent") falls back to the default
      // view — old links land on date-added, never a broken state.
      this.sortExplicit = false;
      this.sort = this.#contextualSort();
      const SORTS = new Set(["title", "author", "series", "date", "rating"]);
      const urlSort = params.get("sort");
      if (urlSort && SORTS.has(urlSort) && urlSort !== this.sort) {
        this.sort = urlSort;
        this.sortExplicit = true;
      }

      const dialog =
        this.renderRoot.querySelector("reader-dialog") instanceof ReaderDialog
          ? /** @type {ReaderDialog} */ (
              this.renderRoot.querySelector("reader-dialog")
            )
          : null;
      const match = /^#(book|read)\/([\w-]+)/.exec(location.hash);
      const record = match
        ? (this.records.find((r) => r.uuid === match[2]) ?? null)
        : null;
      if (!match || (!record && match[1] === "book")) {
        this.selected = null;
        if (this.readerOpen) dialog?.close();
        return;
      }
      if (!record) {
        // A #read hash for a record with no renderable format (or an
        // unknown uuid): fall back to the drawer.
        this.selected = this.records.find((r) => r.uuid === match?.[2]) ?? null;
        if (this.readerOpen) dialog?.close();
        return;
      }
      if (match[1] === "read") {
        this.selected = null;
        const entry = preferredFormat(record);
        if (entry) {
          dialog?.open(record, entry);
        } else {
          if (this.readerOpen) dialog?.close();
          this.selected = record;
        }
      } else {
        if (this.readerOpen) dialog?.close();
        this.selected = record;
      }
    } finally {
      this.#applyingUrl = false;
    }
  }

  /**
   * @param {BookRecord} record
   */
  #openDrawer(record) {
    this.selected = record;
    this.#writeUrl("push", `#book/${record.uuid}`);
  }

  #closeDrawer() {
    this.selected = null;
    this.#writeUrl("replace", "");
  }

  /** @returns {BookRecord[]} */
  #visible() {
    const query = normalizeSearch(this.search.trim());
    const { author, series, tag, format, lang } = this.filters;
    let list = this.records;
    if (author) list = list.filter((r) => r.authors.includes(author));
    if (series) list = list.filter((r) => r.series === series);
    if (tag) list = list.filter((r) => r.tags.includes(tag));
    if (format)
      list = list.filter((r) => r.formats.some((e) => e.format === format));
    if (lang) list = list.filter((r) => r.languages.includes(lang));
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
    /**
     * Series-grouped ordering, nested under any outer key: series
     * books first (name, index), standalones after by title. A
     * constant series name makes index the effective key, so a
     * single-series view is pure index-ascending (the wave-21
     * reading-order contract).
     * @param {BookRecord} a
     * @param {BookRecord} b
     */
    const bySeriesGrouped = (a, b) => {
      if (a.series != null && b.series != null) {
        return (
          collator.compare(a.series, b.series) ||
          a.series_index - b.series_index ||
          byTitle(a, b)
        );
      }
      return (
        Number(b.series != null) - Number(a.series != null) || byTitle(a, b)
      );
    };
    /** @type {Record<string, (a: BookRecord, b: BookRecord) => number>} */
    const comparators = {
      title: byTitle,
      // Author blocks, each internally series-grouped: author →
      // (series name, index) → title, standalones by title after.
      author: (a, b) =>
        collator.compare(a.author_sort, b.author_sort) || bySeriesGrouped(a, b),
      // Global series grouping: series by name then index,
      // standalones after by title.
      series: bySeriesGrouped,
      // The default sort: date added, newest first, with a
      // deterministic tiebreak chain.
      date: (a, b) =>
        (b.timestamp ? Date.parse(b.timestamp) : 0) -
          (a.timestamp ? Date.parse(a.timestamp) : 0) ||
        collator.compare(a.author_sort, b.author_sort) ||
        byTitle(a, b),
      rating: (a, b) => b.rating - a.rating || byTitle(a, b),
    };
    return [...list].sort(comparators[this.sort] ?? byTitle);
  }

  /**
   * The contextual sort: a precedence function over the active
   * facet set, re-derived on every facet change while the sort is
   * not user-explicit. An author facet anywhere in the set (alone
   * or combined) arrives at the series-grouped order — the author's
   * series read in index order, their standalones by title after;
   * any other facet → title; unfiltered → date added.
   * @returns {"series" | "title" | "date"}
   */
  #contextualSort() {
    if (this.filters.series || this.filters.author) return "series";
    if (Object.values(this.filters).some(Boolean)) return "title";
    return "date";
  }

  /**
   * In-progress books for the continue-reading shelf: stored
   * positions with 0 < fraction < 1, newest updatedAt first,
   * capped. Derived from localStorage (via progressMap), never
   * from URL state, and shown only on the unfiltered view.
   * @returns {{record: BookRecord, progress: ProgressEntry}[]}
   */
  #continueList() {
    if (this.search || Object.values(this.filters).some(Boolean)) return [];
    /** @type {{record: BookRecord, progress: ProgressEntry}[]} */
    const entries = [];
    for (const record of this.records) {
      const progress = this.progressMap.get(record.uuid);
      if (progress && progress.fraction > 0 && progress.fraction < 1)
        entries.push({ record, progress });
    }
    entries.sort((a, b) => b.progress.updatedAt - a.progress.updatedAt);
    return entries.slice(0, 12);
  }

  /**
   * Open a book for reading from wherever it is addressed (shelf,
   * deep link): the reader resumes from the stored position, and
   * the panel hash is pushed so back closes the reader.
   * @param {BookRecord} record
   */
  #openRecord(record) {
    const entry = preferredFormat(record);
    if (!entry) {
      this.#openDrawer(record);
      return;
    }
    this.#openReader(record, entry);
    this.#writeUrl("push", `#read/${record.uuid}`);
  }

  #shelfKeydown = (/** @type {KeyboardEvent} */ event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const item = event.currentTarget;
    if (!(item instanceof Element)) return;
    event.preventDefault();
    const uuid = item.getAttribute("data-uuid");
    const record = this.records.find((r) => r.uuid === uuid);
    if (record) this.#openRecord(record);
  };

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
        @click=${() => this.#openDrawer(record)}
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
              ? html`<div class="authors">
                  ${record.authors.map(
                    (author, index) =>
                      html`${index ? ", " : ""}<a
                          class="facet-link"
                          href=${`?author=${encodeURIComponent(author)}`}
                          @click=${(/** @type {Event} */ event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            this.#applyFacet("author", author);
                          }}
                          >${author}</a
                        >`,
                  )}
                </div>`
              : nothing
          }
          ${
            record.series
              ? html`<div class="series">
                  <a
                    class="facet-link"
                    href=${`?series=${encodeURIComponent(record.series)}`}
                    @click=${(/** @type {Event} */ event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      this.#applyFacet("series", record.series ?? "");
                    }}
                    >${record.series}</a
                  ><span class="series-index">
                    #${fmtSeriesIndex(record.series_index)}
                  </span>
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
          ${
            record.tags.length
              ? html`<div class="tags">
                  ${record.tags.slice(0, TAG_TILE_BUDGET).map(
                    (tag) =>
                      html`<a
                        class="tag"
                        href=${`?tag=${encodeURIComponent(tag)}`}
                        @click=${(/** @type {Event} */ event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          this.#applyFacet("tag", tag);
                        }}
                        >${tag}</a
                      >`,
                  )}
                  ${
                    record.tags.length > TAG_TILE_BUDGET
                      ? html`<span class="tag more"
                          >+${record.tags.length - TAG_TILE_BUDGET}</span
                        >`
                      : nothing
                  }
                </div>`
              : nothing
          }
        </div>
      </div>
    `;
  }

  #cardKeydown = (/** @type {KeyboardEvent} */ event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.target instanceof Element && event.target.closest("a")) return;
    const card = event.currentTarget;
    if (!(card instanceof Element)) return;
    event.preventDefault();
    const index = [
      ...(this.renderRoot.querySelectorAll(".card") ?? []),
    ].indexOf(card);
    if (index >= 0) this.#openDrawer(this.#visible()[index]);
  };

  #onKeydown = (/** @type {KeyboardEvent} */ event) => {
    if (event.defaultPrevented || this.readerOpen) return;
    if (
      event.target instanceof Element &&
      event.target.closest("input, select, textarea, [contenteditable]")
    )
      return;
    if (event.key === "Escape") {
      if (this.menuOpen) this.menuOpen = false;
      else if (this.selected) this.#closeDrawer();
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
      this.#writeUrl("replace");
    }, 120);
  };

  /**
   * The search's inline ✕: clears the query AND the pending
   * debounce (a timer left running resurrects the cleared query
   * past the click — the stale-timer lesson), applies the empty
   * filter, and updates the URL per the replaceState convention.
   */
  #clearSearch = () => {
    clearTimeout(this.#searchTimer);
    this.search = "";
    const input = /** @type {HTMLInputElement | null} */ (
      this.renderRoot.querySelector("input.search")
    );
    if (input) input.value = "";
    this.#writeUrl("replace");
  };

  /**
   * @param {keyof CatalogApp["filters"]} facet
   * @param {Event} event
   */
  #setFilter(facet, event) {
    const value = /** @type {HTMLSelectElement} */ (event.target).value;
    this.filters = { ...this.filters, [facet]: value };
    if (!this.sortExplicit) this.sort = this.#contextualSort();
    this.#writeUrl("replace");
  }

  /**
   * A facet link (tile, drawer, reader ℹ sheet): apply the facet,
   * re-derive the contextual sort, close whatever panel is open,
   * and push so back returns to the view left behind.
   * @param {string} facet
   * @param {string} value
   */
  /**
   * A metadata link (tile, drawer, reader ℹ sheet) is a "go to"
   * navigation, not a conjunctive narrowing: it lands on the
   * clicked facet's own shelf — the clicked facet set, every other
   * facet and the search cleared, the contextual sort re-derived —
   * and pushes so back returns to the context left behind.
   * Dropdown selections keep the conjunctive narrowing.
   * @param {string} facet
   * @param {string} value
   */
  #applyFacet(facet, value) {
    this.#applyingUrl = true;
    try {
      if (this.readerOpen) {
        const dialog = this.renderRoot.querySelector("reader-dialog");
        if (dialog instanceof ReaderDialog) dialog.close();
      }
      this.selected = null;
      this.search = "";
      const input = /** @type {HTMLInputElement | null} */ (
        this.renderRoot.querySelector("input.search")
      );
      if (input) input.value = "";
      this.filters = {
        author: "",
        series: "",
        tag: "",
        format: "",
        lang: "",
        [facet]: value,
      };
      if (!this.sortExplicit) this.sort = this.#contextualSort();
    } finally {
      this.#applyingUrl = false;
    }
    this.#writeUrl("push", "");
  }

  #onFacetGo = (
    /** @type {CustomEvent<{facet: string, value: string}>} */ event,
  ) => {
    this.#applyFacet(event.detail.facet, event.detail.value);
  };

  /**
   * Home: the wordmark. Resets search, facets, and sort to the
   * defaults (a contextual reset — the explicit flag clears too),
   * closes any open panel, and pushes so back returns.
   * @param {Event} event
   */
  #goHome(event) {
    event.preventDefault();
    this.#applyingUrl = true;
    try {
      if (this.readerOpen) {
        const dialog = this.renderRoot.querySelector("reader-dialog");
        if (dialog instanceof ReaderDialog) dialog.close();
      }
      this.selected = null;
      this.search = "";
      const input = /** @type {HTMLInputElement | null} */ (
        this.renderRoot.querySelector("input.search")
      );
      if (input) input.value = "";
      this.filters = { author: "", series: "", tag: "", format: "", lang: "" };
      this.sort = "date";
      this.sortExplicit = false;
    } finally {
      this.#applyingUrl = false;
    }
    this.#writeUrl("push", "");
  }

  #clearFilters() {
    clearTimeout(this.#searchTimer);
    this.filters = { author: "", series: "", tag: "", format: "", lang: "" };
    this.search = "";
    if (!this.sortExplicit) this.sort = this.#contextualSort();
    const input = /** @type {HTMLInputElement | null} */ (
      this.renderRoot.querySelector("input.search")
    );
    if (input) input.value = "";
    this.#writeUrl("replace");
  }

  #cycleTheme() {
    cycleTheme();
    this.theme = storedTheme();
  }

  /**
   * The sort control lives where it fits: the bar on wide
   * viewports, the ⋮ menu on narrow ones (home+search+sort+⋮
   * overflows below ~390 px — measured; the search keeps its
   * flexible width either way).
   * @param {boolean} [inMenu]
   */
  #sortSelect(inMenu = false) {
    return html`
      <select
        class="sort"
        aria-label="Sort books"
        @change=${(/** @type {Event} */ e) => {
          this.sort = /** @type {HTMLSelectElement} */ (e.target).value;
          this.sortExplicit = true;
          this.#writeUrl("replace");
          if (inMenu) this.menuOpen = false;
        }}
      >
        ${["title", "author", "series", "date", "rating"].map(
          (key) =>
            html`<option value=${key} ?selected=${this.sort === key}>
              ${{ title: "Title", author: "Author", series: "Series", date: "Date added", rating: "Rating" }[key]}
            </option>`,
        )}
      </select>
    `;
  }

  render() {
    const list = this.#visible();
    const activeFilters = Object.values(this.filters).filter(Boolean).length;
    // Active facets lead the bar, keeping their rest order among
    // themselves: a live filter sits at the start, never scrolled
    // off behind the inactive dropdowns.
    const facets = [
      ...FACETS.filter((f) => this.filters[f.key]),
      ...FACETS.filter((f) => !this.filters[f.key]),
    ];
    return html`
      <header class="header">
        <a
          class="wordmark wordmark-text"
          href="/"
          @click=${this.#goHome}
          aria-label="Ebooks home"
          >Ebooks</a
        >
        <a
          class="wordmark wordmark-icon"
          href="/"
          @click=${this.#goHome}
          aria-label="Home"
          >📚</a
        >
        <div class="search-wrap">
          <input
            class="search"
            type="search"
            placeholder="Search title, author, series, tag…"
            aria-label="Search books"
            @input=${this.#onSearch}
          />
          ${
            this.search
              ? html`<button
                  class="search-clear"
                  aria-label="Clear search"
                  title="Clear search"
                  @click=${this.#clearSearch}
                >
                  ✕
                </button>`
              : nothing
          }
        </div>
        ${this.narrow ? nothing : this.#sortSelect()}
        <button
          class="icon more-toggle"
          aria-label="More controls"
          aria-expanded=${this.menuOpen}
          @click=${this.#toggleMenu}
        >
          ⋮
        </button>
        ${
          this.menuOpen
            ? html`<div
                  class="menu-scrim"
                  @click=${() => (this.menuOpen = false)}
                ></div>
                <div class="menu" role="menu" aria-label="More controls">
                  ${this.narrow ? this.#sortSelect(true) : nothing}
                  <button
                    class="control theme-row"
                    role="menuitem"
                    data-state=${this.theme}
                    aria-label=${THEME_META[this.theme].label}
                    @click=${() => {
                      this.#cycleTheme();
                      this.menuOpen = false;
                    }}
                  >
                    <span class="theme-icon" aria-hidden="true"
                      >${THEME_META[this.theme].icon}</span
                    >
                    ${THEME_META[this.theme].label}
                  </button>
                  ${
                    VERSION || DEPLOY_DATE
                      ? html`<div class="menu-version">
                          <a
                            href=${REPO_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            >${VERSION ? `v${VERSION}` : ""}${VERSION && DEPLOY_DATE ? " · " : ""}${DEPLOY_DATE ?? ""}</a
                          >
                        </div>`
                      : nothing
                  }
                </div>`
            : nothing
        }
      </header>
      <div class="facets">
        <div class="facet-scroll">
          ${facets.map((f) =>
            this.#facetSelect(
              f.key,
              f.label,
              this.#facetCounts(f.key),
              f.labelFn,
            ),
          )}
          <span class="count">
            ${countFormat.format(list.length)}
            ${list.length === 1 ? "book" : "books"}
          </span>
        </div>
        ${
          activeFilters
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
      ${this.#shelfTpl()}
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
        ${
          list.length === 0
            ? html`<div class="empty-state">
                <p>No books match the current search and filters.</p>
                <button class="retry" @click=${this.#clearFilters}>
                  Clear search and filters
                </button>
              </div>`
            : list.map((record) => this.#card(record))
        }
      </main>
      <book-drawer
        .record=${this.selected}
        @close=${() => this.#closeDrawer()}
        @facet-go=${this.#onFacetGo}
        @read=${(
          /** @type {CustomEvent<{record: BookRecord, entry: FormatEntry}>} */ event,
        ) => {
          const { record, entry } = event.detail;
          this.selected = null;
          this.#openReader(record, entry);
          this.#writeUrl("push", `#read/${record.uuid}`);
        }}
      ></book-drawer>
      <reader-dialog
        @opened=${() => (this.readerOpen = true)}
        @facet-go=${this.#onFacetGo}
        @closed=${() => {
          this.readerOpen = false;
          this.#refreshProgress();
          if (!this.#applyingUrl) this.#writeUrl("replace", "");
        }}
      ></reader-dialog>
      <div class="theme-toast ${this.toastVisible ? "show" : ""}" role="status">
        ${THEME_META[this.theme].label}
      </div>
    `;
  }

  /**
   * @returns {import("lit").TemplateResult | typeof nothing}
   */
  #shelfTpl() {
    const entries = this.#continueList();
    if (!entries.length) return nothing;
    return html`
      <section class="shelf" aria-label="Continue reading">
        ${entries.map(
          ({ record, progress }) => html`
            <div
              class="shelf-item"
              role="button"
              tabindex="0"
              data-uuid=${record.uuid}
              @click=${() => this.#openRecord(record)}
              @keydown=${this.#shelfKeydown}
            >
              ${
                coverUrl(record)
                  ? html`<img
                      src=${coverUrl(record)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />`
                  : html`<div class="nocover">📚</div>`
              }
              <div class="pbar">
                <div
                  style="width: ${Math.round(progress.fraction * 100)}%"
                ></div>
              </div>
              <div class="shelf-title">${record.title}</div>
            </div>
          `,
        )}
      </section>
    `;
  }

  /**
   * @param {BookRecord} record
   * @param {FormatEntry} entry
   */
  #openReader(record, entry) {
    const dialog = this.renderRoot.querySelector("reader-dialog");
    if (dialog instanceof ReaderDialog) dialog.open(record, entry);
  }

  /**
   * @param {keyof CatalogApp["filters"]} facet
   * @param {string} label
   * @param {Record<string, number>} counts
   * @param {(value: string) => string} [labelFn]
   */
  #facetSelect(facet, label, counts, labelFn) {
    const current = this.filters[facet];
    return html`
      <select
        class="facet"
        data-facet=${facet}
        ?data-active=${Boolean(current)}
        aria-label="Filter by ${label}"
        @change=${(/** @type {Event} */ e) => this.#setFilter(facet, e)}
      >
        <option value="" ?selected=${!current}>${label}: all</option>
        ${byCount(counts).map(
          ([name, count]) =>
            html`<option value=${name} ?selected=${current === name}>
              ${labelFn ? labelFn(name) : name} (${count})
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
      /* Above the detail drawer's scrim (z 20) so the wordmark —
      and with it home — stays reachable while the drawer is open;
      the drawer panel ties at 21 and wins on DOM order, so the
      panel still covers the header where they overlap. */
      z-index: 21;
      display: flex;
      gap: 0.6rem;
      align-items: center;
      padding: 0.5rem max(1rem, env(safe-area-inset-right)) 0.5rem
        max(1rem, env(safe-area-inset-left));
      background: var(--surface);
      border-bottom: 1px solid var(--border);
    }
    .wordmark {
      margin: 0;
      font-size: 1.15rem;
      font-weight: 700;
      white-space: nowrap;
      color: var(--fg);
      text-decoration: none;
      /* Home stays reachable above the detail drawer's scrim so
      every state can navigate back. */
      position: relative;
      z-index: 30;
    }
    .wordmark:hover,
    .wordmark:focus-visible {
      color: var(--accent);
      outline-offset: 2px;
    }
    /* The compact mobile home glyph (aria-label "Home"); desktop
    keeps the full text wordmark above. */
    .wordmark-icon {
      display: none;
    }
    /* Emoji glyphs ignore the color hover, so the icon anchor gets
    a background tint instead. */
    .wordmark-icon:hover,
    .wordmark-icon:focus-visible {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
      border-radius: 10px;
    }
    .search-wrap {
      flex: 1;
      position: relative;
      display: flex;
      min-inline-size: 7rem;
    }
    .search {
      flex: 1;
      min-inline-size: 7rem;
      min-block-size: 44px;
      box-sizing: border-box;
      padding: 0 2.25rem 0 0.75rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
    }
    /* The native clear would double the affordance. */
    .search::-webkit-search-cancel-button {
      display: none;
    }
    .search-clear {
      position: absolute;
      inset-inline-end: 0;
      min-block-size: 44px;
      min-inline-size: 44px;
      border: 0;
      border-radius: 10px;
      background: transparent;
      color: var(--muted);
      font: inherit;
      cursor: pointer;
    }
    .search-clear:hover,
    .search-clear:focus-visible {
      color: var(--fg);
    }
    select,
    .more-toggle {
      min-block-size: 44px;
      box-sizing: border-box;
      padding: 0 0.5rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      font: inherit;
    }
    .more-toggle {
      min-inline-size: 44px;
      padding: 0;
      cursor: pointer;
    }
    .more-toggle:hover,
    .more-toggle:focus-visible {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
    }
    /* The ⋮ menu: anchored under its button, its scrim closing on
    any outside tap; toggle rows auto-close it. */
    .menu-scrim {
      position: fixed;
      inset: 0;
      z-index: 1;
      background: transparent;
    }
    .menu {
      position: absolute;
      top: 100%;
      inset-inline-end: 0.5rem;
      z-index: 2;
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
      padding: 0.5rem;
      border-radius: 12px;
      background: var(--surface);
      border: 1px solid var(--border);
      box-shadow: 0 8px 32px rgb(0 0 0 / 0.25);
    }
    .menu .control {
      display: flex;
      align-items: center;
      gap: 0.6rem;
      min-block-size: 44px;
      padding: 0 0.6rem;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--fg);
      font: inherit;
      white-space: nowrap;
      cursor: pointer;
    }
    .menu .control:hover,
    .menu .control:focus-visible {
      background: color-mix(in srgb, var(--fg) 8%, transparent);
    }
    .menu .theme-row .theme-icon {
      inline-size: 1.2em;
      text-align: center;
    }
    /* The narrow menu's sort row: the select spans the menu. */
    .menu select.sort {
      width: 100%;
      min-inline-size: 9rem;
    }
    .menu-version {
      padding: 0.4rem 0.6rem 0.2rem;
      color: var(--muted);
      font-size: 0.78rem;
      text-align: end;
      border-top: 1px solid var(--border);
    }
    /* The stamp reads as metadata first; the link affordance is a
    quiet underline in its own muted color, the accent on hover. */
    .menu-version a {
      color: inherit;
      text-decoration: underline;
      text-decoration-color: color-mix(in srgb, currentColor 45%, transparent);
    }
    .menu-version a:hover,
    .menu-version a:focus-visible {
      color: var(--accent);
      text-decoration-color: currentColor;
    }
    /* The theme announcement — the toggle lives in the menu, so
    the toast is the always-available feedback (keybind, menu,
    reader sheet alike). */
    .theme-toast {
      position: fixed;
      inset-block-end: max(3.5rem, env(safe-area-inset-bottom));
      inset-inline: 0;
      margin-inline: auto;
      width: max-content;
      max-width: 80%;
      padding: 0.35rem 1.1rem;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.3);
      font-size: 0.95rem;
      text-align: center;
      opacity: 0;
      pointer-events: none;
      /* Above the reader dialog (z 100): the toast announces
      reader-side cycles too. */
      z-index: 200;
      transition: opacity 0.35s;
    }
    .theme-toast.show {
      opacity: 1;
    }
    /* The facet bar: a scroll region (the dropdowns + the count)
    plus the conditional clear ✕ in its own end slot — the ✕
    never scrolls and never overlaps a dropdown (U55: the old
    sticky pinning floated it 16 px too far left — the sticky
    inset measures from the content box, double-counting the
    bar's own padding — and over the last dropdown, which then
    rendered behind it). */
    .facets {
      display: flex;
      gap: 0.5rem;
      align-items: stretch;
      padding: 0.5rem 0;
      border-bottom: 1px solid var(--border);
    }
    .facet-scroll {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      gap: 0.5rem;
      align-items: center;
      overflow-x: auto;
      padding-inline-start: max(1rem, env(safe-area-inset-left));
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
      flex: none;
    }
    /* An active filter reads as a pressed toggle — the wave-25
    treatment, breakpoint-independent: accent tint plus an inset
    ring, in the bar's shared rule so both breakpoints carry it.
    WebKit does not paint box-shadow on native selects; the accent
    border carries the ring there (and hides inside the ring
    elsewhere). */
    select.facet[data-active] {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      color: var(--accent);
      border-color: var(--accent);
      box-shadow: inset 0 0 0 1px var(--accent);
    }
    .count {
      margin-inline-start: auto;
      color: var(--muted);
      white-space: nowrap;
    }
    .clear {
      min-block-size: 44px;
      min-inline-size: 44px;
      box-sizing: border-box;
      margin-block: auto;
      margin-inline-end: max(1rem, env(safe-area-inset-right));
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--bg);
      color: var(--fg);
      cursor: pointer;
      flex: none;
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
    .shelf {
      display: flex;
      gap: 0.75rem;
      overflow-x: auto;
      padding: 0.75rem max(1rem, env(safe-area-inset-right)) 0.25rem
        max(1rem, env(safe-area-inset-left));
      scrollbar-width: thin;
    }
    .shelf-item {
      flex: 0 0 auto;
      inline-size: 96px;
      cursor: pointer;
      border-radius: 8px;
    }
    .shelf-item:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .shelf-item img,
    .shelf-item .nocover {
      inline-size: 96px;
      aspect-ratio: 2 / 3;
      object-fit: cover;
      display: block;
      border-radius: 8px;
      background: var(--border);
    }
    .shelf-item .nocover {
      display: grid;
      place-items: center;
      font-size: 1.5rem;
    }
    .shelf-item .pbar {
      margin-block-start: 4px;
      block-size: 3px;
      border-radius: 2px;
      background: var(--border);
      overflow: hidden;
    }
    .shelf-item .pbar > div {
      block-size: 100%;
      background: var(--accent);
    }
    .shelf-title {
      margin-block-start: 4px;
      font-size: 0.78rem;
      line-height: 1.2;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .empty-state {
      grid-column: 1 / -1;
      display: flex;
      flex-direction: column;
      gap: 1rem;
      align-items: center;
      padding: 3rem 1rem;
      text-align: center;
      color: var(--muted);
    }
    .empty-state .retry {
      min-block-size: 44px;
      padding: 0 1.2rem;
      border: 1px solid var(--accent);
      border-radius: 10px;
      background: transparent;
      color: var(--accent);
      font: inherit;
      cursor: pointer;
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
    .series {
      color: var(--muted);
      font-size: 0.8rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    /* Tile tag pills: the drawer's chips compacted to the card
    rhythm — a bounded budget plus the +N indicator, each pill
    ellipsized at the card width so one long tag cannot blow up
    the row. */
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem;
      margin-block-start: 0.2rem;
    }
    .tag {
      max-inline-size: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      box-sizing: border-box;
      padding: 1px 0.45rem;
      border: 1px solid var(--border);
      border-radius: 999px;
      background: var(--bg);
      color: var(--muted);
      font-size: 0.72rem;
      line-height: 1.4;
      text-decoration: none;
    }
    a.tag:hover,
    a.tag:focus-visible {
      color: var(--accent);
      border-color: var(--accent);
      outline-offset: 1px;
    }
    .tag.more {
      border-style: none;
      background: transparent;
      padding-inline: 0.1rem;
    }
    .authors .facet-link,
    .series .facet-link {
      color: inherit;
      text-decoration: none;
      padding-block: 3px;
    }
    .authors .facet-link:hover,
    .authors .facet-link:focus-visible,
    .series .facet-link:hover,
    .series .facet-link:focus-visible {
      color: var(--accent);
      text-decoration: underline;
      outline-offset: 1px;
    }
    .stars {
      color: #e2a03f;
      font-size: 0.85rem;
    }
    @media (max-width: 699px) {
      /* One row: the wordmark icon, the flexible search, sort,
      and the menu button all fit side by side — the bar never
      wraps. The search keeps its flexible width with a smaller
      floor so the narrowest phones still fit everything. */
      .search {
        min-inline-size: 5rem;
      }
      .facet {
        max-inline-size: 45vw;
      }
      /* The wordmark collapses to the icon: the full text yields
      its width to the search and sort controls. */
      .wordmark-text {
        display: none;
      }
      .wordmark-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        min-block-size: 44px;
        min-inline-size: 44px;
        font-size: 1.3rem;
        line-height: 1;
      }
    }
  `;
}

customElements.define("book-drawer", BookDrawer);
customElements.define("pdf-fallback", PdfFallback);
customElements.define("reader-dialog", ReaderDialog);
customElements.define("catalog-app", CatalogApp);
