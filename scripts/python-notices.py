"""
Writes a Python image's third-party notices: python-notices.py <pip-licenses JSON>.

Run it with the interpreter of the environment the JSON describes. pip-licenses reads licence
texts only through the License-File lines of a package's metadata, relative to its dist-info
directory, so a wheel that omits those lines (duckdb, pandas, scipy) or writes them relative to
the parent directory (pyarrow) came out as UNKNOWN although the files are installed. For those
this reads the LICENSE, LICENCE, COPYING and NOTICE files the installed dist-info holds.
"""
from __future__ import annotations

import importlib.metadata
import json
import sys

TEXT_PREFIXES = ("LICENSE", "LICENCE", "COPYING", "NOTICE")
RULE = "-" * 80


def _dist_info_texts(name: str) -> list[str]:
    try:
        files = importlib.metadata.distribution(name).files or []
    except importlib.metadata.PackageNotFoundError:
        return []
    return [
        f.locate().read_text(encoding="utf-8", errors="replace")
        for f in sorted(files, key=str)
        if f.parts[0].endswith(".dist-info") and f.name.upper().startswith(TEXT_PREFIXES)
    ]


def _texts(entry: dict) -> list[str]:
    found = entry.get("LicenseTexts")
    if isinstance(found, list) and found:
        return found
    return _dist_info_texts(entry["Name"])


def main(path: str) -> None:
    with open(path, encoding="utf-8") as report:
        entries = json.load(report)
    out = sys.stdout
    for entry in sorted(entries, key=lambda e: e["Name"].lower()):
        out.write(f"{entry['Name']} {entry['Version']}\nLicense: {entry['License']}\nURL: {entry['URL']}\n\n")
        texts = _texts(entry)
        if not texts:
            out.write(f"No licence text ships with this package; its licence is at {entry['URL']}\n\n")
        for text in texts:
            out.write(text.rstrip("\n") + "\n\n")
        out.write(RULE + "\n\n")


if __name__ == "__main__":
    main(sys.argv[1])
