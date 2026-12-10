"""
The correlation id of the request being served.

Aran sends ``X-Correlation-ID`` on every call: the id of the user request, or of the job a request
started. freyja binds it for the request's lifetime so every log line it writes while serving that
request names it, and the profile endpoint forwards it on its lake reads beside ``X-Actor-Id`` — one
id then threads Aran's, freyja's and the lake's logs.

freyja logs through the standard library with no formatter of its own, so the id is written into
the message itself (``… [correlation_id=<id>]``) as well as onto the record as ``correlation_id``.
The server's own traceback for an unhandled exception is logged after the middleware has unbound
the id, so the middleware logs the exception itself first, with the id.
"""
from __future__ import annotations

import contextvars
import logging
from collections.abc import Callable
from typing import Any

from freyja.trace import HEADER, normalize

_HEADER_KEY = HEADER.lower().encode("latin-1")

logger = logging.getLogger(__name__)

_current: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "freyja_correlation_id", default=None,
)


def current() -> str | None:
    """The id bound for the request being served, or None outside one or when none was sent."""
    return _current.get()


class CorrelationIdMiddleware:
    """Binds the request's ``X-Correlation-ID`` for its lifetime, and unbinds it after."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        raw = next(
            (value.decode("latin-1") for name, value in scope["headers"] if name == _HEADER_KEY),
            None,
        )
        correlation_id = normalize(raw)
        token = _current.set(correlation_id)
        try:
            await self.app(scope, receive, send)
        except Exception:
            if correlation_id is not None:
                logger.exception("unhandled exception")
            raise
        finally:
            _current.reset(token)


def install_log_record_factory() -> Callable[[], None]:
    """Stamp every log record created from now on with the bound id; returns the undo.

    The factory wraps the one already installed rather than replacing it, and the undo puts that
    one back only while this one is still current, so it never drops a factory installed later.
    """
    previous = logging.getLogRecordFactory()

    def factory(*args: Any, **kwargs: Any) -> logging.LogRecord:
        record = previous(*args, **kwargs)
        correlation_id = _current.get()
        record.correlation_id = correlation_id
        if correlation_id is not None:
            suffix = f" [correlation_id={correlation_id}]"
            # getMessage %-formats msg when the record has args: a % in the id is not a placeholder.
            record.msg = str(record.msg) + (suffix.replace("%", "%%") if record.args else suffix)
        return record

    logging.setLogRecordFactory(factory)

    def uninstall() -> None:
        if logging.getLogRecordFactory() is factory:
            logging.setLogRecordFactory(previous)

    return uninstall
