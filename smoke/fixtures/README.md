# Smoke fixtures

`epub-test.epub` — the test EPUB from
[johnfactotum/epub-test](https://github.com/johnfactotum/epub-test)
at master (2819 bytes). The repo is licensed CC0-1.0 (its LICENSE
file). Committed here as the scripted target for the CSP smoke test:
its `section1.xhtml` carries an inline `<script>` and inline event
handlers that must not execute under the page's CSP, plus known text
for the in-book search assertions.

sha256: `e67e852ca530ef85780a130121469adce8e64f15104fa717ad9ceae07de1a2a4`
