"""
LakeQueryExecutor — aran-lake adapter.

Talks to ``aran-lake``'s ``POST /api/query`` endpoint, sends SQL,
parses the Arrow IPC response. This is FREYJA's only contact point
with the lake.

The lake's ``/api/query`` answers Arrow IPC only, because it preserves
DuckDB-inferred types (decimals, timestamps, lists) that a text format
would lose, compactly and zero-copy into pyarrow. We accept the extra
dependency on pyarrow for the type fidelity.

Auth: bearer token in the ``Authorization`` header, tenant in
``X-Tenant-Id``. Actor (the human user, for audit) and the correlation
id of the Aran request behind the call are optional, and forwarded as
``X-Actor-Id`` and ``X-Correlation-ID`` when Aran sent them. FREYJA
gets its own bearer (per-caller secret in the lake's
``SHARED_SECRETS`` map) so the lake's audit log can distinguish
FREYJA queries from Aran queries.

Multiple snapshots: a ``LakeQueryExecutor`` is *bound to one snapshot*
for its lifetime. The lake's view-binding contract resolves
``snapshot`` in user SQL to that snapshot's bytes. To profile a
different snapshot, construct a different executor (cheap — the
underlying ``httpx.Client`` can be shared via ``client=``).

Wrapper-output profiling (Phase 3B, §3.1): construct with ``wrapper_sql``
and every query the profiler composes against ``snapshot`` is redirected
to run against the wrapper's OUTPUT instead — the lake is not told
anything new and gets no code change. ``wrapper_sql`` carries Aran's
``${SNAPSHOT}`` placeholder (the same one ``QueryEngineOperator``
resolves for query execution, and ``WrapperSqlValidator`` requires the
FROM clause to be alone); this executor resolves that placeholder to the
bare identifier ``snapshot`` — the lake's own bound view name — and then
substitutes that resolved text, parenthesized as a derived table, for
every bare ``snapshot`` reference the profiler's SQL builders emit. The
lake still binds ``snapshot`` from the physical parquet exactly as
before and sees the same kind of SQL string on the same endpoint. The
wrapper SQL is user-written, though, so this does put caller SQL on the
lake's endpoint: the lake's regex screen is only depth, and what bounds the
statement is the lake confining its DuckDB connection to the bound
snapshot before it runs. Absent ``wrapper_sql``, none of
this fires: SQL passes through byte-identical to before this feature
existed.
"""
from __future__ import annotations

import io
import os
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx
import pyarrow.ipc as ipc

from freyja import trace
from freyja.executors._bound import WrapperBoundExecutor

# The substitution machinery — pattern, collision guard, ${SNAPSHOT}
# resolution — lives in freyja/executors/binding.py, shared with the
# federated scan executor. WrapperSqlRejected is re-exported here because
# it predates the split and callers import it from this module.
from freyja.executors.binding import (
    WrapperSqlRejected,
    resolve_wrapper_sql,
)

__all__ = [
    "LakeConfig",
    "LakeQueryError",
    "LakeQueryExecutor",
    "WrapperSqlRejected",
]

_ARROW_MIME = "application/vnd.apache.arrow.stream"


@dataclass(frozen=True, slots=True)
class LakeConfig:
    """Static config for talking to the lake. One per FREYJA process."""

    endpoint: str
    bearer_token: str
    timeout_seconds: float = 60.0

    @classmethod
    def from_env(cls) -> LakeConfig:
        return cls(
            endpoint=os.environ["ARAN_LAKE_URL"].rstrip("/"),
            bearer_token=os.environ["ARAN_LAKE_FREYJA_SECRET"],
            timeout_seconds=float(os.environ.get("ARAN_LAKE_TIMEOUT", "60")),
        )


class LakeQueryError(RuntimeError):
    """Raised when the lake returns a non-2xx, or the result can't be parsed."""


class LakeQueryExecutor(WrapperBoundExecutor):
    """
    Implements ``QueryExecutor`` against a single snapshot in aran-lake.

    Reusing a single ``httpx.Client`` across executors is recommended
    (HTTP/2 connection reuse, keep-alive). Pass it in via ``client=``;
    otherwise one is created lazily and closed in ``close()``.
    """

    def __init__(
        self,
        config: LakeConfig,
        tenant_id: UUID,
        snapshot_id: UUID,
        *,
        actor_id: UUID | None = None,
        correlation_id: str | None = None,
        client: httpx.Client | None = None,
        row_limit: int | None = None,
        wrapper_sql: str | None = None,
    ) -> None:
        # ${SNAPSHOT} is Aran's placeholder for "the bound view" in stored
        # wrapper SQL (WrapperSqlValidator / QueryEngineOperator, Java side).
        # Here "the bound view" is the lake's own `snapshot` view, so
        # resolving it is just one substitution — the lake still does the
        # actual binding, unchanged. Resolved (and semicolon-checked) before
        # any resource is allocated (the httpx.Client below) so a rejected
        # wrapper_sql never leaks an owned client.
        self._resolved_wrapper_sql = resolve_wrapper_sql(wrapper_sql)
        self._config = config
        self._tenant_id = str(tenant_id)
        self._snapshot_id = str(snapshot_id)
        self._actor_id = str(actor_id) if actor_id else None
        self._correlation_id = correlation_id
        self._owned_client = client is None
        self._client = client or httpx.Client(timeout=config.timeout_seconds)
        self._row_limit = row_limit
        self._schema_cache: list[tuple[str, str]] | None = None

    def close(self) -> None:
        if self._owned_client:
            self._client.close()

    # -- internals ----------------------------------------------------

    def _query_arrow(self, sql: str):
        headers = {
            "Authorization": f"Bearer {self._config.bearer_token}",
            "X-Tenant-Id": self._tenant_id,
            "Accept": _ARROW_MIME,
        }
        if self._actor_id is not None:
            headers["X-Actor-Id"] = self._actor_id
        if self._correlation_id is not None:
            headers[trace.HEADER] = self._correlation_id

        body: dict[str, Any] = {"snapshot_id": self._snapshot_id, "sql": sql}
        if self._row_limit is not None:
            body["row_limit"] = self._row_limit

        try:
            resp = self._client.post(
                f"{self._config.endpoint}/api/query",
                json=body,
                headers=headers,
            )
        except httpx.HTTPError as e:
            raise LakeQueryError(f"transport error talking to lake: {e}") from e

        if resp.status_code >= 400:
            # The lake returns JSON error bodies; surface them.
            try:
                detail = resp.json().get("detail", resp.text)
            except Exception:
                detail = resp.text
            raise LakeQueryError(
                f"lake returned {resp.status_code}: {detail}"
            )

        if resp.headers.get("X-Aran-Lake-Row-Limit-Hit", "").lower() == "true":
            # Caller probably wants to know. For profile queries this
            # would be alarming — they're aggregates returning one row.
            # Surface it as a warning via the exception channel; the
            # operator catches and decides what to do.
            raise LakeQueryError(
                "row limit hit on profile query — query was probably wrong"
            )

        try:
            return ipc.open_stream(io.BytesIO(resp.content)).read_all()
        except Exception as e:
            raise LakeQueryError(f"failed to parse Arrow IPC response: {e}") from e
