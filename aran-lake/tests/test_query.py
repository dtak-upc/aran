"""
Query-layer tests.

The DuckDB runner is the riskiest surface in the lake: it executes SQL.
We test the safety screen exhaustively. End-to-end query execution
against real parquet is covered by the docker-compose integration story,
not the unit suite.
"""
from __future__ import annotations

import threading
import time
from uuid import uuid4

import pytest

from aran_lake.query.duckdb_runner import QueryRejected, _screen_sql
from tests.conftest import auth_headers

# --- the safety screen ---

@pytest.mark.parametrize("good_sql", [
    "SELECT 1",
    "SELECT * FROM snapshot",
    "SELECT count(*) FROM snapshot WHERE x > 0",
    "WITH t AS (SELECT 1 AS n) SELECT n FROM t",
    "SELECT a, b FROM snapshot ORDER BY a LIMIT 100",
])
def test_screen_passes_legitimate_queries(good_sql: str) -> None:
    _screen_sql(good_sql)  # should not raise


@pytest.mark.parametrize("bad_sql", [
    "DROP TABLE x",
    "drop table x",  # case insensitive
    "CREATE TABLE x AS SELECT 1",
    "INSERT INTO x VALUES (1)",
    "DELETE FROM x",
    "UPDATE x SET y = 1",
    "ALTER TABLE x DROP COLUMN y",
    "ATTACH 'host=evil' AS bad (TYPE POSTGRES)",
    "DETACH bad",
    "COPY x TO 's3://attacker/'",
    "INSTALL httpfs",
    "LOAD httpfs",
    "PRAGMA memory_limit='100GB'",
    "EXPORT DATABASE 'x'",
    "TRUNCATE x",
    "SELECT 1; DROP TABLE x",  # piggyback
])
def test_screen_rejects_dangerous_statements(bad_sql: str) -> None:
    with pytest.raises(QueryRejected):
        _screen_sql(bad_sql)


@pytest.mark.parametrize("bad_sql", [
    # Read-only, and every one of them returns something the caller must not
    # have. The statement-type screen above passes all of these.
    "SELECT * FROM read_csv_auto('/etc/passwd')",
    "SELECT * FROM read_text('/proc/self/environ')",
    "SELECT * FROM read_parquet('s3://other-bucket/x.parquet')",
    "SELECT * FROM postgres_scan('host=db', 'public', 'tenant')",
    "SELECT * FROM glob('/**')",
    # duckdb_secrets() returns the S3 key and secret the runner installs on
    # every connection — the lake's credential to every tenant's objects.
    "SELECT * FROM duckdb_secrets()",
    "SELECT * FROM duckdb_settings()",
    # A replacement scan: a reader with no function name in it at all.
    "SELECT * FROM '/etc/passwd.csv'",
    "SELECT * FROM $$/etc/passwd.csv$$",
    "SELECT * FROM E'/etc/passwd.csv'",
    "SELECT * FROM snapshot JOIN '/etc/passwd.csv' t ON true",
])
def test_screen_rejects_reads_outside_the_snapshot(bad_sql: str) -> None:
    with pytest.raises(QueryRejected):
        _screen_sql(bad_sql)


@pytest.mark.parametrize("good_sql", [
    # The screen keys on position and on call syntax, so ordinary literals and
    # quoted identifiers must survive it.
    "SELECT * FROM snapshot WHERE path = '/etc/passwd.csv'",
    "SELECT * FROM \"snapshot\"",
    "SELECT 'literal' AS c FROM snapshot",
    "SELECT * FROM snapshot WHERE name IN ('a.csv', 'b.csv')",
])
def test_screen_still_passes_ordinary_literals(good_sql: str) -> None:
    _screen_sql(good_sql)  # should not raise


@pytest.mark.parametrize("good_sql", [
    # A column is a name, whatever word it spells. Freyja's profiling SQL
    # double-quotes every column it reads, and these are ordinary headers.
    'SELECT "Export Value" FROM snapshot',
    'SELECT COUNT("load") AS c0__non_null FROM snapshot',
    'SELECT "Copy", "Update Date", "Drop Rate", "import", "Insert" FROM snapshot',
    'SELECT "Created", "create", "Pragma", "Attach" FROM snapshot',
    # A doubled quote is part of the name, not its end.
    'SELECT "a""b COPY" FROM snapshot',
    # The lexer reports byte offsets; a name or a literal outside ASCII before
    # a keyword-spelled column must not shift where the names are found.
    'SELECT "Año", "Export Value" FROM snapshot',
    'SELECT COUNT("日本 Update") FROM snapshot',
    'SELECT "naïve Drop", "Load" FROM snapshot',
    "SELECT 'España' AS c, \"Copy\" FROM snapshot",
    'SELECT "😀", "Import" FROM snapshot',
    # A name that looks like a reader, read as a column.
    'SELECT "read_csv" FROM snapshot',
    'SELECT * FROM snapshot AS "copy"',
])
def test_screen_passes_quoted_column_names_that_spell_keywords(good_sql: str) -> None:
    _screen_sql(good_sql)  # should not raise


