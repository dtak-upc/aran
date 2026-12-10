"""
DuckDB query runner.

Each query gets a fresh DuckDB in-memory connection configured to read
from our S3-compatible store via the ``httpfs`` extension. We do *not*
share connections across requests — DuckDB connections are cheap to
create, expensive to share safely under concurrency, and each query has
its own resource budget (timeout, row limit).

The runner exposes:

* :func:`run_sql_against_snapshot` — the simple "query this snapshot"
  primitive. Accepts a SQL statement that may refer to ``snapshot`` as
  the view name. Returns a pyarrow Table.

* :func:`bind_snapshot_view` — sets up the format-aware ``snapshot`` view
  for a snapshot, dispatching on its ``content_type`` to use the right
  DuckDB reader (``read_parquet`` / ``read_csv_auto`` / ``read_json``
  / Excel). Applies ``format_options`` as reader parameters.

``/api/query`` is the only path that executes caller SQL here, and that SQL
is not only Aran's own: freyja profiles a wrapper's output by posting the
wrapper SQL a user wrote, composed around the ``snapshot`` view. The regex
screen (:func:`_screen_sql`) is depth. The boundary is the engine:
:func:`confine_connection` limits the connection to the bound object and
locks its configuration before any caller SQL runs.

Why pyarrow Tables and not pandas DataFrames? Because Arrow is the
on-the-wire format we serialize to clients (Arrow IPC stream). Going
DuckDB → Arrow → IPC is a zero-copy path; DuckDB → pandas → Arrow
allocates twice and loses dtype precision.
"""
from __future__ import annotations

import asyncio
import re
import tempfile
import threading
from typing import Any

import duckdb
import pyarrow as pa
import structlog

from aran_lake.catalog.models import Snapshot
from aran_lake.config import Settings
from aran_lake.query import duckdb_session
from aran_lake.query.formats import (
    CSV_TYPES,
    EXCEL_TYPES,
    JSON_TYPES,
    PARQUET_TYPES,
    normalize_content_type,
)

log = structlog.get_logger(__name__)


# Forbidden patterns for the `/api/query` SQL screen.
#
# The first group is about statement *type*: nothing here may write, attach or
# reconfigure. The second group is about what a plain SELECT may reach, and it
# exists because "read-only" and "safe" are not the same property — every
# pattern below is read-only, and each one returns something the caller must
# not have:
#
#   * a reader or scanner (``read_csv``, ``postgres_scan``, …) reaches the
#     container's filesystem and the network. Caller SQL never needs one: the
#     snapshot arrives already bound as the view ``snapshot`` by
#     :func:`bind_snapshot_view`, which builds its own reader.
#   * ``duckdb_secrets()`` returns the S3 access key and secret that
#     :func:`_configure_connection` installs on every connection a few lines
#     below. The secret is scoped to the bound object's URL, but its key is the
#     lake's credential to the whole bucket — every organisation's objects.
#   * a bare string literal in FROM position is a reader with no name in it.
#     DuckDB's replacement scan turns ``SELECT * FROM '/etc/passwd.csv'`` into a
#     ``read_csv``, so a screen that matches function names alone never sees it.
#
# The patterns run over the statement with its double-quoted identifiers
# taken out first (:func:`_without_quoted_identifiers`): a column called
# ``"Export Value"``, ``"load"`` or ``"Update Date"`` is a name, not a
# statement type, and freyja's profiling SQL quotes every column name it
# reads. Where a quoted name ends is DuckDB's own answer
# (``duckdb.tokenize``), never a second guess of ours: a regex cannot agree
# with DuckDB about where a literal, a comment or a quoted name ends.
#
# The screen is depth, not the boundary. Wrapper SQL a user wrote does reach
# this endpoint (freyja profiles a wrapper's output through it), and neither a
# relation after a comma nor a table function that takes a path or SQL text
# (``sniff_csv``, ``parquet_metadata``, ``query``) is checked here.
# :func:`confine_connection` is what bounds such a statement.
_FORBIDDEN_PATTERNS = [
    re.compile(r"\b(ATTACH|DETACH)\b", re.IGNORECASE),
    re.compile(r"\b(COPY)\b", re.IGNORECASE),
    re.compile(r"\b(INSTALL|LOAD)\b", re.IGNORECASE),
    re.compile(r"\b(CREATE|DROP|ALTER|TRUNCATE)\b", re.IGNORECASE),
    re.compile(r"\b(INSERT|UPDATE|DELETE)\b", re.IGNORECASE),
    re.compile(r"\b(EXPORT|IMPORT)\b", re.IGNORECASE),
    re.compile(r"\b(PRAGMA)\b", re.IGNORECASE),
    re.compile(r"\b(read_\w*|\w*_scan|scan_\w*|duckdb_\w*|getenv|glob)\s*\(", re.IGNORECASE),
    # A double quote is deliberately absent: "snapshot" after FROM is a quoted
    # identifier, which is ordinary SQL, not a literal.
    re.compile(r"\b(FROM|JOIN)\s*('|\$|[Ee]'|[Uu]&')", re.IGNORECASE),
]


