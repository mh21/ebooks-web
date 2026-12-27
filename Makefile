LIBRARY ?= /home/mh21/Documents/Ebooks
DB_SOURCE ?= $(LIBRARY)/metadata.db

.PHONY: setup test coverage check lint fmt fmt-check smoke deploy check-library

setup:
	npm install
	cp "$(DB_SOURCE)" tests/metadata.db
	npx playwright install chromium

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

deploy:
	cp index.html app.js query.js "$(LIBRARY)/"
	@ls -l --time-style=long-iso "$(LIBRARY)/index.html" "$(LIBRARY)/app.js" "$(LIBRARY)/query.js"

check-library:
	calibre-debug scripts/check_library.py "$(LIBRARY)"
