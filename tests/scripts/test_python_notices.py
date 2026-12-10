"""
scripts/python-notices.py writes a Python image's third-party notices from pip-licenses' JSON.

pip-licenses finds a licence text only through the ``License-File`` lines of a package's
metadata, read relative to the dist-info directory. Wheels that omit those lines (duckdb, pandas,
scipy, rapidfuzz) or write them relative to its parent (pyarrow's ``../LICENSE.txt`` and
``../NOTICE.txt``) came out as UNKNOWN, although the files sit in the dist-info, so the image
shipped those packages without their copyright notice or their Apache NOTICE.

The script runs on fake installed distributions under a scratch directory on PYTHONPATH.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "scripts" / "python-notices.py"


def _distribution(site: Path, name: str, version: str, files: dict[str, str]) -> None:
    info = site / f"{name}-{version}.dist-info"
    info.mkdir(parents=True)
    (info / "METADATA").write_text(f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n")
    for relative, text in files.items():
        path = info / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    record = [f"{info.name}/{relative},," for relative in ["METADATA", *files]]
    (info / "RECORD").write_text("\n".join(record) + "\n")


def _run(tmp_path: Path, entries: list[dict]) -> str:
    report = tmp_path / "licenses.json"
    report.write_text(json.dumps(entries))
    env = {**os.environ, "PYTHONPATH": str(tmp_path / "site")}
    done = subprocess.run(
        [sys.executable, str(SCRIPT), str(report)], env=env, capture_output=True, text=True, check=True
    )
    return done.stdout


def _entry(name: str, version: str, files="UNKNOWN", texts="UNKNOWN") -> dict:
    return {
        "Name": name, "Version": version, "License": "MIT License", "URL": f"https://example.org/{name}",
        "LicenseFiles": files, "LicenseTexts": texts, "NoticeFiles": "UNKNOWN", "NoticeText": "UNKNOWN",
    }


def test_texts_pip_licenses_missed_are_read_from_the_dist_info(tmp_path: Path) -> None:
    site = tmp_path / "site"
    _distribution(site, "nolines", "1.0", {"licenses/LICENSE": "Copyright nolines authors\n"})
    _distribution(site, "parentpaths", "2.0", {"LICENSE.txt": "parentpaths licence\n", "NOTICE.txt": "parentpaths NOTICE\n"})

    out = _run(tmp_path, [
        _entry("nolines", "1.0"),
        _entry("parentpaths", "2.0", files=["../LICENSE.txt", "../NOTICE.txt"]),
    ])

    assert "Copyright nolines authors" in out
    assert "parentpaths licence" in out
    assert "parentpaths NOTICE" in out
    assert "UNKNOWN" not in out


def test_texts_pip_licenses_found_are_kept(tmp_path: Path) -> None:
    out = _run(tmp_path, [_entry("found", "3.0", files=["LICENSE"], texts=["found licence text"])])

    assert "found licence text" in out
    assert "found 3.0" in out
    assert "MIT License" in out
    assert "https://example.org/found" in out


def test_a_package_with_no_text_anywhere_says_so(tmp_path: Path) -> None:
    _distribution(tmp_path / "site", "bare", "4.0", {})

    out = _run(tmp_path, [_entry("bare", "4.0")])

    assert "No licence text ships with this package; its licence is at https://example.org/bare" in out