class QueryRejected(Exception):
    """Raised when a query fails the safety screen before execution."""


class UnsupportedFormat(Exception):
    """Raised when a snapshot's content_type doesn't map to a known reader."""


def _screen_sql(sql: str) -> None:
    """
    Pre-execution safety screen for the user-supplied SQL on /api/query.

    Two checks, and the order matters only for the error message.

    **Statement boundary.** The caller's SQL is executed inside
    :func:`run_sql_against_snapshot`'s ``SELECT * FROM (<sql>) AS _cap LIMIT n``
    wrapper, and a caller who closes that parenthesis themselves —
    ``anything) AS t; <second statement>`` — leaves a statement the wrapper
    never constrained. So a semicolon anywhere but the very end is refused
    outright. This check arrived here on 2026-08-27 from the deleted
    ``materialize_to_local_parquet``, which had it and ``/api/query`` did not:
    it was the one thing in the lake's materialize path worth keeping.

    It is deliberately crude — a semicolon inside a string literal is refused
    too. That is the safe direction, and it matches the regex screen below,
    which cannot agree with DuckDB about where a literal ends either.

    **Forbidden constructs.** Statement types that write/attach/reconfigure,
    and read-only constructs that reach outside the bound snapshot. See the
    ``_FORBIDDEN_PATTERNS`` comment for why each entry is there.
    """
    if ";" in sql.rstrip().rstrip(";"):
        raise QueryRejected("query rejected: SQL must be a single statement")

    screened = _without_quoted_identifiers(sql)
    for pattern in _FORBIDDEN_PATTERNS:
        if pattern.search(screened):
            raise QueryRejected(
                f"query rejected: forbidden statement type matched /{pattern.pattern}/"
            )


# A relation name that is a plain word. Anything else in FROM/JOIN position can
# be a file or a URL: DuckDB's replacement scan reads ``FROM "/data/x.csv"`` and
# ``FROM "s3://bucket/x.parquet"`` exactly as it reads the single-quoted form.
_PLAIN_RELATION_NAME = re.compile(r"\w+\Z")


