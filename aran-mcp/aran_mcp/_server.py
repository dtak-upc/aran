"""The MCP surface over Aran data products.

Two tools and one resource template. Small on purpose: every entry here is a
contract an agent may come to depend on, and the cheapest time to not have a
tool is before it exists.

There is deliberately no tool that writes. ``materialize`` is a POST needing
``FULL`` scope, and an agent re-materializing a product is a write nobody asked
for. There is also no arbitrary-OQL tool: serving *products* rather than the
live catalog is what pins the schema version, and an OQL escape hatch would give
that away while looking like a convenience.
"""

from __future__ import annotations

import functools
import json
import logging
from importlib.resources import files

import httpx
from mcp.server import MCPServer
from mcp.types import CallToolResult, TextContent

from aran_client.errors import AranAuthError, AranError, AranHttpError

from ._products import AmbiguousProduct, ProductCatalog, ProductNotFound
from ._version import __version__

#: Bound on rows returned in one call. An agent's context is the scarce resource
#: here, not Aran's ability to serve rows.
MAX_LIMIT = 500
DEFAULT_LIMIT = 20

log = logging.getLogger(__name__)

# The codes this server gives a failure Aran did not name, beside the remedy of each. Aran's own
# codes take their remedy from its register (error-codes.json, a copy of the server's).
PRODUCT_NOT_FOUND = "PRODUCT_NOT_FOUND"
PRODUCT_NAME_AMBIGUOUS = "PRODUCT_NAME_AMBIGUOUS"
TOKEN_REFUSED = "TOKEN_REFUSED"  # noqa: S105 - an error code, not a credential
ARAN_UNREACHABLE = "ARAN_UNREACHABLE"
ARAN_TIMED_OUT = "ARAN_TIMED_OUT"
REQUEST_FAILED = "REQUEST_FAILED"
TOOL_FAILED = "TOOL_FAILED"
REMEDIES = {
    PRODUCT_NOT_FOUND: "Call list_products and ask for one of the names or ids it lists.",
    PRODUCT_NAME_AMBIGUOUS: "Ask for the product by one of the ids in the message.",
    TOKEN_REFUSED: "Check ARAN_TOKEN: it must be an API token that has not expired or been "
                   "revoked, of an account that can read the product's project.",
    ARAN_UNREACHABLE: "Check that Aran is running and that ARAN_URL points at it, then try again.",
    ARAN_TIMED_OUT: "Try again later, or ask for fewer rows; Aran is up but this answer took too long.",
    REQUEST_FAILED: "Try again; if it keeps failing, ask whoever runs Aran to check its log.",
    TOOL_FAILED: "Try again; if it keeps failing, give the MCP server's log to whoever runs it.",
}

INSTRUCTIONS = """\
Aran serves *data products*: named, curated query results over an integrated model \
built from heterogeneous sources (relational databases, CSV, JSON).

Each product records the schema version it was defined against; a refresh re-runs it \
under the schema active then, so its rows can change between refreshes. Call \
list_products first to see what exists, then read_product to get rows. A product marked \
stale is readable, but a newer schema version has been promoted since its snapshot was \
built. A product whose status is MATERIALIZING or FAILED is readable too: its rows are \
those of its previous build, dated by materializedAt.\
"""


@functools.lru_cache(maxsize=1)
def _register_remedies() -> dict[str, str]:
    text = files("aran_mcp").joinpath("error-codes.json").read_text(encoding="utf-8")
    return {entry["code"]: entry["remedy"] for entry in json.loads(text)["codes"]}


def _timed_out(cause: BaseException | None) -> bool:
    """A timeout after the connection opened: a connect timeout is an unreachable Aran."""
    return isinstance(cause, httpx.TimeoutException) and not isinstance(cause, httpx.ConnectTimeout)


def tool_failure(exc: Exception) -> CallToolResult:
    """One failed tool call: marked as an error, its text one object an agent can parse.

    Raising instead would reach the agent as ``Error executing tool …`` followed by free text,
    which it can neither branch on nor parse, and for anything but a ToolError not even the
    reason.
    """
    if isinstance(exc, (ProductNotFound, AmbiguousProduct)):
        code = PRODUCT_NOT_FOUND if isinstance(exc, ProductNotFound) else PRODUCT_NAME_AMBIGUOUS
        message = str(exc)
    elif isinstance(exc, AranHttpError):
        default = TOKEN_REFUSED if isinstance(exc, AranAuthError) else REQUEST_FAILED
        code, message = exc.error_code or default, exc.detail
    elif isinstance(exc, AranError) and _timed_out(exc.__cause__):
        # The SDK words every transport failure as "could not reach Aran"; past a connection that
        # opened, that would send the agent to check ARAN_URL when Aran is only slow.
        code, message = ARAN_TIMED_OUT, "Aran accepted the request but did not answer in time."
    elif isinstance(exc, AranError):
        code = ARAN_UNREACHABLE if isinstance(exc.__cause__, httpx.HTTPError) else REQUEST_FAILED
        message = str(exc)
    else:
        # A fault of this server: its text is not written for the agent, so the log keeps it.
        log.exception("an MCP tool failed")
        code, message = TOOL_FAILED, "The tool failed inside the MCP server."
    failure = {"code": code, "message": message}
    remedy = REMEDIES.get(code) or _register_remedies().get(code)
    if remedy:
        failure["remedy"] = remedy
    return CallToolResult(content=[TextContent(type="text", text=json.dumps(failure, indent=2))],
                          is_error=True)


