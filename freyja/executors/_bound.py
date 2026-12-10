"""
WrapperBoundExecutor — the half of a ``QueryExecutor`` both implementations
share.

``LakeQueryExecutor`` and ``ScanQueryExecutor`` differ in where a query runs
(the lake's ``/api/query``, or a private DuckDB connection over a federated
scan), in the error each raises, and in what ``close`` releases. Everything
between the profiler's ``snapshot``-shaped SQL and that one call — the
wrapper substitution, the one-row contract, the cached ``DESCRIBE`` and its
collision check — lives here once, for the reason ``binding.py`` exists: two
copies of it would drift.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Mapping
from typing import Any, Self

import pyarrow as pa

from freyja.executors.binding import reject_colliding_columns, substitute_wrapper


class WrapperBoundExecutor(ABC):
    """
    A subclass's ``__init__`` sets ``_resolved_wrapper_sql`` (from
    ``resolve_wrapper_sql``, ``None`` when no wrapper is bound) and
    ``_schema_cache = None``. Construction stays per class because each
    resolves the wrapper before allocating anything a rejection would leak.
    """

    _resolved_wrapper_sql: str | None
    _schema_cache: list[tuple[str, str]] | None

    @abstractmethod
    def _query_arrow(self, sql: str) -> pa.Table:
        """Run ``sql`` exactly as given, raising the implementation's own error."""

    @abstractmethod
    def close(self) -> None: ...

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def fetch_row(self, sql: str) -> Mapping[str, Any]:
        # fetch_row/fetch_table carry the profiler's generic,
        # ``snapshot``-shaped SQL, so they redirect it to the bound wrapper's
        # output (a no-op when none is bound). fetch_columns does not: it
        # builds its own DESCRIBE over already-resolved wrapper SQL, which
        # legitimately contains the bare word ``snapshot`` meant to survive
        # untouched to the engine, and re-substituting would double it.
        table = self._query_arrow(substitute_wrapper(sql, self._resolved_wrapper_sql))
        if table.num_rows == 0:
            return {}
        # to_pydict is cheap for a one-row table; gives us native Python
        # scalars (ints, floats, strings, datetimes) instead of pyarrow
        # scalars. Keeps the metric post-processing simple.
        return {name: col[0] for name, col in table.to_pydict().items()}

    def fetch_table(self, sql: str) -> list[Mapping[str, Any]]:
        table = self._query_arrow(substitute_wrapper(sql, self._resolved_wrapper_sql))
        return table.to_pylist()

    def fetch_columns(self) -> list[tuple[str, str]]:
        # ``DESCRIBE snapshot`` — or, with a wrapper bound,
        # ``DESCRIBE (<resolved wrapper sql>)``, which reports the WRAPPER's
        # output columns. That's what makes column selection downstream
        # (_select_columns in profiler.py) profile the wrapper's output
        # instead of the raw snapshot's.
        #
        # Built directly here rather than via substitute_wrapper/fetch_table:
        # DESCRIBE does not accept a trailing alias after a parenthesized
        # query (confirmed against DuckDB directly — `DESCRIBE (...) AS x`
        # is a parse error, `DESCRIBE (...)` is not), so the wrapper form
        # below intentionally omits the alias substitute_wrapper would add.
        #
        # We cache so subsequent calls within the same profile run are free.
        if self._schema_cache is not None:
            return self._schema_cache
        describe_sql = (
            f"DESCRIBE ({self._resolved_wrapper_sql})"
            if self._resolved_wrapper_sql is not None
            else "DESCRIBE snapshot"
        )
        rows = self._query_arrow(describe_sql).to_pylist()
        # DuckDB's DESCRIBE returns columns named: column_name,
        # column_type, null, key, default, extra.
        columns = [(r["column_name"], r["column_type"]) for r in rows]
        if self._resolved_wrapper_sql is not None:
            # A collision would corrupt the composed metrics SQL into a
            # bind error whose "column ... not found" message is exactly
            # the substring execute_profile's error-mapping heuristic uses
            # to (wrongly) report a missing *snapshot* — see binding.py.
            reject_colliding_columns(columns)
        self._schema_cache = columns
        return self._schema_cache
