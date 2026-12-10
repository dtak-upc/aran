"""Which X-Correlation-ID values freyja binds, and so forwards to the lake."""
from freyja import trace


def test_an_id_that_is_not_printable_ascii_is_no_id():
    assert trace.normalize("  corr-1  ") == "corr-1"
    assert trace.normalize("café") is None
    assert trace.normalize("corr\x00-1") is None
