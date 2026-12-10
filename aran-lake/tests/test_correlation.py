"""
X-Correlation-ID: the id Aran (and freyja, forwarding it) sends on every call
lands on each lake log line of that request, cut to a bounded length, and on
nothing when absent or blank.
"""
from __future__ import annotations

import json
from uuid import uuid4

import pytest

from aran_lake.correlation import MAX_LENGTH, normalize
from tests.conftest import auth_headers


@pytest.mark.parametrize(("raw", "bound"), [
    (None, None),
    ("", None),
    ("   ", None),
    ("  corr-1 ", "corr-1"),
    ("x" * (MAX_LENGTH + 50), "x" * MAX_LENGTH),
])
def test_normalize_trims_bounds_and_drops_blank(raw, bound) -> None:
    assert normalize(raw) == bound


def _not_found_lines(http_client, tenant_id, capsys, headers) -> list[dict]:
    """Complete an upload that does not exist: a 404 that logs one warning line."""
    capsys.readouterr()
    resp = http_client.post(
        f"/api/snapshots/uploads/{uuid4()}/complete",
        json={"content_hash": "a" * 64, "actual_size_bytes": 1},
        headers={**auth_headers(tenant_id), **headers},
    )
    assert resp.status_code == 404
    return [
        json.loads(line) for line in capsys.readouterr().out.splitlines()
        if line.startswith("{") and "upload not found" in line
    ]


def test_a_request_s_log_lines_carry_its_correlation_id(http_client, tenant_id, capsys) -> None:
    long_id = "c" * (MAX_LENGTH + 10)

    traced = _not_found_lines(http_client, tenant_id, capsys, {"X-Correlation-ID": "corr-lake"})
    bounded = _not_found_lines(http_client, tenant_id, capsys, {"X-Correlation-ID": long_id})
    untraced = _not_found_lines(http_client, tenant_id, capsys, {})
    blank = _not_found_lines(http_client, tenant_id, capsys, {"X-Correlation-ID": "  "})

    assert [line["correlation_id"] for line in traced] == ["corr-lake"]
    assert [line["correlation_id"] for line in bounded] == ["c" * MAX_LENGTH]
    # Nothing bound by an earlier request survives into the next one.
    assert untraced
    assert all("correlation_id" not in line for line in untraced)
    assert blank
    assert all("correlation_id" not in line for line in blank)


def test_the_unhandled_exception_line_carries_the_correlation_id(test_settings, capsys) -> None:
    """The catch-all handler runs outside the middleware, after it has unbound the id; the line
    that logs a request's 500 still names it."""
    from fastapi.testclient import TestClient

    from aran_lake.main import create_app

    app = create_app(test_settings)

    @app.get("/boom")
    async def boom() -> None:
        raise RuntimeError("boom")

    client = TestClient(app, raise_server_exceptions=False)
    capsys.readouterr()
    traced = client.get("/boom", headers={"X-Correlation-ID": " corr-500 "})
    untraced = client.get("/boom")

    assert traced.status_code == untraced.status_code == 500
    lines = [
        json.loads(line) for line in capsys.readouterr().out.splitlines()
        if line.startswith("{") and "unhandled exception" in line
    ]
    assert [line.get("correlation_id") for line in lines] == ["corr-500", None]
