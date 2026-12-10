"""
The lake's DuckDB connection is confined to the snapshot it binds.

Caller SQL reaches ``/api/query`` through profiling (freyja composes the
wrapper SQL a user wrote around the ``snapshot`` view), and the regex screen
does not check a relation after a comma. These tests pin the engine boundary
that holds whatever the screen misses: the connection may read the bound
object and nothing else, it cannot be reconfigured once locked, and the S3
secret signs a request only under the bound object's URL.

The S3 cases start a single-node Garage, the server the lake runs beside.
"""
from __future__ import annotations

import secrets
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import boto3
import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from pydantic import SecretStr
from testcontainers.core.container import DockerContainer
from testcontainers.core.waiting_utils import wait_for_logs

from aran_lake.catalog.models import Snapshot
from aran_lake.config import Settings
from aran_lake.query import duckdb_runner, duckdb_session
from aran_lake.query.duckdb_runner import _screen_sql, run_sql_against_snapshot

PARQUET = "application/vnd.apache.parquet"
CSV = "text/csv"
NDJSON = "application/x-ndjson"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _snapshot(content_type: str, object_key: str = "t/snapshots/d/h.bin") -> Snapshot:
    return Snapshot(
        id=uuid4(),
        tenant_id=uuid4(),
        dataset_id=uuid4(),
        object_key=object_key,
        content_hash="h" * 64,
        size_bytes=100,
        row_count=2,
        content_type=content_type,
        format_options={},
        derived_from_snapshot_id=None,
        derived_via_job_id=None,
        created_at=datetime.now(UTC),
        created_by=None,
        created_by_caller=None,
    )


def _write(path: Path, content_type: str) -> None:
    """Two rows, ``v`` = 'mine' and 'also mine', in the given format."""
    if content_type == PARQUET:
        pq.write_table(pa.table({"v": ["mine", "also mine"]}), path)
    elif content_type == CSV:
        path.write_text("v\nmine\nalso mine\n")
    elif content_type == NDJSON:
        path.write_text('{"v": "mine"}\n{"v": "also mine"}\n')
    else:
        con = duckdb.connect()
        try:
            con.execute("INSTALL excel; LOAD excel;")
            con.execute(
                "COPY (SELECT * FROM (VALUES ('mine'), ('also mine')) t(v)) "
                f"TO '{path}' (FORMAT xlsx, HEADER true)"
            )
        finally:
            con.close()


def _bytes(content_type: str, scratch: Path) -> bytes:
    path = scratch / f"{uuid4()}.bin"
    _write(path, content_type)
    return path.read_bytes()


@pytest.fixture
def local_snapshot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """
    Point the runner at a local file instead of the bucket, and leave a
    second, readable CSV beside it that the caller must not reach.
    """
    other = tmp_path / "other.csv"
    other.write_text("secret\nnot yours\n")

    def _bind(content_type: str) -> Snapshot:
        bound = tmp_path / "snapshot.bin"
        _write(bound, content_type)
        monkeypatch.setattr(duckdb_runner, "snapshot_uri", lambda _s, _b: str(bound))
        return _snapshot(content_type)

    return _bind, other


def _values(table: pa.Table) -> list[str]:
    return sorted(table.column(0).to_pylist())


# --- local file ---

@pytest.mark.asyncio
@pytest.mark.parametrize("content_type", [PARQUET, CSV, NDJSON, XLSX])
async def test_each_format_still_reads_on_a_confined_connection(
    local_snapshot, test_settings: Settings, content_type: str,
) -> None:
    bind, _other = local_snapshot
    table = await run_sql_against_snapshot(
        snapshot=bind(content_type), sql="SELECT v FROM snapshot",
        settings=test_settings, row_limit=10,
    )
    assert _values(table) == ["also mine", "mine"]


