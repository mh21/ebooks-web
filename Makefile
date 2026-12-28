# The Calibre library location comes from the environment — copy
# .envrc.example to .envrc (direnv) or export EBOOKS_LIBRARY. The
# guard expands inside the recipes that need the library, so targets
# like test/check/lint stay usable without it.
LIBRARY ?= $(EBOOKS_LIBRARY)
REQUIRE_LIBRARY = $(if $(strip $(LIBRARY)),,$(error EBOOKS_LIBRARY is not set — copy .envrc.example to .envrc (direnv) or export it))
DB_SOURCE ?= $(LIBRARY)/metadata.db

.PHONY: setup test coverage check lint fmt fmt-check smoke example example-audit screenshots deploy check-library

setup:
	$(REQUIRE_LIBRARY)
	npm install
	cp "$(DB_SOURCE)" tests/metadata.db
	npx playwright install chromium firefox webkit

test:
	node --test

coverage:
	node --test --experimental-test-coverage

check:
	npx tsc -p jsconfig.json

lint:
	npx eslint .

fmt:
	npx prettier --write .

fmt-check:
	npx prettier --check .

smoke:
	npx playwright test

example-audit:
	EBOOKS_LIBRARY="$(CURDIR)/example" npx playwright test example-audit

example:
	python3 scripts/build_example_library.py --out example

screenshots: example
	node scripts/screenshots.mjs

deploy:
	$(REQUIRE_LIBRARY)
	@sha=$$(git rev-parse --short=8 HEAD); \
	date=$$(date +%Y-%m-%d); \
	cp index.html app.js query.js "$(LIBRARY)/"; \
	sed -i 's|src="app.js"|src="app.js?v='"$$sha"'"|' "$(LIBRARY)/index.html"; \
	sed -i 's|from "./query.js"|from "./query.js?v='"$$sha"'"|' "$(LIBRARY)/app.js"; \
	sed -i 's|^const DEPLOY_DATE = null;|const DEPLOY_DATE = "'$$date'";|' "$(LIBRARY)/app.js"; \
	echo "deployed v$$sha ($$date)"; \
	ls -l --time-style=long-iso "$(LIBRARY)/index.html" "$(LIBRARY)/app.js" "$(LIBRARY)/query.js"

check-library:
	$(REQUIRE_LIBRARY)
	calibre-debug scripts/check_library.py "$(LIBRARY)"
