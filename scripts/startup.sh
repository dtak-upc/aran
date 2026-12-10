#!/usr/bin/env bash
# ===========================================================================
#  Aran Stack — Startup Script
#  Provides a clean, beautiful, and interactive Qwen-style startup console.
# ===========================================================================
set -euo pipefail

# Sourcing the shared library
# shellcheck source=scripts/_lib.sh
source "$(dirname "$0")/_lib.sh"

# Define TUI config
TUI_HEADER="[WORKBENCH - STARTING SERVICES]"
TUI_HIGHLIGHT=7

# Define script-specific step descriptions
STEP_DESC=(
  ""
  "Bootstrapping data lake Docker"
  "Checking Python virtual env"
  "Running database migrations"
  "Starting aran-lake FastAPI"
  "Starting FREYJA sidecar"
  "Starting Vite dev server"
  "Bootstrapping infra deps"
  "Compiling the backend"
  "Starting Spring Boot backend"
  "Adding demo to Demo Org"
  "Loading demo's sample data"
)

# Individual global arrays for script-specific steps
STEP_STATUS=( "" "pending" "pending" "pending" "pending" "pending" "pending" "pending" "pending" "pending" "pending" "pending" )
STEP_ELAPSED=( "" "" "" "" "" "" "" "" "" "" "" "" )

render_final_dashboard() {
    if [ "$TUI_MODE" -eq 0 ]; then
        log_success "Aran Stack is fully initialized and ready!"
        echo "   • Frontend UI   : http://localhost:5173"
        echo "   • Backend API   : http://localhost:8081"
        echo "   • Data Lake API : http://localhost:8085 (FREYJA: :8086)"
        return 0
    fi
    
    # Back to the box's top line; the dashboard is twelve lines, and \033[J clears what a taller
    # box leaves below it.
    echo -ne "\033[$(( $(box_rows) + 4 ))A"
    echo -e "${BORDER}┌──────────────────────┬──────────────────────────────────────────────────────────────────┐${RESET}"
    echo -e "${BORDER}│${RESET}  ${BG_PRIMARY}${BOLD} A ${RESET}  ${BOLD}Aran${RESET}           ${BORDER}│${RESET}  ${BOLD}[WORKBENCH]${RESET}                                                     ${BORDER}│${RESET}"
    echo -e "${BORDER}├──────────────────────┼──────────────────────────────────────────────────────────────────┤${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Home                ${BORDER}│${RESET}  🎨 ${SUCCESS}${BOLD}Aran Stack is fully initialized and ready!${RESET}                   ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Projects            ${BORDER}│${RESET}                                                                  ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Repositories        ${BORDER}│${RESET}   • Frontend UI   : ${PRIMARY}http://localhost:5173${RESET}                         ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Datasets            ${BORDER}│${RESET}   • Backend API   : ${PRIMARY}http://localhost:8081${RESET}                         ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Alignments          ${BORDER}│${RESET}   • Data Lake API : ${PRIMARY}http://localhost:8085${RESET} ${MUTED}(FREYJA: :8086)${RESET}        ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Schema Versions     ${BORDER}│${RESET}                                                                  ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${PRIMARY}${BOLD}Query Workbench     ${BORDER}│${RESET}  💡 ${ACCENT}Logs folder: Check *.log in the project root${RESET}                  ${BORDER}│${RESET}"
    echo -e "${BORDER}│${RESET}  ${MUTED}Organizations       ${BORDER}│${RESET}  🛑 ${BOLD}To stop the stack: Run ./aran stop${RESET}                            ${BORDER}│${RESET}"
    echo -e "${BORDER}└──────────────────────┴──────────────────────────────────────────────────────────────────┘${RESET}"
    echo -ne "\033[J"
    echo ""
}

# ----------------- Main Startup TUI Flow -----------------

# Clear screen and hide cursor for TUI app feel
if [ "$TUI_MODE" -eq 1 ]; then
    printf "\033[H\033[2J"
    echo -ne "\033[?25l"
fi

cleanup() {
    if [ "$TUI_MODE" -eq 1 ]; then
        echo -ne "\033[?25h" # Restore cursor
    fi
}
trap cleanup EXIT INT TERM

# 1. Print Startup Header
echo "==========================================="
echo "      Aran Stack Startup"
echo "==========================================="
echo ""

# 2. Print System Info
echo "ℹ️  System: $(uname -s) $(uname -r)"
echo "ℹ️  Shell: $(basename "$SHELL")"
echo ""

