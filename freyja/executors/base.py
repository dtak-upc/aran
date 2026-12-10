"""
QueryExecutor protocol.

The single boundary between FREYJA's profiling algorithm and the thing
that runs SQL for it. Two implementations live alongside this module, both
over ``WrapperBoundExecutor`` (``_bound.py``), which holds the wrapper
substitution and the fetch methods they share:

* ``LakeQueryExecutor`` — POSTs queries to ``aran-lake``'s
  ``/api/query`` endpoint and parses the Arrow IPC response.
* ``ScanQueryExecutor`` — runs them on a private, in-process DuckDB
  connection whose ``snapshot`` view is bound to one federated scan.

The protocol stays a protocol on purpose: the profiler composes SQL, hands
it to the executor, and consumes the result, knowing nothing about where it
ran. A ``LocalDuckDBExecutor`` for research
mode (a folder of CSVs on disk) also lived here and was deleted on
2026-08-27 — nothing imported it, and the standalone workflow it was
written for does not exist in this repository. Re-adding one is a file, not
a redesign, which is the property this boundary is here to keep.

Concurrency note: ``fetch_row``/``fetch_table`` may be called from
multiple threads — the profiler may fan out per-column queries with a
small thread pool. The lake executor is naturally thread-safe
(httpx.Client is); the scan executor's DuckDB connection is not, so it
serializes every query through its own lock, as any implementation over
such a handle must.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Protocol, runtime_checkable


@runtime_checkable
class QueryExecutor(Protocol):
    """
    Minimal query interface.

    ``fetch_row``     — one-row result, returned as a dict keyed by alias.
                        Used for scalar aggregates.
    ``fetch_table``   — multi-row result, returned as list[dict]. Used
                        for the (rare) cases where we need raw rows
                        (e.g., the column-listing query).
    ``fetch_columns`` — the bound relation's columns, as ``DESCRIBE``
                        reports them (the wrapper's output columns
                        when a wrapper is bound).

    All implementations must accept SQL with the table reference written
    as ``snapshot`` (matching aran-lake's view-binding contract): every
    implementation binds a view of that name — the lake over the
    snapshot, the scan executor over its federated scan.
    """

    def fetch_row(self, sql: str) -> Mapping[str, Any]:
        ...

    def fetch_table(self, sql: str) -> list[Mapping[str, Any]]:
        ...

    def fetch_columns(self) -> list[tuple[str, str]]:
        """Return ``[(column_name, sql_type), ...]`` for the bound snapshot."""
        ...
