"""
GET /health: no credentials, 200 while the catalog database answers, 503 when
it does not, so a probe that only reads the status code sees the outage.
"""
from __future__ import annotations

import pytest

from aran_lake.api import health as health_module


def test_health_is_200_without_credentials_when_the_database_answers(http_client) -> None:
    resp = http_client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["database"] == "ok"
    assert body["version"]


def test_health_is_503_when_the_database_check_fails(
    http_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _no_database():
        raise ConnectionRefusedError("catalog database is down")

    monkeypatch.setattr(health_module, "get_session_factory", _no_database)

    resp = http_client.get("/health")
    assert resp.status_code == 503
    body = resp.json()
    assert body["status"] == "degraded"
    assert body["database"] == "error: ConnectionRefusedError"
    assert body["version"]
