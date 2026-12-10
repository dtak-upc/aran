"""
What more than one freyja test module needs: the sidecar's test credential, the fake lake, the
federated bindings Aran emits, and the live-source scaffolding. Not a test module (pytest
collects only ``test_*.py``), so importing it runs nothing twice.

The bindings here are builders for tests that need a binding to RUN. The fail-closed screen's
own tests in ``executors/test_scan.py`` keep their bindings as literal strings, pinned against
Java's ``FederatedScanExpressionTest``, so that a builder here cannot drift both sides at once.
"""
from __future__ import annotations

import json
from pathlib import Path

import duckdb
import httpx
import pyarrow as pa
import pytest
from freyja.profiling.metrics import LAKE_STATEMENT_MAX_BYTES

# The sidecar refuses to start without a shared secret, and rejects operator
# calls that do not present it. Both are deliberate — see freyja/api/security.py.
AUTH_SECRET = "test-shared-secret"
AUTH = {"Authorization": f"Bearer {AUTH_SECRET}"}

REPO_ROOT = Path(__file__).resolve().parents[2]

# Same escape hatch the Java and lake suites honour: its presence means no
# bridge networking, so a second, independent database cannot be started.
CONTAINER_INFO_PATH = REPO_ROOT / ".container-info.json"

CLASS_NS = "http://www.essi.upc.edu/DTIM/NextiaDI/DataSource/Schema/venue/"


# ---- the fake lake ---- #

def _arrow_ipc_bytes(table: pa.Table) -> bytes:
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
    return sink.getvalue().to_pybytes()


class FakeLake:
    """
    Minimal stand-in for aran-lake's ``POST /api/query``: binds a
    ``snapshot`` view over fixed rows on a real DuckDB connection, runs
    whatever SQL the executor sends it, and returns Arrow IPC bytes —
    same as the real endpoint. Records every request body it saw so
    tests can assert on the SQL actually sent over the wire.
    """

    def __init__(self, rows: list[tuple], columns: list[str]) -> None:
        self.requests: list[dict] = []
        self.con = duckdb.connect(":memory:")
        col_list = ", ".join(columns)
        values = ", ".join(
            "(" + ", ".join(repr(v) for v in row) + ")" for row in rows
        )
        self.con.execute(
            f"CREATE OR REPLACE VIEW snapshot AS "
            f"SELECT * FROM (VALUES {values}) AS t({col_list})"
        )

    def raw_row_count(self) -> int:
        return self.con.execute("SELECT COUNT(*) FROM snapshot").fetchone()[0]

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.requests.append(body)
        # The lake's own limit, enforced here because it is part of the
        # contract freyja composes SQL against: QueryRequest.sql carries
        # max_length=64*1024 (aran-lake/src/aran_lake/api/query.py), and
        # pydantic answers 422 before the query ever runs. Without this the
        # harness accepts statements production rejects — which is how
        # S13-1 (no profiles at all above ~16 columns) went unnoticed.
        if len(body["sql"].encode("utf-8")) > LAKE_STATEMENT_MAX_BYTES:
            return httpx.Response(
                422,
                json={"detail": [{
                    "type": "string_too_long",
                    "loc": ["body", "sql"],
                    "msg": "String should have at most 65536 characters",
                }]},
            )
        table = self.con.execute(body["sql"]).fetch_arrow_table()
        return httpx.Response(
            200,
            content=_arrow_ipc_bytes(table),
            headers={"X-Aran-Lake-Row-Limit-Hit": "false"},
        )

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self.handler))


# ---- federated bindings, as MySqlEngine/PostgresEngine.federatedScan spell them ---- #

REPO_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f0"
ALIAS = f"aran_attach_{REPO_HEX}"

# A password that defeats the naive `password=\S+` scrub: a space, then
# libpq's \' escape, then a backslash. PostgresEngine.dsn quotes it exactly
# like this, and Names.sqlLiteral then doubles every single quote.
SENTINEL = "hunter2 sen\\'ti\\\\nel"


def sql_literal(value: str) -> str:
    return value.replace("'", "''")


def postgres_binding(
    host: str, port: int, *, database: str, user: str, password: str, table: str,
) -> tuple[str, list[str]]:
    """PostgresEngine.federatedScan: (expression, setup_sql) for ``public.<table>``."""
    secret = f"aran_pg_{REPO_HEX}"
    setup = [
        "INSTALL postgres",
        "LOAD postgres",
        f"CREATE OR REPLACE TEMPORARY SECRET {secret} (TYPE postgres"
        f", HOST '{sql_literal(host)}'"
        f", PORT {port}"
        f", DATABASE '{sql_literal(database)}', USER '{sql_literal(user)}'"
        f", PASSWORD '{sql_literal(password)}')",
        f"ATTACH IF NOT EXISTS 'connect_timeout=10' AS {ALIAS}"
        f" (TYPE postgres, SECRET {secret}, READ_ONLY)",
    ]
    return f'{ALIAS}."public"."{table}"', setup


def mysql_binding(
    host: str, port: int, *, database: str, user: str, password: str, table: str,
) -> tuple[str, list[str]]:
    """MySqlEngine.federatedScan: (expression, setup_sql) for ``<database>.<table>``."""
    secret = f"aran_mysql_{REPO_HEX}"
    setup = [
        "INSTALL mysql",
        "LOAD mysql",
        "SET mysql_aggregate_pushdown_enabled=false",
        f"CREATE OR REPLACE TEMPORARY SECRET {secret} (TYPE mysql, HOST '{sql_literal(host)}', "
        f"PORT {port}, DATABASE '{sql_literal(database)}', USER '{sql_literal(user)}', "
        f"PASSWORD '{sql_literal(password)}')",
        f"ATTACH IF NOT EXISTS '' AS {ALIAS} (TYPE mysql, SECRET {secret}, READ_ONLY)",
    ]
    return f'{ALIAS}."{database}"."{table}"', setup


def unreachable_postgres_binding(password: str) -> tuple[str, list[str]]:
    """The binding Aran emits for a live Postgres source, pointed at a port
    nothing listens on: the ATTACH fails, and its error is what a caller
    would see."""
    return postgres_binding(
        "127.0.0.1", 1, database="srcdb", user="u", password=password, table="venue",
    )


def postgres_extension_loads() -> bool:
    con = duckdb.connect()
    try:
        con.execute("INSTALL postgres")
        con.execute("LOAD postgres")
        return True
    except Exception:
        return False
    finally:
        con.close()


# ---- live sources (Testcontainers) ---- #

def _docker_available() -> bool:
    try:
        import docker

        docker.from_env().ping()
        return True
    except Exception:
        return False


def skip_without_live_containers() -> None:
    """Skip the caller unless a second, independent database can be started."""
    if CONTAINER_INFO_PATH.exists():
        pytest.skip("constrained Docker: no bridge networking")
    if not _docker_available():
        pytest.skip("no Docker daemon")


def flat_wrapper(columns: list[str]) -> str:
    """WrapperSqlBuilder.buildFlat: each column projected AS its source-property IRI."""
    projections = ", ".join(f'"{c}" AS "{CLASS_NS}{c}"' for c in columns)
    return f"SELECT {projections} FROM ${{SNAPSHOT}}"


class LakeTripwire:
    def __init__(self, *args, **kwargs):
        raise AssertionError("the federated path must never construct a lake executor")
