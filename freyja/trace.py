"""
The ``X-Correlation-ID`` header: its name, and which values of it freyja accepts.

The API binds the id a request carried and the lake executor sends it on, so both read it from
here; the API imports the executors, and an executor importing the API would invert that.
"""
from __future__ import annotations

HEADER = "X-Correlation-ID"

# The lake cuts at the same length. Aran forwards the id its caller chose, unbounded.
MAX_LENGTH = 128


def normalize(raw: str | None) -> str | None:
    """A header value as bound: trimmed and cut to ``MAX_LENGTH``; blank is no id.

    So is a value that is not printable ASCII: the profile endpoint forwards the id as a lake
    header, and httpx refuses to encode anything else, which failed the whole profile.
    """
    if raw is None:
        return None
    value = raw.strip()[:MAX_LENGTH]
    if not value.isascii() or not value.isprintable():
        return None
    return value or None
