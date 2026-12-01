# HA Secure KeyPass — developer commands (Linux, macOS, WSL).
# Windows without make: use the npm scripts and docs/DEVELOPMENT.md.

.DEFAULT_GOAL := help
PYTHON ?= python3

.PHONY: help
help:
	@echo "make install      Python test/lint deps (Python 3.14) + npm ci"
	@echo "make lint         ruff + prettier + TypeScript"
	@echo "make test         pytest + vitest"
	@echo "make build        frontend bundles (frame, shell, extension)"
	@echo "make spikes       build spike assets and run S3 (needs Chromium from Playwright)"
	@echo "make dev-init     create dev/ha-config from the example (Docker setup)"
	@echo "make dev-up       docker compose up -d (https://ha.test)"
	@echo "make dev-wsl      run a dev Home Assistant without Docker (Linux/WSL2)"
	@echo "make test-docker  pytest in Docker"

.PHONY: install
install:
	$(PYTHON) -m pip install -r requirements_test.txt -r requirements_lint.txt
	npm ci

.PHONY: lint
lint:
	ruff check custom_components tests scripts spikes
	ruff format --check custom_components tests scripts spikes
	npm run lint

.PHONY: format
format:
	ruff format custom_components tests scripts spikes
	ruff check --fix custom_components tests scripts spikes
	npm run format

.PHONY: test
test:
	$(PYTHON) -m pytest tests -q
	npm test

.PHONY: build
build:
	npm run build

.PHONY: spikes
spikes:
	npm run build:spike
	npm run spike:s3

.PHONY: dev-init
dev-init:
	mkdir -p dev/ha-config
	@if [ -f dev/ha-config/configuration.yaml ]; then \
		echo "dev/ha-config/configuration.yaml exists, left untouched."; \
	else \
		cp dev/configuration.example.yaml dev/ha-config/configuration.yaml; \
		echo "Created dev/ha-config/configuration.yaml"; \
	fi

.PHONY: dev-up
dev-up: dev-init
	npm run build:spike
	docker compose up -d

# On Windows + WSL, run `npm run build:spike` on Windows first (node_modules
# holds Windows binaries) and use `bash scripts/dev-ha-wsl.sh` directly.
.PHONY: dev-wsl
dev-wsl:
	npm run build:spike
	bash scripts/dev-ha-wsl.sh

.PHONY: test-docker
test-docker:
	docker compose run --rm test