# 3. Check Docker Daemon
if command -v docker >/dev/null 2>&1; then
    if docker info >/dev/null 2>&1; then
        log_success "Docker is running"
    else
        log_info "Docker is installed, but the daemon is not running. Attempting to start..."
        
        # Try to start Docker Desktop (or OrbStack) on macOS
        if [[ "$(uname -s)" == "Darwin" ]]; then
            open -a Docker 2>/dev/null || open -a OrbStack 2>/dev/null || true
            
            # Wait for it to boot (up to 60 seconds)
            for i in {1..30}; do
                if docker info >/dev/null 2>&1; then
                    break
                fi
                sleep 2
            done
        fi
        
        if docker info >/dev/null 2>&1; then
            log_success "Docker started successfully!"
        else
            log_error "Failed to automatically start Docker."
            echo "   Please start Docker Desktop manually and try again."
            exit 1
        fi
    fi
else
    log_error "Docker is not installed."
    echo "   You can install it on macOS via: brew install --cask docker"
    echo "   Or download it from: https://www.docker.com/products/docker-desktop/"
    exit 1
fi

# 4. Check Node.js
if command -v node >/dev/null 2>&1; then
    NODE_VERSION=$(node -v)
    NODE_MAJOR=$(node_major)
    if [ "$NODE_MAJOR" -ge 22 ]; then
        log_success "Node.js $NODE_VERSION is already installed (>= 22)"
    else
        log_info "Node.js $NODE_VERSION is installed, but version >= 22 is recommended."
    fi
else
    log_info "Node.js is not installed. Frontend might not start correctly."
fi
echo ""

# 5. Stop the previous dev stack's host processes, and nothing else (see stop_dev_processes)
stop_dev_processes