def _without_quoted_identifiers(sql: str) -> str:
    """
    ``sql`` with each double-quoted identifier replaced by the placeholder
    ``_q``, so the statement-type patterns never match inside a name.

    Two quoted names are not neutral, and are kept or refused instead:

    * a quoted name followed by ``(`` is a function call —
      ``"read_csv_auto"('/etc/passwd')`` runs — so its bare name is left in
      place for the reader pattern to judge;
    * a quoted name right after ``FROM`` or ``JOIN`` that is not a plain word
      is refused: it is a file or URL the replacement scan would read.

    Token boundaries come from ``duckdb.tokenize``, the engine's own lexer, so
    a quote inside a string literal, a comment or a dollar-quoted string is
    never taken for the start of a name. Text the lexer cannot split is
    refused. A relation after a comma (``FROM a, "x.csv"``) is not checked
    here: the patterns cannot tell it from a select-list column.
    """
    try:
        tokens = duckdb.tokenize(sql)
    except Exception as exc:  # the lexer's errors are not a stable hierarchy
        raise QueryRejected("query rejected: the SQL could not be tokenized") from exc
    if not sql.isascii():
        # The lexer counts bytes of the UTF-8 text and a str is indexed by character. Read as
        # character offsets, every name after an accented letter was cut in the wrong place:
        # a keyword-spelled column was refused, and a quoted file path could go unseen.
        char_at_byte: dict[int, int] = {}
        byte_offset = 0
        for char_offset, char in enumerate(sql):
            char_at_byte[byte_offset] = char_offset
            byte_offset += len(char.encode("utf-8"))
        try:
            tokens = [(char_at_byte[start], kind) for start, kind in tokens]
        except KeyError as exc:  # a token that starts inside a character
            raise QueryRejected("query rejected: the SQL could not be tokenized") from exc

    out: list[str] = []
    copied_to = 0
    previous_word = ""
    for index, (start, kind) in enumerate(tokens):
        next_start = tokens[index + 1][0] if index + 1 < len(tokens) else len(sql)
        if kind == duckdb.token_type.identifier and sql[start] == '"':
            end = _closing_double_quote(sql, start)
            if end < 0 or end >= next_start:
                raise QueryRejected("query rejected: the SQL could not be tokenized")
            name = sql[start + 1:end].replace('""', '"')
            is_call = next_start < len(sql) and sql[next_start] == "("
            if is_call:
                replacement = re.sub(r"\W", "_", name)
            elif previous_word in ("FROM", "JOIN") and not _PLAIN_RELATION_NAME.match(name):
                raise QueryRejected(
                    "query rejected: a quoted relation name must be a plain word"
                )
            else:
                replacement = "_q"
            out.append(sql[copied_to:start])
            out.append(replacement)
            copied_to = end + 1
            previous_word = ""
        else:
            word = sql[start:next_start].split(None, 1)
            previous_word = word[0].upper() if word else ""
    out.append(sql[copied_to:])
    return "".join(out)


def _closing_double_quote(sql: str, start: int) -> int:
    """Index of the quote that closes the identifier opened at ``start``, or -1."""
    i = start + 1
    while True:
        i = sql.find('"', i)
        if i < 0:
            return -1
        if sql.startswith('""', i):
            i += 2
            continue
        return i


def _configure_connection(
    con: duckdb.DuckDBPyConnection, settings: Settings, *, scope: str,
) -> None:
    """
    Configure a fresh DuckDB connection to read ``scope``, the bound object's
    URL, from our S3 endpoint.

    The secret is scoped to that object's URL, not the bucket: every
    organisation's snapshots share the bucket, so an unscoped secret would
    sign a request for any of them. A scope is a prefix match; the
    ``allowed_paths`` of :func:`confine_connection` is what makes the read
    exact.

    ``httpfs`` is NOT in the duckdb Python wheel: the image installs it at
    build time (aran-lake/Dockerfile) and DuckDB autoloads it from there; a
    bare environment autoinstalls it from extensions.duckdb.org on first read.
    The ``excel`` extension is loaded on demand (only when an Excel
    snapshot is being read) — see :func:`bind_snapshot_view`.
    """
    endpoint = settings.s3_endpoint_url
    endpoint_host = endpoint.removeprefix("http://").removeprefix("https://")
    use_ssl = endpoint.startswith("https://")
    url_style = "path"   # Garage / MinIO require path-style

    con.execute(
        f"""
        CREATE SECRET s3_secret (
            TYPE S3,
            KEY_ID {_quote_sql_literal(settings.s3_access_key.get_secret_value())},
            SECRET {_quote_sql_literal(settings.s3_secret_key.get_secret_value())},
            REGION {_quote_sql_literal(settings.s3_region)},
            ENDPOINT {_quote_sql_literal(endpoint_host)},
            URL_STYLE '{url_style}',
            USE_SSL {"true" if use_ssl else "false"},
            SCOPE {_quote_sql_literal(scope)}
        );
        """
    )


