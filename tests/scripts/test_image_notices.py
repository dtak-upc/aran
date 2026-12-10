"""
Each published image carries, in /licenses, the project's LICENSE and NOTICE and the notices of
the third-party software it redistributes.

The licences of those components (Apache-2.0's NOTICE clause, MIT's and BSD's copyright notice)
ask that whoever passes the software on passes the notices with it, and the images are what the
project passes on. A Dockerfile edit that drops one of these lines still builds a working image,
so nothing else would notice. Read as text, so no Docker is needed.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

DOCKERFILES = {
    "product": REPO / "Dockerfile",
    "lake": REPO / "aran-lake" / "Dockerfile",
    "freyja": REPO / "freyja" / "Dockerfile",
}


def _runtime_stage(dockerfile: Path) -> str:
    """The text of the last stage: the one the published image is."""
    text = dockerfile.read_text(encoding="utf-8")
    starts = [m.start() for m in re.finditer(r"^FROM\s", text, flags=re.MULTILINE)]
    assert starts, f"{dockerfile} has no FROM line"
    return text[starts[-1]:]


@pytest.mark.parametrize("image", sorted(DOCKERFILES))
def test_the_image_carries_the_project_licence_and_notice(image: str) -> None:
    stage = _runtime_stage(DOCKERFILES[image])
    assert re.search(r"^COPY\s+(--from=\S+\s+)?LICENSE\s+NOTICE\s+/licenses/\s*$", stage, re.MULTILINE), (
        f"the {image} image's runtime stage does not copy LICENSE and NOTICE to /licenses/"
    )


@pytest.mark.parametrize("image", sorted(DOCKERFILES))
def test_the_image_carries_its_third_party_notices(image: str) -> None:
    stage = _runtime_stage(DOCKERFILES[image])
    assert re.search(r"^COPY\s+--from=builder\s+\S*THIRD-PARTY-NOTICES\.txt\s+/licenses/\s*$", stage, re.MULTILINE), (
        f"the {image} image's runtime stage does not copy its third-party notices to /licenses/"
    )


def test_the_product_image_carries_the_web_bundle_notices() -> None:
    stage = _runtime_stage(DOCKERFILES["product"])
    assert re.search(r"^COPY\s+--from=frontend\s+/web/licenses/\s+/licenses/\s*$", stage, re.MULTILINE), (
        "the product image's runtime stage does not copy the web bundle's notices to /licenses/"
    )
