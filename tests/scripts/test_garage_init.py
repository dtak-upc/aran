"""
aran-lake/docker/garage/init.sh imports the operator's S3 key pair without printing its secret.

``garage key import`` echoes the key it imported, secret included. The init job's output is
what ``docker compose up`` shows in the foreground and what ``docker compose logs`` keeps, so
the secret must not reach it. The real script runs here against a stand-in for the garage
binary that answers the calls it makes and prints what the real one prints on import.
"""
from __future__ import annotations

import json
import stat
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "aran-lake" / "docker" / "garage" / "init.sh"
GARAGE_CMD = "/garage -c /etc/garage.toml"

ACCESS_KEY = "GK0123456789abcdef01234567"
SECRET_KEY = "5ec7e7" * 10 + "abcd"

_FAKE_GARAGE = """#!{python}
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_GARAGE_LOG"], "a") as log:
    log.write(json.dumps(args) + "\\n")
if args[:2] == ["node", "id"]:
    print("abc123@127.0.0.1:3901")
elif args[:2] in (["key", "info"], ["bucket", "info"]):
    sys.exit(1)
elif args[:2] == ["key", "import"]:
    print("Key name: Imported key")
    print("Key ID: " + args[3])
    print("Secret key: " + args[4])
"""


def _run(tmp_path: Path, env_extra: dict[str, str]) -> tuple[subprocess.CompletedProcess[str], list]:
    fake = tmp_path / "garage"
    fake.write_text(_FAKE_GARAGE.format(python=sys.executable))
    fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
    text = SCRIPT.read_text()
    assert GARAGE_CMD in text, "init.sh no longer calls garage the way this test expects"
    script = tmp_path / "init.sh"
    script.write_text(text.replace(GARAGE_CMD, str(fake)))
    log = tmp_path / "calls.jsonl"
    result = subprocess.run(
        ["sh", str(script)],
        env={"PATH": "/usr/bin:/bin", "FAKE_GARAGE_LOG": str(log), **env_extra},
        capture_output=True, text=True, timeout=30,
    )
    calls = [json.loads(line) for line in log.read_text().splitlines()]
    return result, calls


def test_imports_the_configured_pair_without_printing_its_secret(tmp_path: Path) -> None:
    result, calls = _run(tmp_path, {
        "ARAN_LAKE_S3_ACCESS_KEY": ACCESS_KEY,
        "ARAN_LAKE_S3_SECRET_KEY": SECRET_KEY,
    })

    assert result.returncode == 0, result.stderr
    assert ["key", "import", "--yes", ACCESS_KEY, SECRET_KEY] in calls
    assert ["bucket", "allow", "--read", "--write", "--owner", "aran-lake", "--key", ACCESS_KEY] in calls
    assert SECRET_KEY not in result.stdout
    assert SECRET_KEY not in result.stderr


def test_defaults_to_the_fixed_development_pair(tmp_path: Path) -> None:
    result, calls = _run(tmp_path, {})

    assert result.returncode == 0, result.stderr
    assert ["key", "import", "--yes", "GK" + "0" * 24, "0" * 64] in calls