# ---------- format-aware view binding ----------


def _quote_sql_literal(s: str) -> str:
    """Single-quote a string for inline embedding in SQL. Doubles inner quotes."""
    return "'" + s.replace("'", "''") + "'"


def _sql_value(v: Any) -> str:
    """Render a Python value as a DuckDB SQL literal for option values."""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, str):
        return _quote_sql_literal(v)
    if v is None:
        return "NULL"
    raise ValueError(f"unsupported format_option value type: {type(v).__name__}")


# Reader-argument whitelists, one per format. A `format_options` key that
# isn't in the set for the snapshot's format is dropped rather than spliced
# into the reader call — see V39: `import.from_postgres` used to write
# `format_options={"lineage": "..."}` on every snapshot it produced, and
# because every entry was rendered as a named argument, that string became
# `read_parquet(uri, lineage = '...')` — an invalid parameter DuckDB refused,
# making every imported snapshot unreadable. `lineage` no longer lives in
# format_options (see handlers.py), but this whitelist is the structural
# guard: whatever wanders into format_options next, only a reader argument
# a `read_*` call actually accepts can reach the SQL.
_PARQUET_READER_OPTIONS = frozenset({
    "binary_as_string", "filename", "file_row_number", "hive_partitioning",
    "union_by_name", "compression",
})
_CSV_READER_OPTIONS = frozenset({
    "header", "delim", "sep", "quote", "escape", "encoding", "columns",
    "all_varchar", "dateformat", "timestampformat", "skip", "null_padding",
    "sample_size", "types", "names", "compression",
})
_JSON_READER_OPTIONS = frozenset({
    "format", "records", "columns", "auto_detect", "sample_size",
    "maximum_object_size", "compression", "dateformat", "timestampformat",
    "map_inference_threshold",
})
_EXCEL_READER_OPTIONS = frozenset({"sheet", "range", "header", "all_varchar"})

# The reader options Aran's own query engine uses, so freyja's profiles of a
# snapshot describe the columns a query reads. ``header`` states that the file
# has a header line, where the sniffer guesses "no header" when the header
# cells look like data; ``sample_size=-1`` decides a CSV column's type and a
# JSON document's keys over the whole file, where the default sample of 20 480
# rows failed a read on a later text cell and dropped a key first seen later.
# ``map_inference_threshold=-1`` keeps one column per JSON key: read over the
# whole file, keys present in few records made DuckDB fold every record into
# one MAP column, which no wrapper naming a key can bind to.
_CSV_READER_DEFAULTS: dict[str, Any] = {"header": True, "sample_size": -1}
_JSON_READER_DEFAULTS: dict[str, Any] = {"sample_size": -1, "map_inference_threshold": -1}


def _with_defaults(defaults: dict[str, Any], options: dict[str, Any]) -> dict[str, Any]:
    """``options`` over ``defaults``: an explicit key of the same name, in any case, wins."""
    explicit = {k.lower() for k in options}
    merged = {k: v for k, v in defaults.items() if k not in explicit}
    merged.update(options)
    return merged


def _options_to_args(
    options: dict[str, Any], allowed: frozenset[str], *, snapshot_id: Any = None,
) -> str:
    """
    Render ``format_options`` as DuckDB function arguments, restricted to
    ``allowed`` — the known reader arguments for the snapshot's format.

    A key outside ``allowed`` is dropped with a WARN naming the key, never
    spliced into the reader call (V39). Keys with ``None`` values are
    skipped. Keys are quoted as identifiers (lowercased; DuckDB option names
    are case-insensitive).
    """
    parts: list[str] = []
    for k, v in options.items():
        if k.lower() not in allowed:
            log.warning(
                "format_options: dropping key not in the reader whitelist",
                key=k, snapshot_id=snapshot_id,
            )
            continue
        if v is None:
            continue
        parts.append(f"{k.lower()} = {_sql_value(v)}")
    return ", ".join(parts)


