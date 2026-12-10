# ===========================================================================
#  Aran — Makefile
#  Shorthand for common development operations.
#  Prerequisites: Docker, JDK 25, Node.js 20+, make.
# ===========================================================================

# Every target here is a command, not a file. `db`, `health` and `observability`
# were missing until 2026-08-27 (audit CLIENTS-4) — a stray file of that name in
# the repo root would have silently made them no-ops.
.PHONY: help all stop dev bootstrap py-deps web-deps aran-lake aran-lake-venv freyja-sidecar freyja-deps aran-client aran-mcp mcp-demo build test e2e perf perf-federated docker docker-push db observability health clean clean-all frontend lint

# Dev-only credentials for the local lake stack: the ARAN_LAKE_* lines of aran-lake/.env.example,
# which scripts/startup.sh reads as well — one definition, used by every aran-lake invocation
# below. They are prefixed to each command, so they win over the caller's environment; to change
# them, pass the whole list: `make aran-lake ARAN_LAKE_DEV_ENV='ARAN_LAKE_…=… …'`.
ARAN_LAKE_DEV_ENV := $(shell grep -E '^ARAN_LAKE_[A-Z0-9_]+=' aran-lake/.env.example)

# Default target: every target with its inline `##` description, read from this file so the
# list cannot drift from the targets it describes.
help: ## Show this help
	@echo ""
	@echo "  Aran — available targets"
	@echo ""
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  make %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@echo ""

# --------------------------------------------------------------------------
#  Development
# --------------------------------------------------------------------------

all: ## Start the entire stack (infra, aran-lake, freyja, frontend, backend) in one go
	@./scripts/startup.sh

stop: ## Stop all background services (Uvicorn, Vite) and Docker containers
	@./scripts/shutdown.sh

dev: ## Start infrastructure + Spring Boot with the dev profile
	docker compose up -d
	@if [ -d aran-lake/.venv ]; then \
	  echo "Starting FREYJA uvicorn sidecar service in the background (logging to freyja-sidecar.log)..."; \
	  $(MAKE) freyja-sidecar > freyja-sidecar.log 2>&1 & \
	else \
	  echo "WARNING: aran-lake/.venv not found. FREYJA sidecar was not started. Please run 'make aran-lake' first to bootstrap the environment."; \
	fi
	SPRING_PROFILES_ACTIVE=dev ARAN_LICENSING_MODE=$${ARAN_LICENSING_MODE:-unlimited} ./gradlew :aran-application:bootRun

# Create every environment scripts/validate.sh needs, so a fresh clone runs the gate first time
# instead of failing on one missing venv at a time. No Docker, no servers. Playwright
# browsers are left to `make e2e`, which installs them itself.
bootstrap: py-deps web-deps ## Create every environment validate.sh needs (Python venvs, node_modules)

# CI's Python job runs this one: it needs no node_modules.
py-deps: aran-lake-venv freyja-deps aran-client aran-mcp ## Create every Python venv (lake + freyja, aran-client, aran-mcp)

# Only when absent: `npm ci` deletes an existing node_modules first, which would throw away a
# working install on every bootstrap. `frontend` and `e2e` depend on it.
web-deps: ## Install aran-web's dependencies from the lockfile if they are missing
	cd aran-web && { [ -d node_modules ] || npm ci; }

# CI and the Playwright suite need the venv on its own: the e2e globalSetup runs its
# own compose stack on offset ports and starts uvicorn itself, so invoking `aran-lake`
# there would both fight over ports and block forever on the dev server. Kept as a
# separate target rather than copied into a workflow so there is one definition.
aran-lake-venv: ## Create aran-lake's venv if it is missing (no containers, no server, no migrations)
	cd aran-lake && { [ -f .venv/bin/alembic ] || { \
	  rm -rf .venv && \
	  echo "Virtual environment not found or incomplete! Bootstrapping..." && \
	  if command -v python3.12 >/dev/null 2>&1; then \
	    PY_EXE="python3.12"; \
	  else \
	    PY_EXE="python3"; \
	  fi; \
	  { command -v uv >/dev/null 2>&1 && uv venv .venv --python $$PY_EXE && uv pip install --python .venv/bin/python -e ".[dev]"; } || \
	  { $$PY_EXE -m venv .venv && .venv/bin/pip install -e ".[dev]"; }; \
	}; }

