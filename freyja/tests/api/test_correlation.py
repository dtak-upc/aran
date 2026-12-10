"""The correlation id freyja binds per request: on its own log lines, on the line for a request that
failed unhandled, and stamped through whatever record factory the process already had."""
import asyncio
import logging

from fastapi import FastAPI
from fastapi.testclient import TestClient
from freyja.api import correlation

_log = logging.getLogger("freyja.tests.correlation")


def _app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(correlation.CorrelationIdMiddleware)

    @app.get("/log")
    def log_one() -> None:
        _log.warning("read %s", "snapshot")

    @app.get("/boom")
    def boom() -> None:
        raise RuntimeError("boom")

    return app


def test_an_unhandled_exception_is_logged_with_the_id_before_the_server_s_traceback(caplog):
    uninstall = correlation.install_log_record_factory()
    try:
        client = TestClient(_app(), raise_server_exceptions=False)
        with caplog.at_level(logging.ERROR, logger=correlation.__name__):
            traced = client.get("/boom", headers={"X-Correlation-ID": "corr-500"})
            untraced = client.get("/boom")
    finally:
        uninstall()

    assert traced.status_code == untraced.status_code == 500
    lines = [r for r in caplog.records if r.name == correlation.__name__]
    # One line, the traced request's: without an id it would only repeat the server's traceback.
    assert [r.correlation_id for r in lines] == ["corr-500"]
    assert lines[0].getMessage() == "unhandled exception [correlation_id=corr-500]"
    assert lines[0].exc_info is not None


def test_the_id_is_unbound_when_the_request_ends():
    """Driven in one task: a server runs each request in a task of its own, so a request served
    after this one would not see an id the middleware failed to unbind."""
    seen: list = []

    async def app(scope, receive, send) -> None:
        seen.append(correlation.current())

    async def serve() -> str | None:
        scope = {"type": "http", "headers": [(b"x-correlation-id", b"corr-1")]}
        await correlation.CorrelationIdMiddleware(app)(scope, None, None)
        return correlation.current()

    assert asyncio.run(serve()) is None
    assert seen == ["corr-1"]


def test_the_factory_chains_the_one_installed_before_it_and_restores_it(caplog):
    original = logging.getLogRecordFactory()

    def earlier(*args, **kwargs):
        record = original(*args, **kwargs)
        record.earlier = True
        return record

    logging.setLogRecordFactory(earlier)
    try:
        uninstall = correlation.install_log_record_factory()
        with caplog.at_level(logging.WARNING, logger=_log.name):
            # A % in the id is text, not a placeholder for the record's args.
            TestClient(_app()).get("/log", headers={"X-Correlation-ID": "50%s"})
        uninstall()
        assert logging.getLogRecordFactory() is earlier
    finally:
        logging.setLogRecordFactory(original)

    [line] = [r for r in caplog.records if r.name == _log.name]
    assert line.earlier is True
    assert line.correlation_id == "50%s"
    assert line.getMessage() == "read snapshot [correlation_id=50%s]"