@pytest.mark.asyncio
@pytest.mark.parametrize("template", [
    "SELECT * FROM snapshot, '{other}'",
    'SELECT * FROM snapshot, "{other}"',
])
async def test_a_second_file_the_screen_passes_is_refused_by_the_engine(
    local_snapshot, test_settings: Settings, template: str,
) -> None:
    bind, other = local_snapshot
    sql = template.format(other=other)
    _screen_sql(sql)  # the screen lets it through; the engine is what refuses it
    with pytest.raises(duckdb.PermissionException):
        await run_sql_against_snapshot(
            snapshot=bind(CSV), sql=sql, settings=test_settings, row_limit=10,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("template", [
    "SELECT * FROM snapshot, read_csv('{other}')",
    "SELECT content FROM read_text('{other}')",
    "SELECT * FROM snapshot, 'http://127.0.0.1:9/x.csv'",
])
async def test_a_reader_the_screen_would_refuse_is_refused_by_the_engine_too(
    local_snapshot, test_settings: Settings, template: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bind, other = local_snapshot
    snapshot = bind(CSV)
    monkeypatch.setattr(duckdb_runner, "_screen_sql", lambda _sql: None)
    with pytest.raises(duckdb.PermissionException):
        await run_sql_against_snapshot(
            snapshot=snapshot, sql=template.format(other=other),
            settings=test_settings, row_limit=10,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("template", [
    "SELECT * FROM snapshot, '{spilled}'",
    "SELECT * FROM snapshot, '.tmp/spilled.csv'",
])
async def test_the_shared_temporary_directory_is_refused_by_the_engine(
    local_snapshot, test_settings: Settings, template: str,
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    With external access off DuckDB still lets a connection read its temporary
    directory. The default one, ``.tmp`` under the working directory, holds
    every other query's spill files, so each query gets a private one instead.
    """
    bind, _other = local_snapshot
    snapshot = bind(CSV)
    monkeypatch.chdir(tmp_path)
    spilled = tmp_path / ".tmp" / "spilled.csv"
    spilled.parent.mkdir()
    spilled.write_text("secret\nanother query's rows\n")
    sql = template.format(spilled=spilled)
    _screen_sql(sql)
    with pytest.raises(duckdb.PermissionException):
        await run_sql_against_snapshot(
            snapshot=snapshot, sql=sql, settings=test_settings, row_limit=10,
        )


@pytest.mark.asyncio
async def test_the_only_readable_directory_is_the_query_s_own_and_it_is_removed(
    local_snapshot, test_settings: Settings,
) -> None:
    bind, _other = local_snapshot
    table = await run_sql_against_snapshot(
        snapshot=bind(CSV),
        sql="SELECT current_setting('allowed_directories') AS d FROM snapshot LIMIT 1",
        settings=test_settings, row_limit=10,
    )
    [directories] = table.column(0).to_pylist()
    assert len(directories) == 1
    private = Path(directories[0])
    assert private.name.startswith("aran-lake-query-")
    assert not private.exists()


@pytest.fixture
def confined_connection(tmp_path: Path) -> Iterator[tuple[duckdb.DuckDBPyConnection, Path]]:
    """A connection bound and confined exactly as the runner leaves it."""
    bound = tmp_path / "snapshot.csv"
    _write(bound, CSV)
    other = tmp_path / "other.csv"
    other.write_text("secret\nnot yours\n")
    con = duckdb_session.connect()
    try:
        con.execute(f"CREATE VIEW snapshot AS SELECT * FROM read_csv_auto('{bound}')")
        duckdb_runner.confine_connection(
            con, str(bound), temp_directory=str(tmp_path / "spill"),
        )
        yield con, other
    finally:
        con.close()


@pytest.mark.parametrize("statement", [
    "SET enable_external_access=true",
    "RESET enable_external_access",
    "SET allowed_paths=[]",
    "SET allowed_directories=['/']",
    "SET disabled_filesystems=''",
    "SET lock_configuration=false",
    "ATTACH '{other}.db'",
    "INSTALL excel",
    "LOAD httpfs",
])
def test_a_statement_cannot_undo_the_confinement(confined_connection, statement: str) -> None:
    con, other = confined_connection
    with pytest.raises(duckdb.Error):
        con.execute(statement.format(other=other))
    with pytest.raises(duckdb.PermissionException):
        con.execute(f"SELECT * FROM read_csv('{other}')")
    assert con.execute("SELECT count(*) FROM snapshot").fetchone() == (2,)


def test_a_confined_query_larger_than_memory_still_spills(tmp_path: Path) -> None:
    """
    Why the confinement is ``enable_external_access`` and not
    ``disabled_filesystems='LocalFileSystem'``: the latter refuses DuckDB's own
    temporary files, so this sort fails with a permission error.
    """
    con = duckdb_session.connect()
    try:
        con.execute("SET memory_limit='300MB'")
        duckdb_runner.confine_connection(
            con, str(tmp_path / "snapshot.csv"), temp_directory=str(tmp_path / "spill"),
        )
        row = con.execute(
            "SELECT count(*) FROM (SELECT md5(range::VARCHAR) AS v FROM range(10000000) ORDER BY v)"
        ).fetchone()
        assert row == (10_000_000,)
    finally:
        con.close()


# --- S3 ---

_GARAGE_CONFIG = """
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_secret = "{rpc_secret}"
rpc_bind_addr = "0.0.0.0:3901"
rpc_public_addr = "127.0.0.1:3901"

[s3_api]
api_bind_addr = "0.0.0.0:3900"
s3_region = "garage"
"""
_BUCKET = "aran-lake-confinement"


@pytest.fixture(scope="module")
def garage_store(tmp_path_factory: pytest.TempPathFactory):
    """
    One Garage with one bucket, the four formats under one organisation's
    prefix and a parquet object under another's. A random key, not the
    development pair, so nothing here can be mistaken for a real credential.
    """
    access_key = "GK" + secrets.token_hex(12)
    secret_key = secrets.token_hex(32)
    config = _GARAGE_CONFIG.format(rpc_secret=secrets.token_hex(32)).encode()
    container = (
        DockerContainer("dxflrs/garage:v1.0.1")
        .with_exposed_ports(3900)
        .with_copy_into_container(config, "/etc/garage.toml")
    )
    with container:
        wait_for_logs(container, "S3 API server listening on", timeout=60)

        def _garage(*args: str) -> str:
            result = container.exec(["/garage", *args])
            assert result.exit_code == 0, result.output
            return result.output.decode()

        node = _garage("node", "id", "-q").strip().split("@", 1)[0]
        _garage("layout", "assign", "-z", "dc1", "-c", "1G", node)
        _garage("layout", "apply", "--version", "1")
        _garage("key", "import", "--yes", access_key, secret_key)
        _garage("bucket", "create", _BUCKET)
        _garage("bucket", "allow", "--read", "--write", "--owner", _BUCKET, "--key", access_key)

        endpoint = f"http://{container.get_container_host_ip()}:{container.get_exposed_port(3900)}"
        s3 = boto3.client(
            "s3", endpoint_url=endpoint, region_name="garage",
            aws_access_key_id=access_key, aws_secret_access_key=secret_key,
        )
        scratch = tmp_path_factory.mktemp("garage")
        keys = {}
        for content_type in (PARQUET, CSV, NDJSON, XLSX):
            keys[content_type] = f"mine/snapshots/d/{uuid4().hex}.bin"
            s3.put_object(Bucket=_BUCKET, Key=keys[content_type],
                          Body=_bytes(content_type, scratch))
        theirs = "theirs/snapshots/d/other.bin"
        s3.put_object(Bucket=_BUCKET, Key=theirs, Body=_bytes(PARQUET, scratch))

        yield {
            "s3_endpoint_url": endpoint,
            "s3_bucket": _BUCKET,
            "s3_access_key": SecretStr(access_key),
            "s3_secret_key": SecretStr(secret_key),
        }, keys, theirs


@pytest.fixture
def garage(garage_store, test_settings: Settings):
    store, keys, theirs = garage_store
    return test_settings.model_copy(update=store), keys, theirs


@pytest.mark.asyncio
@pytest.mark.parametrize("content_type", [PARQUET, CSV, NDJSON, XLSX])
async def test_each_format_reads_from_s3_on_a_confined_connection(
    garage, content_type: str,
) -> None:
    settings, keys, _theirs = garage
    table = await run_sql_against_snapshot(
        snapshot=_snapshot(content_type, keys[content_type]),
        sql="SELECT v FROM snapshot", settings=settings, row_limit=10,
    )
    assert _values(table) == ["also mine", "mine"]


@pytest.mark.asyncio
async def test_another_object_in_the_bucket_is_refused_by_the_engine(
    garage, monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings, keys, theirs = garage
    monkeypatch.setattr(duckdb_runner, "_screen_sql", lambda _sql: None)
    with pytest.raises(duckdb.PermissionException):
        await run_sql_against_snapshot(
            snapshot=_snapshot(PARQUET, keys[PARQUET]),
            sql=f"SELECT v FROM read_parquet('s3://{_BUCKET}/{theirs}')",
            settings=settings, row_limit=10,
        )


def test_the_s3_secret_signs_for_the_bound_object_only(garage) -> None:
    """
    The scope holds without the lock: the connection is left unconfined and
    pointed at the same server, so the second read fails for want of a
    credential and not because the path is disallowed or the host is wrong.
    """
    settings, keys, theirs = garage
    bound = f"s3://{_BUCKET}/{keys[PARQUET]}"
    con = duckdb_session.connect()
    try:
        duckdb_runner._configure_connection(con, settings, scope=bound)
        host = settings.s3_endpoint_url.removeprefix("http://")
        con.execute(f"SET s3_endpoint='{host}'")
        con.execute("SET s3_url_style='path'")
        con.execute("SET s3_use_ssl=false")
        con.execute("SET s3_region='garage'")
        assert con.execute(f"SELECT count(*) FROM read_parquet('{bound}')").fetchone() == (2,)
        with pytest.raises(duckdb.HTTPException, match="403"):
            con.execute(f"SELECT * FROM read_parquet('s3://{_BUCKET}/{theirs}')").fetchall()
    finally:
        con.close()