aran-lake: aran-lake-venv ## Start data lake dependencies (Docker) and local FastAPI app (Uvicorn)
	docker compose -f aran-lake/docker-compose.yml up -d garage garage-init postgres
	docker compose -f aran-lake/docker-compose.yml stop lake
	cd aran-lake && $(ARAN_LAKE_DEV_ENV) .venv/bin/alembic upgrade head
	cd aran-lake && $(ARAN_LAKE_DEV_ENV) exec .venv/bin/uvicorn aran_lake.main:app --reload --port 8085

# The e2e globalSetup launches freyja itself from aran-lake/.venv, so CI needs the
# dependencies present without the sidecar running.
freyja-deps: aran-lake-venv ## Install FREYJA's dependencies into the shared lake venv, without starting it
	@aran-lake/.venv/bin/python -c "import jellyfish, numpy, pandas, sklearn, joblib, scipy" >/dev/null 2>&1 || { \
	  echo "Installing FREYJA dependencies from freyja/requirements.txt..."; \
	  if command -v uv >/dev/null 2>&1; then \
	    uv pip install --python aran-lake/.venv/bin/python -r freyja/requirements.txt; \
	  else \
	    aran-lake/.venv/bin/python -m pip install -r freyja/requirements.txt; \
	  fi; \
	}
# FREYJA_SHARED_SECRET must match aran.freyja.secret in application.yml, or Aran's
# calls get a 401. Keep this note here as a make comment: a `@#` line placed between
# the backslash-continued assignments below reaches the shell as a command word, and
# the apostrophe in "Aran's" then unterminates the quoting.
freyja-sidecar: freyja-deps ## Start the FREYJA uvicorn sidecar service locally (port 8086)
	ARAN_LAKE_URL="http://localhost:8085" \
	ARAN_LAKE_FREYJA_SECRET="dev-shared-secret-change-in-prod" \
	FREYJA_SHARED_SECRET="$${ARAN_FREYJA_SECRET:-dev-freyja-secret-change-in-prod}" \
	  exec aran-lake/.venv/bin/uvicorn freyja.api.profile_api:app --reload --port 8086

# The Python client (Track C). Its own venv, not the lake's: it is a package users
# `pip install` into whatever environment their notebook runs in, so it must not
# inherit the lake's pins to prove it stands alone.
aran-client: ## Bootstrap the Python SDK venv
	@[ -x aran-client/.venv/bin/python ] || { \
	  echo "Bootstrapping aran-client venv..."; \
	  python3 -m venv aran-client/.venv; \
	}
	aran-client/.venv/bin/python -m pip install -q --upgrade pip
	aran-client/.venv/bin/python -m pip install -q -e "aran-client[dev]"

# The MCP sidecar. Its own venv again, and for a sharper reason than aran-client's:
# a user installs this one next to their MCP client, not next to Aran, so it must
# resolve from nothing but its own declared dependencies. It installs aran-client
# from the working tree (-e) so a change there is exercised here immediately.
aran-mcp: ## Bootstrap the MCP sidecar venv (serves data products to an agent)
	@[ -x aran-mcp/.venv/bin/python ] || { \
	  echo "Bootstrapping aran-mcp venv..."; \
	  python3 -m venv aran-mcp/.venv; \
	}
	aran-mcp/.venv/bin/python -m pip install -q --upgrade pip
	aran-mcp/.venv/bin/python -m pip install -q -e ./aran-client -e "./aran-mcp[dev]"

# A narrated, scripted walk-through of the real MCP protocol against a real Aran —
# for anyone who wants to watch aran-mcp work without installing an agent client
# first. See demo/seminar/MCP_DEMO.md. Needs ARAN_URL and ARAN_TOKEN in the environment.
mcp-demo: ## Narrated MCP walk-through against a real Aran (needs ARAN_URL, ARAN_TOKEN)
	@[ -n "$$ARAN_URL" ] && [ -n "$$ARAN_TOKEN" ] || { \
	  echo "Set ARAN_URL and ARAN_TOKEN first (see aran-mcp/README.md 'Get a token')."; \
	  exit 1; \
	}
	aran-mcp/.venv/bin/python aran-mcp/examples/demo.py



