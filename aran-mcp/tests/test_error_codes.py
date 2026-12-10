"""Every error code the MCP server names is one the server's register lists.

The register (``aran-core/src/main/resources/aran/error-codes.json``) is the server's own
list, checked against what the server sends. A code named here and missing there is a branch
that can never be taken, or documentation of an answer that no longer exists.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1]
REGISTER = PACKAGE.parent / "aran-core" / "src" / "main" / "resources" / "aran" / "error-codes.json"

# A code is named quoted or in backticks: ``INVALID_OQL``, `INVALID_OQL`, "INVALID_OQL". A bare
# upper-case name is Python's (TYPE_CHECKING), so it is not read as one.
QUOTED_CODE = re.compile(r"""[`"']([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)[`"']""")
DEFINED_HERE = re.compile(r"^\s*([A-Z][A-Z0-9_]*)\s*(?::[^=]*)?=", re.MULTILINE)


def named_codes() -> dict[str, str]:
    files = [*sorted((PACKAGE / "aran_mcp").rglob("*.py")), PACKAGE / "README.md"]
    texts = {path: path.read_text(encoding="utf-8") for path in files}
    # The package's own constants and the environment variables it reads share the shape.
    own = {name for text in texts.values() for name in DEFINED_HERE.findall(text)}
    named: dict[str, str] = {}
    for path, text in texts.items():
        for code in QUOTED_CODE.findall(text):
            if code not in own and not code.startswith("ARAN_"):
                named.setdefault(code, str(path.relative_to(PACKAGE)))
    return named


def test_every_named_code_is_registered() -> None:
    registered = {
        entry["code"] for entry in json.loads(REGISTER.read_text(encoding="utf-8"))["codes"]
    }
    unknown = {code: where for code, where in named_codes().items() if code not in registered}
    assert unknown == {}


def test_the_register_the_package_ships_is_the_servers() -> None:
    """The remedies an agent reads come from a copy inside the package, since an installed
    package cannot read the server's source tree. A stale copy gives old advice in silence."""
    shipped = PACKAGE / "aran_mcp" / "error-codes.json"
    assert shipped.is_file(), f"copy {REGISTER} to {shipped}"
    assert shipped.read_bytes() == REGISTER.read_bytes(), f"copy {REGISTER} to {shipped} again"