def _read_call_for_snapshot(snapshot: Snapshot, uri: str) -> str:
    """
    Build the DuckDB ``read_*('uri', opts...)`` call appropriate for the
    snapshot's content_type. Applies any ``format_options`` as named
    arguments.

    Raises :class:`UnsupportedFormat` if the content_type isn't recognized.
    """
    ct = normalize_content_type(snapshot.content_type)
    opts = dict(snapshot.format_options or {})
    uri_lit = _quote_sql_literal(uri)

    if ct in PARQUET_TYPES:
        args = _options_to_args(opts, _PARQUET_READER_OPTIONS, snapshot_id=snapshot.id)
        return f"read_parquet({uri_lit}{', ' + args if args else ''})"

    if ct in CSV_TYPES:
        # Common keys: header (bool), delim (str), quote (str), escape (str),
        # encoding (str), columns (struct), all_varchar (bool).
        opts = _with_defaults(_CSV_READER_DEFAULTS, opts)
        args = _options_to_args(opts, _CSV_READER_OPTIONS, snapshot_id=snapshot.id)
        return f"read_csv_auto({uri_lit}{', ' + args if args else ''})"

    if ct in JSON_TYPES:
        # read_json with auto_detect; format_options can set format='array'
        # or 'newline_delimited', records, columns, etc.
        opts = _with_defaults(_JSON_READER_DEFAULTS, opts)
        args = _options_to_args(opts, _JSON_READER_OPTIONS, snapshot_id=snapshot.id)
        return f"read_json({uri_lit}{', ' + args if args else ''})"

    if ct in EXCEL_TYPES:
        # Excel is read via the `excel` extension. Common option: sheet.
        args = _options_to_args(opts, _EXCEL_READER_OPTIONS, snapshot_id=snapshot.id)
        return f"read_xlsx({uri_lit}{', ' + args if args else ''})"

    raise UnsupportedFormat(
        f"snapshot {snapshot.id} has unsupported content_type {snapshot.content_type!r}; "
        f"supported: parquet, csv, json/ndjson, xlsx"
    )


def snapshot_uri(snapshot: Snapshot, bucket: str) -> str:
    """The URL the ``snapshot`` view reads, and the only one its connection may."""
    return f"s3://{bucket}/{snapshot.object_key}"


def needs_excel_extension(snapshot: Snapshot) -> bool:
    return normalize_content_type(snapshot.content_type) in EXCEL_TYPES


def bind_snapshot_view(
    con: duckdb.DuckDBPyConnection,
    snapshot: Snapshot,
    *,
    bucket: str,
) -> None:
    """
    Bind the given snapshot to the view ``snapshot`` on the connection.
    Synchronous (caller wraps in ``asyncio.to_thread`` if they're in async
    context).
    """
    if needs_excel_extension(snapshot):
        # Every time: LOAD is per connection and every query opens a fresh one. A process-wide
        # "already loaded" set keyed on id(con) could only ever hit on a closed connection's
        # recycled address, and then skipped the LOAD read_xlsx needs. INSTALL is a no-op once
        # the extension is on disk.
        con.execute("INSTALL excel; LOAD excel;")
    uri = snapshot_uri(snapshot, bucket)
    read_call = _read_call_for_snapshot(snapshot, uri)
    con.execute(f"CREATE OR REPLACE VIEW snapshot AS SELECT * FROM {read_call}")  # noqa: S608 — internal identifiers, not caller input


def confine_connection(
    con: duckdb.DuckDBPyConnection, bound_uri: str, *, temp_directory: str,
) -> None:
    """
    Limit the connection to the one object it has bound, then lock its
    configuration, so the caller's SQL can read no other object, local file
    or URL, and cannot undo either setting.

    Called after the view is bound and every extension the read needs is
    loaded: once this has run, a LOAD or an autoload is refused.

    ``enable_external_access=false`` with ``allowed_paths``, not
    ``disabled_filesystems='LocalFileSystem'``: the latter also stops DuckDB
    from spilling to its temporary directory, so a query larger than memory
    fails, and it leaves http(s) URLs readable.

    ``temp_directory`` must be private to this connection. With external
    access off DuckDB still lets the connection read its temporary directory,
    and the default one (``.tmp`` under the working directory) is shared by
    every query in the process: the caller's SQL could read another query's
    spilled rows there.
    """
    con.execute(f"SET temp_directory={_quote_sql_literal(temp_directory)}")
    con.execute(f"SET allowed_paths=[{_quote_sql_literal(bound_uri)}]")
    con.execute("SET enable_external_access=false")
    con.execute("SET lock_configuration=true")


