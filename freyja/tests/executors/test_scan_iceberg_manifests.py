"""
An Iceberg table whose manifests cannot be read fails the profiling request,
and the sidecar carries on.

If this file's run stops with the process killed (pytest reports nothing,
the shell sees exit status 134, "terminate called after throwing an instance
of 'duckdb::Exception'"), look here first: on DuckDB 1.5.5 and 1.5.6,
``iceberg_scan`` aborts the whole process when it cannot read a manifest
while its view binds, so a regression in the check that runs first kills
pytest itself. Each test reads a healthy table afterwards in the same
process, which is the assertion that it survived.

The table is the Iceberg product fixture of the Python client, served over
loopback HTTP with its ``file:///iceberg_product`` locations rewritten to the
server, as the Java side's ``IcebergFixtureServer`` does.
"""
from __future__ import annotations

import http.server
import shutil
import threading
import zlib
from pathlib import Path

import duckdb
import pytest
from freyja.executors.scan import ScanQueryError, ScanQueryExecutor

_FIXTURE = Path(__file__).resolve().parents[3] / "aran-client" / "tests" / "fixtures" / "iceberg_product"
_FIXTURE_BASE = "file:///iceberg_product"
_SETUP = ["INSTALL httpfs", "LOAD httpfs", "INSTALL iceberg", "LOAD iceberg"]


def _iceberg_loads() -> bool:
    con = duckdb.connect()
    try:
        for statement in _SETUP:
            con.execute(statement)
        return True
    except Exception:
        return False
    finally:
        con.close()


pytestmark = pytest.mark.skipif(
    not _iceberg_loads(), reason="DuckDB's httpfs/iceberg extensions are not installable here"
)


def _read_long(b: bytes, pos: list[int]) -> int:
    n = shift = 0
    while True:
        c = b[pos[0]]
        pos[0] += 1
        n |= (c & 0x7F) << shift
        shift += 7
        if not c & 0x80:
            return (n >> 1) ^ -(n & 1)


def _write_long(out: bytearray, value: int) -> None:
    n = ((value << 1) ^ (value >> 63)) & ((1 << 64) - 1)
    while n & ~0x7F:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    out.append(n)


def _rewrite_avro(avro: bytes, old: str, new: str) -> bytes:
    """Replace a string of equal length inside every deflated block, so each length prefix holds."""
    pos = [4]
    while (entries := _read_long(avro, pos)) != 0:
        if entries < 0:
            entries = -entries
            _read_long(avro, pos)
        for _ in range(2 * entries):
            length = _read_long(avro, pos)
            pos[0] += length
    sync = avro[pos[0]:pos[0] + 16]
    pos[0] += 16
    out = bytearray(avro[:pos[0]])
    while pos[0] < len(avro):
        count = _read_long(avro, pos)
        size = _read_long(avro, pos)
        block = zlib.decompress(avro[pos[0]:pos[0] + size], -15).replace(old.encode(), new.encode())
        pos[0] += size + 16
        packer = zlib.compressobj(6, zlib.DEFLATED, -15)
        deflated = packer.compress(block) + packer.flush()
        _write_long(out, count)
        _write_long(out, len(deflated))
        out += deflated + sync
    return bytes(out)


class _Table:
    """The fixture under ``root``, served on loopback; ``missing`` names files that answer 404."""

    def __init__(self, root: Path, missing: set[str]) -> None:
        handler = _handler(root, missing)
        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.base = f"http://127.0.0.1:{self._server.server_address[1]}/"
        if len(self.base) != len(_FIXTURE_BASE):
            self._server.server_close()
            pytest.skip("the rewrite needs a five-digit port")
        (root / "metadata").mkdir(parents=True)
        (root / "metadata" / "v1.metadata.json").write_text(
            (_FIXTURE / "metadata" / "v1.metadata.json").read_text().replace(_FIXTURE_BASE, self.base)
        )
        for avro in (_FIXTURE / "metadata").glob("*.avro"):
            (root / "metadata" / avro.name).write_bytes(
                _rewrite_avro(avro.read_bytes(), _FIXTURE_BASE, self.base)
            )
        shutil.copytree(_FIXTURE / "data", root / "data")
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    @property
    def scan(self) -> str:
        return f"iceberg_scan('{self.base}metadata/v1.metadata.json')"

    @property
    def setup_sql(self) -> list[str]:
        # The catalog's bearer, scoped to its origin, as Aran binds it for a catalog that serves
        # its files over HTTP. A secret also starts DuckDB's secret manager before the lockdown;
        # without one the first remote read is refused reading the secret directory.
        return [*_SETUP, f"CREATE OR REPLACE SECRET aran_ice_http (TYPE HTTP,"
                         f" BEARER_TOKEN 'placeholder', SCOPE '{self.base}')"]

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()


def _handler(root: Path, missing: set[str]):
    class Handler(http.server.BaseHTTPRequestHandler):
        def _answer(self, with_body: bool) -> None:
            file = (root / self.path.lstrip("/")).resolve()
            if root.resolve() not in file.parents or not file.is_file() or file.name in missing:
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            body = file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if with_body:
                self.wfile.write(body)

        def do_GET(self) -> None:
            self._answer(True)

        def do_HEAD(self) -> None:
            self._answer(False)

        def log_message(self, *args) -> None:
            pass

    return Handler


def _manifest() -> str:
    return next(p.name for p in (_FIXTURE / "metadata").glob("*-m*.avro"))


@pytest.fixture
def tables(tmp_path):
    started: list[_Table] = []

    def table(name: str, missing: set[str]) -> _Table:
        t = _Table(tmp_path / name, missing)
        started.append(t)
        return t

    yield table
    for t in started:
        t.stop()


def test_a_manifest_that_answers_404_fails_the_request_and_the_sidecar_lives(tables):
    broken = tables("broken", {_manifest()})

    with pytest.raises(ScanQueryError) as e:
        ScanQueryExecutor(broken.scan, setup_sql=broken.setup_sql)

    message = str(e.value)
    assert message.startswith("binding the federated scan failed:")
    assert "manifests could not be read" in message
    assert "404" in message

    healthy = tables("healthy", set())
    with ScanQueryExecutor(healthy.scan, setup_sql=healthy.setup_sql) as ex:
        assert ex.fetch_row("SELECT count(*) AS n FROM snapshot")["n"] == 3