# 5b. The host port of Aran's Postgres. docker compose publishes it and the backend's datasource
# URL reads it, both from ARAN_DB_PORT, so it is exported before either runs. A value the caller
# set wins. Otherwise the port a running aran-postgres already publishes is kept, so a second
# start does not recreate the container. Otherwise 5432, or, when another Postgres holds it, the
# first free port from 5442 (5433 is the lake's Postgres and 5434 the demo sources').
port_in_use() {
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}
if [ -z "${ARAN_DB_PORT:-}" ]; then
    published=$(docker port aran-postgres 5432/tcp 2>/dev/null | head -n 1 || true)
    if [ -n "$published" ]; then
        ARAN_DB_PORT=${published##*:}
    else
        for candidate in 5432 $(seq 5442 5451); do
            if ! port_in_use "$candidate"; then
                ARAN_DB_PORT=$candidate
                break
            fi
        done
        if [ -z "${ARAN_DB_PORT:-}" ]; then
            log_error "Ports 5432 and 5442-5451 are all in use. Set ARAN_DB_PORT to a free port."
            exit 1
        fi
        if [ "$ARAN_DB_PORT" != "5432" ]; then
            holder=$(lsof -nP -iTCP:5432 -sTCP:LISTEN -Fc 2>/dev/null | sed -n 's/^c//p' | head -n 1 || true)
            log_info "Port 5432 is in use${holder:+ by $holder}. Aran's Postgres uses port $ARAN_DB_PORT (set ARAN_DB_PORT to choose)."
        fi
    fi
fi
export ARAN_DB_PORT

# Draw initial box state
if [ "$TUI_MODE" -eq 1 ]; then
    render_box 0 0 ""
fi

# 6. Bootstrap data lake environment (Docker containers)
run_with_spinner "docker compose -f aran-lake/docker-compose.yml up -d garage garage-init postgres > docker-lake.log 2>&1 && docker compose -f aran-lake/docker-compose.yml stop lake >> docker-lake.log 2>&1" "Bootstrapping data lake Docker containers" 1

# 7. Check/Bootstrap Python virtual environment (the Makefile's aran-lake-venv: one definition)
run_with_spinner "make -s aran-lake-venv > venv-bootstrap.log 2>&1" "Checking Python virtual environment" 2

# The dev lake's settings: the ARAN_LAKE_* lines of aran-lake/.env.example, which the Makefile's
# aran-lake target reads as well. A read loop, not mapfile, which macOS's bash 3.2 lacks.
LAKE_ENV=()
while IFS= read -r setting; do
    LAKE_ENV+=("$setting")
done < <(grep -E '^ARAN_LAKE_[A-Z0-9_]+=' aran-lake/.env.example)

# 8. Run alembic migrations
migration_cmd="cd aran-lake && env $(printf '%q ' "${LAKE_ENV[@]}").venv/bin/alembic upgrade head > ../migrations.log 2>&1"
run_with_spinner "$migration_cmd" "Running data lake database migrations" 3

# 9. Start aran-lake FastAPI
launch_service aran-lake aran-lake ../aran-lake.log env "${LAKE_ENV[@]}" \
  .venv/bin/uvicorn aran_lake.main:app --port 8085
if ! poll_endpoint "http://127.0.0.1:8085/health" "aran-lake FastAPI service" 4 30; then
    log_error "aran-lake failed to start. Check aran-lake.log for details."
    exit 1
fi

# 10. Start FREYJA sidecar service, its dependencies installed into the lake venv by the
# Makefile's freyja-deps (one definition; a no-op when they import already).
make -s freyja-deps >/dev/null 2>&1
# FREYJA_SHARED_SECRET must match aran.freyja.secret in application.yml, or
# Aran's calls get a 401. It is also mandatory: the sidecar refuses to start
# without it (freyja/api/security.py).
#
# Keep every comment ABOVE this block. A comment between two backslash-continued
# lines silently swallows the assignments before it — the shell joins the lines,
# then treats everything from `#` onward as a comment, so the child process never
# receives them. That is what used to happen here: uvicorn started with
# FREYJA_SHARED_SECRET but WITHOUT ARAN_LAKE_URL or ARAN_LAKE_FREYJA_SECRET, so
# LakeConfig.from_env() raised KeyError and the sidecar died during startup.
launch_service freyja . freyja-sidecar.log env \
  ARAN_LAKE_URL="http://localhost:8085" \
  ARAN_LAKE_FREYJA_SECRET="dev-shared-secret-change-in-prod" \
  FREYJA_SHARED_SECRET="${ARAN_FREYJA_SECRET:-dev-freyja-secret-change-in-prod}" \
  aran-lake/.venv/bin/uvicorn freyja.api.profile_api:app --port 8086
if ! poll_endpoint "http://127.0.0.1:8086/healthz" "FREYJA sidecar service" 5 30; then
    log_error "FREYJA sidecar failed to start. Check freyja-sidecar.log for details."
    exit 1
fi

# 11. Start Frontend Vite Dev Server
(
  cd aran-web
  if [ ! -d node_modules ]; then
    # ci, not install: install may rewrite the lockfile and leave a fresh clone modified.
    npm ci > npm-install.log 2>&1
  fi
)
launch_service frontend aran-web ../frontend.log npm run dev
if ! poll_endpoint "http://localhost:5173" "Vite dev server" 6 20; then
    log_error "Vite dev server failed to start. Check frontend.log for details."
    exit 1
fi

# The `demo` profile adds the demo source Postgres (port 5434), which demo's sample data reads.
# 12. Bootstrapping dev infrastructure (Docker compose). --wait returns once every container is
# healthy, so the backend never starts against a Keycloak that is still booting.
run_with_spinner "docker compose --profile demo up -d --wait > docker-infra.log 2>&1" "Bootstrapping infrastructure dependencies (Postgres + Keycloak + Fuseki)" 7

# 13. Build everything bootRun runs, as its own step without a deadline: on a clean machine Gradle
# downloads the dependencies (and a JDK when none is found) and compiles every module, which no
# health timeout can bound. `classes` alone is not enough: the persistence adapter and the
# operators are runtime-only dependencies of aran-application, so it leaves them to bootRun.
# bootJar builds the whole runtime classpath and seedClasspath stages the dev seeds bootRun adds.
run_with_spinner "./gradlew :aran-application:bootJar :aran-adapters:aran-adapter-persistence:seedClasspath > backend-build.log 2>&1" "Compiling the backend (the first run downloads its dependencies)" 8

# 14. Start Spring Boot dev backend
# Unlimited licensing unless the caller chose a mode: the code's default, `database`, applies the
# plan limits of a hosted deployment (5 users, 3 projects on the seeded plan), which nobody trying
# the open-source stack should meet. The standalone Compose file makes the same choice.
launch_service backend . backend.log env SPRING_PROFILES_ACTIVE=dev \
    ARAN_LICENSING_MODE="${ARAN_LICENSING_MODE:-unlimited}" ./gradlew :aran-application:bootRun
if ! poll_endpoint "http://127.0.0.1:8082/actuator/health" "Spring Boot backend" 9 120; then
    log_error "Spring Boot backend failed to start. Check backend.log for details."
    exit 1
fi

# 14b. The realm's `demo` account as an owner of the Demo Org, beside alice (scripts/dev-demo-member.sql
# says why this is the launcher's and not a seed's). After the backend's health check, because the
# backend is what migrates the database. A failure is reported and does not stop the stack.
run_with_spinner "docker exec -i aran-postgres psql -q -v ON_ERROR_STOP=1 -U aran -d aran < scripts/dev-demo-member.sql > dev-demo-member.log 2>&1" "Adding the demo account to the Demo Org" 10 || true

# 14c. demo's sample project: the seminar scenario of demo/seminar, built through the REST API as
# demo, so it is real data behind real features. The script skips what is already there, so on
# every start but the first it only looks. A failure is reported and does not stop the stack.
run_with_spinner "python3 scripts/dev-sample-data.py > dev-sample-data.log 2>&1" "Loading demo's sample data (the first start compiles and builds it)" 11 || true

# 15. Final UI Screen transition
render_final_dashboard

# 16. Open frontend in browser
if command -v open >/dev/null 2>&1; then
    open http://localhost:5173
elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open http://localhost:5173 &>/dev/null &
elif command -v start >/dev/null 2>&1; then
    start http://localhost:5173
fi
