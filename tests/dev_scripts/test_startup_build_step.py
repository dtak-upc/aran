"""
startup.sh builds everything bootRun runs before it starts the backend's health deadline.

The backend gets 120 seconds to answer its health check. On a clean machine a compile with its
dependency downloads takes longer, so the build is its own step with no deadline. It must cover
bootRun's whole classpath: ``:aran-application:classes`` alone left the persistence adapter and
every operator (runtime-only dependencies of aran-application) to compile inside the deadline.
These tests do not run Gradle or Docker: they read the script, and draw the progress box.
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
STARTUP = REPO / "scripts" / "startup.sh"
APP_BUILD = REPO / "aran-application" / "build.gradle"
SCRIPTS_LIB = REPO / "scripts" / "_lib.sh"


def _commands() -> list[str]:
    return [
        line
        for line in STARTUP.read_text().splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]


def _build_step() -> tuple[int, str]:
    for i, line in enumerate(_commands()):
        if re.match(r"\s*run_with_spinner\s+\"\./gradlew\b", line):
            return i, line
    raise AssertionError("startup.sh has no Gradle build step run through run_with_spinner")


def test_build_step_runs_before_bootrun() -> None:
    build_at, _ = _build_step()
    boot_at = next(i for i, c in enumerate(_commands()) if ":aran-application:bootRun" in c)
    assert build_at < boot_at


def test_build_step_covers_the_runtime_classpath_and_bootruns_own_dependencies() -> None:
    _, build = _build_step()
    # bootJar depends on the whole runtime classpath, runtime-only project dependencies included.
    assert ":aran-application:bootJar" in build
    block = re.search(r"tasks\.named\('bootRun'\)\s*\{(.*?)\n\}", APP_BUILD.read_text(), re.S)
    assert block, "aran-application/build.gradle no longer configures bootRun the way this reads it"
    extra = re.findall(r"dependsOn\s+'([^']+)'", block.group(1))
    assert extra, "bootRun's extra dependencies were not found"
    for task in extra:
        assert task in build, f"the build step does not run {task}, which bootRun depends on"


def test_infra_start_waits_for_health() -> None:
    assert any(re.search(r"docker compose up -d --wait\b", c) for c in _commands())


def _box_lines(steps: int) -> int:
    script = (
        f'source "{SCRIPTS_LIB}"; TUI_MODE=1; TUI_HEADER=X; TUI_HIGHLIGHT=1; '
        'STEP_DESC=(""); STEP_STATUS=(""); STEP_ELAPSED=(""); '
        f'for i in $(seq {steps}); do STEP_DESC+=("s$i"); STEP_STATUS+=(pending); '
        'STEP_ELAPSED+=(""); done; render_box 0 0 ""'
    )
    out = subprocess.run(["bash", "-c", script], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return len(out.stdout.splitlines())


def test_progress_box_grows_a_row_per_step_beyond_eight() -> None:
    # The build step made startup.sh's ninth step; a fixed eight-row box dropped it from view.
    assert _box_lines(3) == 12
    assert _box_lines(9) == 13
