"""
The MIME types the lake can read, one set per format.

Two readers dispatch on a snapshot's ``content_type``: the upload screen
(``api.snapshots._validate_format_options``, which picks the options model)
and the query runner (``duckdb_runner._read_call_for_snapshot``, which picks
the DuckDB reader). Each used to carry its own copy of these sets; a type in
one copy only would be validated at upload and refused at query time, or read
at query time with ``format_options`` nothing validated.

``alembic/versions/003`` keeps a third copy on purpose: a migration must not
change meaning when this module does.
"""
from __future__ import annotations

PARQUET_TYPES = frozenset({
    "application/vnd.apache.parquet",
    "application/x-parquet",
    "application/parquet",
})
CSV_TYPES = frozenset({
    "text/csv",
    "application/csv",
    "text/tab-separated-values",
})
JSON_TYPES = frozenset({
    "application/x-ndjson",
    "application/jsonl",
    "application/json",  # treated as NDJSON; explicit array-of-objects via format_options
})
EXCEL_TYPES = frozenset({
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
})


def normalize_content_type(content_type: str | None) -> str:
    """The bare, lower-cased MIME type: parameters such as ``; charset=…`` dropped."""
    return (content_type or "").lower().split(";", 1)[0].strip()
