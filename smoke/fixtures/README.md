# Smoke fixtures

`epub-test.epub` — the test EPUB from
[johnfactotum/epub-test](https://github.com/johnfactotum/epub-test)
at master (2819 bytes). The repo is licensed CC0-1.0 (its LICENSE
file). Committed here as the scripted target for the CSP smoke test:
its `section1.xhtml` carries an inline `<script>` and inline event
handlers that must not execute under the page's CSP, plus known text
for the in-book search assertions.

sha256: `20e9be60b839089944668166ea70a1f51195fbaa4cb89bb869668f6ee1695193`
(see the modification note below; the upstream original hashed
`e67e852ca530ef85780a130121469adce8e64f15104fa717ad9ceae07de1a2a4`)

## Modification (2026-12-28)

The upstream CC0 fixture's `section1.xhtml` carried an inline
handler attribute whose XML-decoded value contains a raw `<`
(written `&lt;img` in the source). Firefox's XMLSerializer
re-emits that value unescaped in foliate's section round-trip,
producing a blob its own parser rejects — so the reader and CSP
specs could not run on the Firefox project. The attribute now
spells the same JavaScript string with `\u003C`; the handler
attribute (what the CSP canary blocks), the inline `<script>`
element, and the `#inline-js` marker div are byte-for-byte
unchanged upstream content. Everything else in the archive is
untouched.
