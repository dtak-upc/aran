"""
scripts/install.sh installs nothing nobody agreed to.

It used to run ``brew install uv`` (or a ``curl | sh`` installer) and ``brew install node``
unasked. It now asks, and a stdin that is not a terminal answers no, so it only reports the
command to run. Its zsh completion line is guarded, because ``compdef`` exists only after
``compinit``, and a second run must not add it twice.

The real script runs on a copy whose global-symlink directory points into a scratch directory,
with a PATH that has no uv, node, java or docker and a ``brew`` that only records its calls.
"""
from __future__ import annotations

import shutil
import stat
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPTS = REPO / "scripts"
TOOLS = ["bash", "basename", "dirname", "uname", "grep", "chmod", "ln", "cat", "cut", "head"]


def _setup(tmp_path: Path) -> tuple[Path, dict[str, str], Path]:
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    (root / "aran").write_text("#!/bin/sh\n")
    links = tmp_path / "usr-local-bin"
    links.mkdir()
    text = (SCRIPTS / "install.sh").read_text()
    assert "/usr/local/bin" in text
    (root / "scripts" / "install.sh").write_text(text.replace("/usr/local/bin", str(links)))
    shutil.copy(SCRIPTS / "_lib.sh", root / "scripts" / "_lib.sh")

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for tool in TOOLS:
        found = shutil.which(tool)
        assert found, tool
        (bin_dir / tool).symlink_to(found)
    brew_log = tmp_path / "brew.log"
    brew = bin_dir / "brew"
    brew.write_text(f'#!/bin/sh\necho "$*" >> {brew_log}\n')
    brew.chmod(brew.stat().st_mode | stat.S_IXUSR)

    home = tmp_path / "home"
    home.mkdir()
    env = {"PATH": str(bin_dir), "HOME": str(home), "SHELL": "/bin/zsh", "TERM": "dumb"}
    return root, env, brew_log


def _run(root: Path, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(root / "scripts" / "install.sh")],
        env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60,
    )


def test_closed_stdin_installs_nothing_and_prints_the_commands(tmp_path: Path) -> None:
    root, env, brew_log = _setup(tmp_path)

    result = _run(root, env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert not brew_log.exists(), f"brew was called: {brew_log.read_text()}"
    assert "brew install uv" in result.stdout
    assert "brew install node" in result.stdout


def test_zsh_completion_line_is_guarded_and_added_once(tmp_path: Path) -> None:
    root, env, _ = _setup(tmp_path)

    for _ in range(2):
        assert _run(root, env).returncode == 0

    zshrc = (Path(env["HOME"]) / ".zshrc").read_text().splitlines()
    compdef = [line for line in zshrc if "compdef" in line]
    assert len(compdef) == 1, compdef
    assert compdef[0].startswith("(( $+functions[compdef] )) && compdef ")


def _bash_on(tmp_path: Path, system: str) -> tuple[Path, dict[str, str]]:
    """A bash user on ``system`` whose global-symlink directory is out of reach."""
    root, env, _ = _setup(tmp_path)
    (tmp_path / "usr-local-bin").rmdir()
    uname = tmp_path / "bin" / "uname"
    uname.unlink()
    uname.write_text(f"#!/bin/sh\necho {system}\n")
    uname.chmod(uname.stat().st_mode | stat.S_IXUSR)
    env["SHELL"] = "/bin/bash"
    return root, env


def _aliases(path: Path) -> list[str]:
    return [line for line in path.read_text().splitlines() if line.startswith("alias aran=")]


def test_bash_on_linux_never_creates_bash_profile(tmp_path: Path) -> None:
    # A bash login shell that finds ~/.bash_profile stops reading ~/.profile, so creating one
    # would silently drop the PATH additions a Linux user keeps there.
    root, env = _bash_on(tmp_path, "Linux")
    home = Path(env["HOME"])

    for _ in range(2):
        result = _run(root, env)
        assert result.returncode == 0, result.stdout + result.stderr

    assert not (home / ".bash_profile").exists()
    assert len(_aliases(home / ".bashrc")) == 1


def test_bash_with_an_existing_bash_profile_gets_the_alias_there(tmp_path: Path) -> None:
    root, env = _bash_on(tmp_path, "Linux")
    home = Path(env["HOME"])
    (home / ".bash_profile").write_text(". ~/.profile\n")

    for _ in range(2):
        assert _run(root, env).returncode == 0

    assert len(_aliases(home / ".bash_profile")) == 1
    assert not (home / ".bashrc").exists()


def test_bash_on_macos_uses_bash_profile(tmp_path: Path) -> None:
    root, env = _bash_on(tmp_path, "Darwin")

    assert _run(root, env).returncode == 0

    assert len(_aliases(Path(env["HOME"]) / ".bash_profile")) == 1
