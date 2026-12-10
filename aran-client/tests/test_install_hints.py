"""A missing optional dependency is reported with an install command that works today."""

from __future__ import annotations

from pathlib import Path

import pytest

from aran_client import _result, _widget

_ROOT = Path(__file__).resolve().parent.parent


@pytest.mark.parametrize(
    ("hint", "extra"),
    [
        (_result._MISSING_PANDAS, "pandas"),
        (_result._MISSING_POLARS, "polars"),
        (_widget._IMPORT_HINT, "notebook"),
    ],
)
def test_the_hint_gives_the_readmes_install_command(hint, extra):
    # The package is not on PyPI: the editable install from a checkout is the one that works.
    assert f'pip install -e "aran-client[{extra}]"' in hint
    assert 'pip install -e "aran-client[' in (_ROOT / "README.md").read_text(encoding="utf-8")
    assert f"\n{extra} = [" in (_ROOT / "pyproject.toml").read_text(encoding="utf-8")