class QueryInterrupter:
    """
    Lets the coroutine awaiting a query stop the DuckDB connection a worker
    thread runs it on.

    Cancelling the awaiting task does not stop the thread: ``asyncio.to_thread``
    cannot, so a timed-out query would keep scanning and keep a worker of the
    shared default executor, which every object-store call also uses.
    ``interrupt`` may come before the worker has opened its connection or
    between two of its statements; the worker then stops before the next one.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._con: duckdb.DuckDBPyConnection | None = None
        self._interrupted = False

    def interrupt(self) -> None:
        with self._lock:
            self._interrupted = True
            if self._con is not None:
                self._con.interrupt()

    def _attach(self, con: duckdb.DuckDBPyConnection) -> None:
        with self._lock:
            self._con = con
        self._raise_if_interrupted()

    def _raise_if_interrupted(self) -> None:
        # DuckDB drops an interrupt that lands between two statements, so the
        # worker looks again before each one that can run long.
        if self._interrupted:
            raise duckdb.InterruptException("query interrupted")

    def _detach(self) -> None:
        with self._lock:
            self._con = None


async def run_sql_against_snapshot(
    *,
    snapshot: Snapshot,
    sql: str,
    settings: Settings,
    row_limit: int,
    interrupter: QueryInterrupter | None = None,
) -> pa.Table:
    """
    Execute ``sql`` against ``snapshot``. The view ``snapshot`` is bound
    using format-aware dispatch before execution.

    ``row_limit`` is applied as a LIMIT *outside* the user's SQL — the
    stricter of the two caps wins.
    """
    _screen_sql(sql)

    def _run() -> pa.Table:
        with tempfile.TemporaryDirectory(prefix="aran-lake-query-") as spill:
            return _run_in(spill)

    def _run_in(spill: str) -> pa.Table:
        con = duckdb_session.connect()
        try:
            if interrupter is not None:
                interrupter._attach(con)
            uri = snapshot_uri(snapshot, settings.s3_bucket)
            _configure_connection(con, settings, scope=uri)
            bind_snapshot_view(con, snapshot, bucket=settings.s3_bucket)
            confine_connection(con, uri, temp_directory=spill)
            wrapped = f"SELECT * FROM ({sql}) AS _cap LIMIT {row_limit + 1}"  # noqa: S608 — running caller SQL is this endpoint's purpose; confined above
            if interrupter is not None:
                interrupter._raise_if_interrupted()
            tbl = con.execute(wrapped).fetch_arrow_table()
            if tbl.num_rows > row_limit:
                tbl = tbl.slice(0, row_limit)
                meta = dict(tbl.schema.metadata or {})
                meta[b"aran_lake_row_limit_hit"] = b"true"
                tbl = tbl.replace_schema_metadata(meta)
            return tbl
        finally:
            if interrupter is not None:
                interrupter._detach()
            con.close()

    return await asyncio.to_thread(_run)


def arrow_table_to_ipc(table: pa.Table) -> bytes:
    """Serialize an Arrow Table to the Arrow IPC stream format."""
    sink = pa.BufferOutputStream()
    with pa.ipc.new_stream(sink, table.schema) as writer:
        writer.write_table(table)
    buf = sink.getvalue()
    return buf.to_pybytes()


def row_limit_hit(table: pa.Table) -> bool:
    """Did the query hit the row-cap?"""
    meta = table.schema.metadata or {}
    return meta.get(b"aran_lake_row_limit_hit") == b"true"