@pytest.mark.parametrize("bad_sql", [
    # DuckDB runs a quoted function name: this reads the file.
    """SELECT * FROM "read_csv_auto"('/etc/passwd')""",
    """SELECT * FROM "duckdb_secrets"()""",
    # A replacement scan through a quoted identifier: no literal, no function.
    'SELECT * FROM "/etc/passwd.csv"',
    'SELECT * FROM "s3://other-bucket/tenant/x.parquet"',
    'SELECT * FROM snapshot JOIN "x.csv" t ON true',
    # The quotes do not hide a statement type that sits outside them.
    'COPY (SELECT "a" FROM snapshot) TO \'s3://attacker/x\'',
    # A quote inside a literal or a comment opens nothing, so what follows it
    # is still screened.
    """SELECT '"' AS q FROM read_text('/proc/self/environ') -- " """,
    """SELECT 1 /* " */ FROM read_csv_auto('/etc/passwd') /* " */""",
])
def test_screen_rejects_what_a_quoted_name_could_hide(bad_sql: str) -> None:
    with pytest.raises(QueryRejected):
        _screen_sql(bad_sql)


@pytest.mark.parametrize("bad_sql", [
    # DuckDB's lexer stops at text it cannot split (an unterminated quote),
    # and the engine cannot run such a statement either. Nothing past that
    # point is treated as a name, so the patterns still see all of it.
    """SELECT "x FROM read_csv_auto('/etc/passwd')""",
    """SELECT $tag$ "x" FROM read_text('/proc/self/environ')""",
])
def test_screen_masks_nothing_past_text_the_lexer_cannot_split(bad_sql: str) -> None:
    with pytest.raises(QueryRejected):
        _screen_sql(bad_sql)


# --- the statement boundary ---
#
# The runner executes caller SQL inside `SELECT * FROM (<sql>) AS _cap LIMIT n`.
# A caller who closes that parenthesis themselves gets a second statement the
# wrapper never constrained, so a semicolon anywhere but the very end is refused.
# The check came from the deleted `materialize_to_local_parquet`, which had it
# while /api/query did not (audit LAKE_SERVICE-1).

@pytest.mark.parametrize("bad_sql", [
    # Both halves are innocuous on their own — nothing in _FORBIDDEN_PATTERNS
    # matches either — so only the boundary check can reject these.
    "SELECT 1; SELECT 2",
    "SELECT * FROM snapshot; SELECT 2",
    # The escape itself: the caller closes the LIMIT wrapper's paren and
    # re-opens it, leaving a middle statement outside the cap.
    "SELECT 1) AS t; SELECT count(*) FROM (SELECT 1",
    # Trailing semicolons are stripped before the check, so this is caught by
    # the leading one rather than by the trailing one being present.
    "SELECT 1; SELECT 2;",
])
def test_screen_rejects_multi_statement_sql(bad_sql: str) -> None:
    with pytest.raises(QueryRejected, match="single statement"):
        _screen_sql(bad_sql)


@pytest.mark.parametrize("good_sql", [
    # One statement that happens to be terminated is still one statement.
    "SELECT 1;",
    "SELECT * FROM snapshot;  ",
    "SELECT * FROM snapshot;;",
])
def test_screen_allows_a_trailing_semicolon(good_sql: str) -> None:
    _screen_sql(good_sql)  # should not raise


# --- end-to-end query through HTTP layer ---

def test_query_endpoint_rejects_dangerous_sql(http_client, tenant_id) -> None:
    resp = http_client.post(
        "/api/query",
        json={"snapshot_id": str(uuid4()), "sql": "DROP TABLE snapshot"},
        headers=auth_headers(tenant_id),
    )
    # Either 400 (screen caught it) or 404 (snapshot not found, screen
    # would have caught it eventually). Both are acceptable — what
    # matters is that we don't get a 500 or, worse, a 200.
    assert resp.status_code in {400, 404}


