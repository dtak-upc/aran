"""
The SQL freyja sends is SQL the lake accepts.

Freyja composes its profiling statements and the lake screens every statement
it is sent, and each side's own tests passed while the pair failed: the lake's
screen matched statement types inside freyja's double-quoted column names, so
one header spelled ``Export Value``, ``load`` or ``Update Date`` cost a dataset
its whole profile (no row count, no distinct counts, no join evidence). This
runs the statements freyja builds through the screen the lake runs.
"""
from __future__ import annotations

from freyja.profiling.metrics import (
    ColumnSpec,
    DistributionAndCommonMetrics,
    ScalarMetrics,
)

from aran_lake.query.duckdb_runner import _screen_sql

# Ordinary headers that spell a statement type or a reader, plus one with a
# quote in it.
AWKWARD_HEADERS = [
    "Export Value",
    "load",
    "Copy",
    "Update Date",
    "Drop Rate",
    "import",
    "Created",
    "read_csv",
    'say "hi"',
]


def _columns() -> list[ColumnSpec]:
    return [
        ColumnSpec(name=name, index=i, sql_type="VARCHAR")
        for i, name in enumerate(AWKWARD_HEADERS)
    ]


def test_the_lake_screen_passes_freyjas_scalar_profile_statements() -> None:
    statements = ScalarMetrics.build_queries(_columns())
    assert statements, "freyja built no statement for a non-empty column list"
    for sql, _ in statements:
        _screen_sql(sql)  # raises QueryRejected on a refusal


def test_the_lake_screen_passes_freyjas_per_column_statements() -> None:
    for column in _columns():
        _screen_sql(DistributionAndCommonMetrics.build_query(column))
