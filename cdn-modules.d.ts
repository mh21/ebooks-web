/**
 * Ambient declarations for the CDN-pinned runtime modules that the
 * deployed files import by URL (recorded in the README). The npm
 * packages behind these declarations are dev-only type sources — the
 * deployed artifact still loads the CDN URLs at runtime.
 *
 * - lit 3.3.3: app.js imports the jsDelivr +esm bundle; the types come
 *   from the matching npm package (same version).
 * - sql.js 1.17.0: app.js imports the +esm bundle dynamically and
 *   passes the default export to loadDb, which is typed through
 *   `typeof import('sql.js')`; the value is cast at the call site, so
 *   no declaration is needed here.
 */

declare module "https://cdn.jsdelivr.net/npm/lit@3.3.3/+esm" {
  export * from "lit";
}