frontend: web-deps ## Start the Vite dev server (http://localhost:5173; assumes infra + backend are up)
	cd aran-web && npm run dev

# --------------------------------------------------------------------------
#  Build + test
# --------------------------------------------------------------------------

build: ## Build the backend (skip tests)
	./gradlew :aran-application:bootJar --no-daemon

test: ## Run all backend tests (starts Testcontainers Postgres)
	./gradlew test --no-daemon

# CI's e2e workflow runs this target, so the prerequisites below are the whole list.
# freyja-deps (and so aran-lake-venv): the suite's globalSetup runs the lake's migrations and
# starts the lake and freyja itself, from aran-lake/.venv, on its own compose stack's offset
# ports. Not `aran-lake`: that starts the DEV stack and ends in a foreground
# `uvicorn --reload` that never returns. aran-mcp: p1-mcp-live-client.spec.ts execs
# aran-mcp/.venv/bin/python directly (execFileSync, no existence check), so without it a fresh
# clone fails that one spec with ENOENT instead of a legible bootstrap error.
e2e: aran-mcp freyja-deps web-deps ## Run the browser end-to-end suite (isolated stack, ~10 min)
	cd aran-web && npx playwright install --with-deps chromium && npm run test:e2e

perf: ## Run the query-engine performance benchmark (no Docker, few min)
	@echo "==> Query-engine performance benchmark (in-process, no Docker)"
	@echo "    Takes a few minutes. Add -Daran.perf.scale=large for the top settings."
	./gradlew :aran-operators:query-engine:test --tests '*PerfBenchmarkTest' \
	  -Daran.perf=true --no-daemon
	@echo ""
	@echo "==> Report: aran-operators/query-engine/build/perf/report.md"

perf-federated: ## Snapshot vs live attached-Postgres-catalog benchmark (Docker; λ calibration)
	@echo "==> Federated execution benchmark (needs Docker + DuckDB extension download)"
	@echo "    Snapshot vs a live attached Postgres catalog over the same rows — the λ-calibration instrument."
	./gradlew :aran-operators:query-engine:test --tests '*PerfFederatedBenchmarkTest' \
	  -Daran.perf=true --no-daemon --rerun
	@echo ""
	@echo "==> Report: aran-operators/query-engine/build/perf/federated-report.md"

lint: ## Lint + type-check the frontend (same checks CI and validate.sh run)
	cd aran-web && npx tsc -b && npm run lint

# --------------------------------------------------------------------------
#  Docker
# --------------------------------------------------------------------------
DOCKER_IMAGE ?= aran:dev

docker: ## Build the Docker image (tag: aran:dev)
	docker build -t $(DOCKER_IMAGE) .

docker-push: ## Push the Docker image (set DOCKER_IMAGE=your-registry/aran:tag)
	docker push $(DOCKER_IMAGE)

# --------------------------------------------------------------------------
#  Database helpers
# --------------------------------------------------------------------------

db: ## Open the Postgres CLI directly
	docker exec -it aran-postgres psql -U aran -d aran

observability: ## Start the observability stack (OTel collector + Prometheus)
	docker compose --profile observability up -d
	@echo "Prometheus: http://localhost:9090"

# Actuator lives on the management port, not 8081.
health: ## Check the application health endpoint
	@curl -sf http://127.0.0.1:8082/actuator/health | python3 -m json.tool \
		|| echo "App not running or not healthy."

# --------------------------------------------------------------------------
#  Cleanup
# --------------------------------------------------------------------------

clean: stop ## Stop Docker and background servers, remove build outputs (keeps the Python venv)
	./gradlew clean
	rm -rf aran-web/dist aran-web/node_modules
	rm -rf aran-lake/.pytest_cache aran-lake/.ruff_cache aran-lake/__pycache__
	rm -f aran-lake.log freyja-sidecar.log frontend.log

clean-all: clean ## Same as clean but also removes the Python venv (~640 MB)
	@echo "Removing Python virtual environment (aran-lake/.venv)..."
	rm -rf aran-lake/.venv
	@echo "Done. Run 'make all' or 'make aran-lake' to re-bootstrap the venv."
