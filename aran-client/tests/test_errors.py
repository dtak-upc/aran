"""Every failure a public call raises is an ``AranError`` a caller can branch on.

``error_code`` and ``status_code`` are on every one of them, so a handler reads them without
asking which subclass it caught: ``None`` says the failure has no server code or no HTTP status.
"""

from __future__ import annotations

import json
import socket

import pytest

import aran_client as aran
from aran_client.errors import AranConfigurationError, AranError, AranJobError

TOKEN = "aran_pat_abcdef123456"


def _job(job_id: str, status: str, **extra) -> dict:
    """JobDtos.JobDto as GET /api/jobs/{id} answers it."""
    body = {"id": job_id, "status": status, "errorCode": None, "errorMessage": None, **extra}
    return {"status": 200, "payload": json.dumps(body).encode(),
            "headers": {"Content-Type": "application/json"}}


def test_a_failed_job_raises_with_the_jobs_own_code(server):
    server.reply_with(lambda path, body: _job("job-1", "FAILED", errorCode="PROFILING_FAILED",
                                              errorMessage="The profiling service is down."))

    with pytest.raises(AranJobError) as caught:
        aran.wait_for_job(aran.Connection(server.base_url, TOKEN), "job-1", poll_interval=0)

    error = caught.value
    assert error.error_code == "PROFILING_FAILED"
    assert error.job_id == "job-1"
    assert error.status_code is None
    assert "job job-1 did not succeed: The profiling service is down." in str(error)


def test_a_cancelled_job_raises_without_a_code(server):
    server.reply_with(lambda path, body: _job("job-1", "CANCELLED"))

    with pytest.raises(AranJobError) as caught:
        aran.wait_for_job(aran.Connection(server.base_url, TOKEN), "job-1", poll_interval=0)

    assert caught.value.error_code is None


def test_an_unreachable_server_is_an_aran_error_with_no_code_and_no_status():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        closed_port = probe.getsockname()[1]

    with pytest.raises(AranError) as caught:
        aran.Connection(f"http://127.0.0.1:{closed_port}", TOKEN).get_json("/api/projects")

    assert caught.value.error_code is None
    assert caught.value.status_code is None


def test_a_configuration_error_has_no_code_and_no_status():
    with pytest.raises(AranConfigurationError) as caught:
        aran.Connection("", TOKEN)

    assert caught.value.error_code is None
    assert caught.value.status_code is None
