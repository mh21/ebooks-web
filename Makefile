DB_SOURCE ?= /home/mh21/Documents/Ebooks/metadata.db

.PHONY: setup test check lint fmt fmt-check smoke deploy

setup:
	npm install
	cp "$(DB_SOURCE)" tests/metadata.db

test:
	node --test

check:
	npx tsc -p jsconfig.json

lint:
	npx eslint .

fmt:
	npx prettier --write .

fmt-check:
	npx prettier --check .

smoke:
	@echo "smoke: the Playwright suite arrives with the app wave" >&2; exit 1

deploy:
	@echo "deploy: gated behind the pre-deploy review panel (plan step 11)" >&2; exit 1