def test_query_for_nonexistent_snapshot_returns_404(http_client, tenant_id) -> None:
    resp = http_client.post(
        "/api/query",
        json={"snapshot_id": str(uuid4()), "sql": "SELECT 1"},
        headers=auth_headers(tenant_id),
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_query_endpoint_rejects_a_two_statement_body(
    http_client, tenant_id, seed_session,
) -> None:
    """
    The snapshot exists, so a 404 cannot stand in for the screen: a 400 here is
    the boundary check firing on a body whose two statements are individually
    innocuous. Refusal happens before DuckDB connects, so no object store is
    needed even though the snapshot row points at one.
    """
    from aran_lake.catalog import repositories as repo

    dataset_id = uuid4()
    await repo.upsert_dataset(seed_session, tenant_id=tenant_id, dataset_id=dataset_id)
    snap = await repo.create_snapshot(
        seed_session,
        tenant_id=tenant_id,
        dataset_id=dataset_id,
        object_key=f"{tenant_id}/snapshots/{dataset_id}/abc.parquet",
        content_hash="h" * 64,
        size_bytes=100,
        row_count=10,
        content_type="application/vnd.apache.parquet",
    )
    await seed_session.commit()

    resp = http_client.post(
        "/api/query",
        json={
            "snapshot_id": str(snap.id),
            "sql": "SELECT 1) AS t; SELECT count(*) FROM (SELECT 1",
        },
        headers=auth_headers(tenant_id),
    )
    assert resp.status_code == 400, resp.text
    assert "single statement" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_query_answers_arrow_whatever_json_the_request_asks_for(
    http_client, tenant_id, seed_session, monkeypatch,
) -> None:
    """
    /api/query has one response format. A JSON request — by the ``accept``
    query parameter the deleted JSON branch read, or by the header — still gets
    the Arrow IPC stream. The runner is stubbed: what is pinned is the
    endpoint's encoding, not DuckDB's read of an object store.
    """
    import pyarrow as pa

    from aran_lake.api import query as query_api
    from aran_lake.catalog import repositories as repo

    async def _fixed_table(**_kwargs) -> pa.Table:
        return pa.table({"n": pa.array([1, 2, 3], type=pa.int64())})

    monkeypatch.setattr(query_api, "run_sql_against_snapshot", _fixed_table)

    dataset_id = uuid4()
    await repo.upsert_dataset(seed_session, tenant_id=tenant_id, dataset_id=dataset_id)
    snap = await repo.create_snapshot(
        seed_session,
        tenant_id=tenant_id,
        dataset_id=dataset_id,
        object_key=f"{tenant_id}/snapshots/{dataset_id}/abc.parquet",
        content_hash="h" * 64,
        size_bytes=100,
        row_count=3,
        content_type="application/vnd.apache.parquet",
    )
    await seed_session.commit()

    body = {"snapshot_id": str(snap.id), "sql": "SELECT n FROM snapshot"}
    for resp in (
        http_client.post(
            "/api/query?accept=application/json", json=body,
            headers=auth_headers(tenant_id),
        ),
        http_client.post(
            "/api/query", json=body,
            headers={**auth_headers(tenant_id), "Accept": "application/json"},
        ),
    ):
        assert resp.status_code == 200, resp.text
        assert resp.headers["content-type"] == "application/vnd.apache.arrow.stream"
        assert resp.headers["X-Aran-Lake-Row-Count"] == "3"
        table = pa.ipc.open_stream(resp.content).read_all()
        assert table.column("n").to_pylist() == [1, 2, 3]


@pytest.mark.asyncio
async def test_query_serialises_its_answer_off_the_event_loop(
    http_client, tenant_id, seed_session, monkeypatch,
) -> None:
    """
    The IPC encoding runs in a worker thread, and the bytes are exactly what
    ``arrow_table_to_ipc`` gives for the table.
    """
    import asyncio

    import pyarrow as pa

    from aran_lake.api import query as query_api
    from aran_lake.catalog import repositories as repo
    from aran_lake.query.duckdb_runner import arrow_table_to_ipc

    table = pa.table({
        "n": pa.array([1, None, 3], type=pa.int64()),
        "s": pa.array(["a", "é", None], type=pa.string()),
    })

    async def _fixed_table(**_kwargs) -> pa.Table:
        return table

    on_loop: list[bool] = []

    def _recording_ipc(t: pa.Table) -> bytes:
        try:
            asyncio.get_running_loop()
            on_loop.append(True)
        except RuntimeError:
            on_loop.append(False)
        return arrow_table_to_ipc(t)

    monkeypatch.setattr(query_api, "run_sql_against_snapshot", _fixed_table)
    monkeypatch.setattr(query_api, "arrow_table_to_ipc", _recording_ipc)

    dataset_id = uuid4()
    await repo.upsert_dataset(seed_session, tenant_id=tenant_id, dataset_id=dataset_id)
    snap = await repo.create_snapshot(
        seed_session,
        tenant_id=tenant_id,
        dataset_id=dataset_id,
        object_key=f"{tenant_id}/snapshots/{dataset_id}/abc.parquet",
        content_hash="h" * 64,
        size_bytes=100,
        row_count=3,
        content_type="application/vnd.apache.parquet",
    )
    await seed_session.commit()

    resp = http_client.post(
        "/api/query",
        json={"snapshot_id": str(snap.id), "sql": "SELECT * FROM snapshot"},
        headers=auth_headers(tenant_id),
    )
    assert resp.status_code == 200, resp.text
    assert resp.content == arrow_table_to_ipc(table)
    assert on_loop == [False]


class _CloseWatchedConnection:
    """A real DuckDB connection that records when the runner's worker closes it."""

    def __init__(self, con) -> None:
        self.con = con
        self.closed = threading.Event()

    def close(self) -> None:
        self.con.close()
        self.closed.set()

    def __getattr__(self, name):
        return getattr(self.con, name)


@pytest.mark.asyncio
async def test_a_timed_out_query_is_interrupted_and_its_worker_finishes(
    http_client, tenant_id, seed_session, test_settings, monkeypatch,
) -> None:
    """
    A 408 must also stop the scan: the worker thread that runs it belongs to the
    executor every object-store call uses. The snapshot view is bound to a
    generated range instead of an object, so the slow query is real DuckDB work.
    """
    from aran_lake.catalog import repositories as repo
    from aran_lake.query import duckdb_runner, duckdb_session

    real_connect = duckdb_session.connect
    opened: list[_CloseWatchedConnection] = []

    def _connect():
        watched = _CloseWatchedConnection(real_connect())
        opened.append(watched)
        return watched

    def _bind_range(con, _snapshot, *, bucket) -> None:
        con.execute("CREATE VIEW snapshot AS SELECT range AS n FROM range(10000000)")

    monkeypatch.setattr(duckdb_runner.duckdb_session, "connect", _connect)
    monkeypatch.setattr(duckdb_runner, "bind_snapshot_view", _bind_range)
    # The S3 secret needs the httpfs extension, which a range never reads.
    monkeypatch.setattr(duckdb_runner, "_configure_connection", lambda _con, _settings, **_kw: None)
    test_settings.query_timeout_seconds = 1

    dataset_id = uuid4()
    await repo.upsert_dataset(seed_session, tenant_id=tenant_id, dataset_id=dataset_id)
    snap = await repo.create_snapshot(
        seed_session,
        tenant_id=tenant_id,
        dataset_id=dataset_id,
        object_key=f"{tenant_id}/snapshots/{dataset_id}/abc.parquet",
        content_hash="h" * 64,
        size_bytes=100,
        row_count=10,
        content_type="application/vnd.apache.parquet",
    )
    await seed_session.commit()

    try:
        started = time.monotonic()
        resp = http_client.post(
            "/api/query",
            json={
                "snapshot_id": str(snap.id),
                "sql": "SELECT count(*) FROM snapshot a, snapshot b WHERE a.n + b.n = -1",
            },
            headers=auth_headers(tenant_id),
        )
        assert resp.status_code == 408, resp.text
        assert time.monotonic() - started < 10
        assert len(opened) == 1
        assert opened[0].closed.wait(timeout=10), "the timed-out query is still running"
    finally:
        # Never leave a scan behind: it would run for hours and hold the test process open.
        for watched in opened:
            if not watched.closed.is_set():
                watched.con.interrupt()


@pytest.mark.parametrize("bad_sql", [
    "SELECT 'ññññññññññññ' AS c, \"x\" FROM read_csv('/etc/passwd')",
    'SELECT "日本", "x" FROM "/etc/passwd.csv"',
    "SELECT \"Año\" FROM snapshot; COPY snapshot TO '/tmp/x'",
])
def test_text_outside_ascii_does_not_hide_a_reader(bad_sql: str) -> None:
    with pytest.raises(QueryRejected):
        _screen_sql(bad_sql)
