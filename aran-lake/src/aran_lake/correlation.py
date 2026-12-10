"""
Request correlation.

Aran sends ``X-Correlation-ID`` on every lake call — the id of the user
request, or of the background job a request started — and freyja forwards
the same id on the reads it makes for Aran. Binding it into structlog's
context for the request puts ``correlation_id`` on every lake log line that
request causes, so one id threads Aran's, freyja's and the lake's logs.

The value is the caller's to choose (Aran passes on what its own client
sent), so it is cut to ``MAX_LENGTH`` and a blank one binds nothing. It is
never used for anything but logs. An import job runs later, in the worker,
outside the request, and does not carry it.

The catch-all 500 handler runs outside every added middleware, after this one
has unbound the id, so it reads the header itself. uvicorn's own access and
traceback lines are the server's, not structlog's, and carry no id.
"""
from __future__ import annotations

from typing import Any

import structlog

HEADER = "X-Correlation-ID"
MAX_LENGTH = 128

_HEADER_KEY = HEADER.lower().encode("latin-1")


def normalize(raw: str | None) -> str | None:
    """A header value as bound: trimmed and cut to ``MAX_LENGTH``; blank is no id."""
    if raw is None:
        return None
    return raw.strip()[:MAX_LENGTH] or None


class CorrelationIdMiddleware:
    """Binds the request's correlation id for its lifetime and unbinds it after."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        correlation_id = normalize(next(
            (value.decode("latin-1") for name, value in scope["headers"] if name == _HEADER_KEY),
            None,
        ))
        if correlation_id is None:
            await self.app(scope, receive, send)
            return
        with structlog.contextvars.bound_contextvars(correlation_id=correlation_id):
            await self.app(scope, receive, send)
