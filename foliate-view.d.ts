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
 * relocate detail carries {cfi, fraction} (plus more the page does
 * not consume), and setStyles exists only on the paginator renderer —
 * call it as view.renderer.setStyles?.(css).
 */

/** The relocate detail (and `view.lastLocation`) subset the page consumes. */
interface FoliateLocation {
    cfi: string;
    fraction: number;
}

/** What view.search() yields: section hits, or book-search progress and results. */
type FoliateSearchResult =
    | { cfi: string; excerpt: string }
    | { progress: number }
    | { index: number; subitems: { cfi: string; excerpt: string }[] };

interface FoliateViewEventMap {
    relocate: CustomEvent<FoliateLocation>;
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
}

interface FoliateView extends HTMLElement {
    /** The paginator or fixed-layout renderer. */
    renderer: FoliateRenderer;
    /** True after open() when the book is pre-paginated (PDF, fixed-layout EPUB). */
    isFixedLayout: boolean;
    /** The latest relocate payload. */
    lastLocation: FoliateLocation | null;
    /** Open a book; strings and Blobs go through foliate's format detection. */
    open(book: File | Blob | string | object): Promise<void>;
    /** Resolve a stored CFI exactly; starts at the beginning when absent. */
    init(options?: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
    /** Incremental search; `index` restricts it to one section. */
    search(options: { query: string; index?: number }): AsyncGenerator<FoliateSearchResult>;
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
