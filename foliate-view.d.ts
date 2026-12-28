/**
 * Minimal typing of `<foliate-view>` from foliate-js at commit
 * 78914aef4466eb960965702401634c2cb348e9b1 (the CDN pin recorded in
 * the README). Only the surface the page uses is declared; the
 * upstream API is unstable, so this file changes with deliberate pin
 * bumps.
 *
 * Verified against the pinned source: open() accepts a File or Blob
 * (the page fetches books itself and passes a File, keeping the
 * name-based and magic-byte format detection), init({lastLocation})
 * resolves a stored CFI exactly, search() is an async generator, the
 * relocate detail carries {cfi, fraction, section, location, tocItem}
 * (plus more the page does not consume), resolveNavigation() returns
 * undefined for targets it cannot resolve (the page uses that to
 * reset stale stored CFIs), and setStyles exists only on the
 * paginator renderer — call it as view.renderer.setStyles?.(css).
 */

/** One TOC entry: nested via subitems. */
interface FoliateTocItem {
  label: string;
  href: string;
  subitems?: FoliateTocItem[] | null;
}

/** The relocate detail (and `view.lastLocation`) subset the page consumes. */
interface FoliateLocation {
  cfi: string;
  fraction: number;
  /** Present when the book reports per-section progress (always for PDF). */
  section?: { current: number; total: number; label?: string };
  location?: { current: number; next: number; total: number };
  /** The enclosing TOC entry, when the book has a TOC. */
  tocItem?: FoliateTocItem | null;
}

/** What view.search() yields: book-search progress, section hits, done. */
type FoliateSearchResult =
  | { progress: number }
  | { label: string; subitems: { cfi: string; excerpt: string }[] }
  | { cfi: string; excerpt: string }
  | "done";

interface FoliateViewEventMap {
  relocate: CustomEvent<FoliateLocation>;
  load: CustomEvent<{ doc: Document; index: number }>;
  /** Cancelable; the default calls globalThis.open with the raw href. */
  "external-link": CustomEvent<{ a: HTMLAnchorElement; href_: string }>;
}

/** A resolved navigation target; undefined when the target is stale. */
interface FoliateTarget {
  index: number;
  anchor?: unknown;
}

/** The book object view.open() produces; only the consumed subset. */
interface FoliateBook {
  toc?: FoliateTocItem[] | null;
  /**
   * The parsed rendition; the PDF adapter sets layout
   * 'pre-paginated' with no spread, the fixed-layout renderer
   * groups two-up spreads unless spread is 'none'. The page
   * mutates spread to switch layout modes, then re-opens the
   * renderer (its open() recomputes the spreads).
   */
  rendition?: { layout?: string; spread?: string; viewport?: string };
  sections?: { id: number }[];
  /** PDF adapter: resolves a TOC href to a page index. */
  splitTOCHref?(href: string): Promise<[number, unknown]>;
}

/**
 * The internal renderer: <foliate-paginator> for reflowable books,
 * <foliate-fxl> for fixed layout. The paginator observes the flow,
 * gap, margin, max-inline-size, max-block-size, and max-column-count
 * attributes (set via setAttribute); the fixed-layout renderer
 * observes only zoom (fit-width | fit-page | number).
 */
interface FoliateRenderer extends HTMLElement {
  /** Absent on the fixed-layout renderer — call as setStyles?.(css). */
  setStyles?(css: string): void;
  /** The currently rendered section documents. */
  getContents?(): { doc: Document }[];
  /** Recomputes the spreads/sections from the book. */
  open(book: FoliateBook): void;
  /** Navigates to a target ({index} for the fixed-layout renderer). */
  goTo(target: unknown): Promise<void>;
}

interface FoliateView extends HTMLElement {
  /** The paginator or fixed-layout renderer. */
  renderer: FoliateRenderer;
  /** True after open() when the book is pre-paginated (PDF, fixed-layout EPUB). */
  isFixedLayout: boolean;
  /** The latest relocate payload. */
  lastLocation: FoliateLocation | null;
  /** The opened book (metadata, TOC). */
  book: FoliateBook;
  /** Open a book; strings and Blobs go through foliate's format detection. */
  open(book: File | Blob | string | object): Promise<void>;
  /**
   * Resolve a stored CFI exactly; starts at the beginning when absent.
   * The options object is required at this pin (init destructures it).
   */
  init(options: {
    lastLocation?: string;
    showTextStart?: boolean;
  }): Promise<void>;
  /** Resolve any navigation target; undefined when it cannot be resolved. */
  resolveNavigation(
    target: string | number | { fraction: number },
  ): FoliateTarget | undefined;
  /** Incremental search; `index` restricts it to one section. */
  search(options: {
    query: string;
    index?: number;
  }): AsyncGenerator<FoliateSearchResult>;
  /** Remove all search-result highlights. */
  clearSearch(): void;
  /** Navigate to a TOC href, CFI, or fraction. */
  goTo(target: string | number | { fraction: number }): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  /** Page turns, direction-aware (RTL books flip). */
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  close(): void;
  addEventListener<K extends keyof FoliateViewEventMap>(
    type: K,
    listener: (this: FoliateView, event: FoliateViewEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
}

interface HTMLElementTagNameMap {
  "foliate-view": FoliateView;
}