def build_server(catalog: ProductCatalog, *, name: str = "aran") -> MCPServer:
    """Wire the catalog into an MCP server.

    Takes the catalog rather than a connection so tests can drive it against a stub
    without the server knowing anything about how Aran is reached.
    """
    server = MCPServer(
        name=name,
        title="Aran data products",
        version=__version__,
        instructions=INSTRUCTIONS,
    )

    @server.tool(
        name="list_products",
        title="List Aran data products",
        description=(
            "List the data products this token can read. Returns each product's name, "
            "id, description, row count, the schema version it was defined against, its "
            "status and whether its snapshot is stale. A product whose status is "
            "MATERIALIZING or FAILED is still served from its previous build."
        ),
    )
    def list_products() -> str:
        # A failure is returned rather than raised (see tool_failure); the annotation stays str,
        # which is what the success advertises as its output schema.
        try:
            products = catalog.list_products()
        except Exception as exc:
            return tool_failure(exc)  # type: ignore[return-value]
        return json.dumps(
            {
                "count": len(products),
                "products": [
                    {
                        "id": p.id,
                        "name": p.name,
                        "description": p.description,
                        "rowCount": p.row_count,
                        "schemaVersionId": p.schema_version_id,
                        "status": p.status,
                        "stale": p.is_stale,
                        "materializedAt": p.materialized_at,
                    }
                    for p in products
                ],
            },
            indent=2,
        )

    @server.tool(
        name="read_product",
        title="Read rows from an Aran data product",
        description=(
            "Fetch rows from a data product, by name or id. Returns column names and "
            f"rows, at most {MAX_LIMIT} at a time."
        ),
    )
    def read_product(product: str, limit: int = DEFAULT_LIMIT) -> str:
        # Clamp rather than reject: an agent asking for 10_000 rows wants as many as it
        # can have, and failing the call teaches it nothing it can act on.
        effective = max(1, min(int(limit), MAX_LIMIT))
        try:
            resolved = catalog.resolve(product)
            payload = catalog.preview(resolved, effective)
        except Exception as exc:
            return tool_failure(exc)  # type: ignore[return-value]
        served = payload.get("rows", []) or []
        # Bounded here as well as upstream: an Aran that predates V37 gap 3's fix served a
        # VIRTUAL product's whole 1,000-row page whatever `limit` said, and every surplus row
        # lands in the agent's context.
        rows = served[:effective]
        has_more = payload.get("hasMore")
        truncated = has_more if isinstance(has_more, bool) and len(served) <= effective \
            else len(served) >= effective
        return json.dumps(
            {
                "product": resolved.name,
                "id": resolved.id,
                "schemaVersionId": resolved.schema_version_id,
                "status": resolved.status,
                "stale": resolved.is_stale,
                "materializedAt": resolved.materialized_at,
                "columns": payload.get("headerNames") or payload.get("headers") or [],
                "columnIris": payload.get("headers") or [],
                "rowCount": len(rows),
                "truncated": truncated,
                "rows": rows,
            },
            indent=2,
        )

    @server.resource(
        "aran://product/{product}",
        name="aran-data-product",
        title="Aran data product definition",
        description=(
            "The contract of one data product: the OQL that defines it, the schema "
            "version it was defined against, and its freshness. Not its rows — use read_product."
        ),
        mime_type="application/json",
    )
    def product_definition(product: str) -> str:
        try:
            resolved = catalog.resolve(product)
        except (ProductNotFound, AmbiguousProduct) as exc:
            return json.dumps({"error": str(exc)}, indent=2)
        return json.dumps(
            {
                "id": resolved.id,
                "name": resolved.name,
                "description": resolved.description,
                "oql": resolved.oql,
                "schemaVersionId": resolved.schema_version_id,
                "status": resolved.status,
                "stale": resolved.is_stale,
                "rowCount": resolved.row_count,
                "materializedAt": resolved.materialized_at,
            },
            indent=2,
        )

    return server
