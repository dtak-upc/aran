"""HTTP connection to an Aran server.

The transport is deliberately boring: ``POST /api/query/export`` with
``{"projectId": ..., "oql": ..., "format": "PARQUET"}``, streamed back as a file. That endpoint
already runs the same ``materialize-oql`` operation a data product runs — same
planner, same constraint enforcement, **no row cap** — so the notebook gets the
whole answer rather than the workbench's 1,000-row page.

Parquet rather than a bespoke Arrow endpoint: the server writes parquet today,
pyarrow reads it without a copy on the client side, and adding an Arrow-IPC
producer to the Java side buys streaming, not correctness. When that lands this
module gains a format, not a rewrite.
"""

from __future__ import annotations

import os
import re
import tempfile
from collections.abc import Mapping
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from ._result import QueryResult, remove_quietly
from .errors import (
    AranAuthError,
    AranConfigurationError,
    AranError,
    AranInsecureTransportError,
    AranQueryError,
    AranServerError,
)

__all__ = ["Connection", "connect", "default_connection", "query"]

_TOKEN_PREFIX = "aran_pat_"
_EXPORT_PATH = "/api/query/export"
_POLICY_PATH = "/api/auth/policy"
_PROJECTS_PATH = "/api/projects"
# Only the dashed form, which the server writes. uuid.UUID would also take 32 bare hex
# characters, which is also a valid handle; a handle never holds "-", so this cannot.
_PROJECT_ID = re.compile(r"[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
_ROW_COUNT_HEADER = "X-Aran-Row-Count"

#: How this client presents its credential, in the server's own vocabulary.
_SDK_AUTH_METHOD = "api-token-bearer"

_default: Connection | None = None


class Connection:
    """A configured, reusable connection to one Aran server.

    The tenant is **not** a parameter. It is carried by the token: the server
    resolves the tenant from the token's owner and enforces it per request, so a
    client-supplied tenant could only ever disagree with the authoritative one.

    The project **is**: each project has a schema of its own, so a query names
    the project whose schema it reads. ``project_id`` here is the default for
    every query on this connection; a query's own ``project_id`` overrides it.
    Either may be the project's id or its handle — the name its JDBC catalog and
    Iceberg warehouse carry — which is resolved to the id once, from the list of
    projects the token can read.
    """

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        timeout: float = 300.0,
        verify: Any = True,
        allow_insecure: bool = False,
        client: httpx.Client | None = None,
        project_id: str | None = None,
    ):
        if not base_url:
            raise AranConfigurationError("base_url is required (or set ARAN_URL).")
        if not token:
            raise AranConfigurationError("token is required (or set ARAN_TOKEN).")
        _check_transport(base_url, allow_insecure)

        self.base_url = base_url.rstrip("/")
        self.project_id = project_id or None
        self._project_ids: dict[str, str] | None = None
        self._token = token
        self._owns_client = client is None
        self._client = client or httpx.Client(
            base_url=self.base_url,
            timeout=timeout,
            verify=verify,
            headers={"Authorization": f"Bearer {token}"},
        )

    @property
    def token_prefix(self) -> str:
        """The token's public prefix, safe to print — never the whole secret."""
        return self._token[: len(_TOKEN_PREFIX) + 6]

    def execute(self, oql: str, *, format: str = "parquet",
                project_id: str | None = None) -> QueryResult:
        """Run ``oql`` over one project's schema and return the undecoded result.

        A long query is normal here; the server caps nothing.
        """
        if not oql or not oql.strip():
            raise ValueError("OQL query is empty.")
        project = self.resolve_project(project_id)
        fmt = format.upper()
        if fmt not in ("PARQUET", "CSV"):
            raise ValueError(f"format must be 'parquet' or 'csv', got {format!r}")

        # The body goes to a file, not to memory: the export has no row cap, and
        # holding its bytes while decoding them would need room for both.
        fd, path = tempfile.mkstemp(prefix="aran-result-", suffix=f".{fmt.lower()}")
        try:
            with os.fdopen(fd, "wb") as out:
                reported = self._download(
                    _EXPORT_PATH, {"projectId": project, "oql": oql, "format": fmt}, out)
            return QueryResult._from_file(path, fmt, reported)
        except BaseException:
            remove_quietly(path)
            raise

    def resolve_project(self, project: str | None = None) -> str:
        """The id of ``project``, or of the connection's project when it is ``None``.

        An id is returned as it is. Anything else is read as a handle and looked up in
        the projects this token can read, fetched once per connection. An id is the
        dashed form only: a handle never holds "-", so the two cannot be confused.
        """
        wanted = (project or self.project_id or "").strip()
        if not wanted:
            raise AranConfigurationError(
                "no project: each project has a schema of its own, so a query names one. "
                "Pass project_id= (the project's id or handle), or set ARAN_PROJECT "
                "before aran.connect()."
            )
        if _PROJECT_ID.fullmatch(wanted):
            return wanted.lower()
        if self._project_ids is None:
            listed = self._json_call("GET", _PROJECTS_PATH) or []
            self._project_ids = {
                str(p["handle"]).lower(): str(p["id"])
                for p in listed
                if isinstance(p, dict) and p.get("handle") and p.get("id")
            }
        found = self._project_ids.get(wanted.lower())
        if found is None:
            readable = ", ".join(sorted(self._project_ids)) or "none"
            raise AranConfigurationError(
                f"no project with the handle {wanted!r} among those this token can read "
                f"({readable})."
            )
        return found

    def project_path(self, project: str | None, rest: str) -> str:
        """``/api/projects/<id><rest>`` for ``project`` (an id or a handle)."""
        return f"{_PROJECTS_PATH}/{quote(self.resolve_project(project), safe='')}{rest}"

    def _download(self, path: str, body: Mapping[str, Any], out: Any) -> int | None:
        """POST ``body`` and copy the response body into ``out``; return the reported row count."""
        try:
            with self._client.stream("POST", path, json=dict(body)) as response:
                if response.status_code >= 300:
                    response.read()
                    raise self._error(response, query=True)
                for chunk in response.iter_bytes():
                    out.write(chunk)
                return _reported_rows(response.headers)
        except httpx.ReadTimeout as exc:
            # The server took the query and has not finished it: unlike a refused
            # connection, more time is the remedy.
            raise AranError(
                f"the query did not finish within the {self._client.timeout.read}s read "
                "timeout; pass a larger `timeout` to connect() or Connection() to wait longer."
            ) from exc
        except httpx.HTTPError as exc:
            raise AranError(f"could not reach Aran at {self.base_url}: {exc}") from exc

    def _explain_refusal(self, error: AranAuthError) -> AranAuthError:
        """Add the server's own policy to an auth failure, when it explains one.

        "The administrator turned off bearer-token access" and "your token is wrong" are the
        same 401 on the wire. Asking the policy endpoint — one extra request, and only on a
        failure — is what separates them. Best-effort throughout: a server that cannot answer
        leaves the original error exactly as it was.
        """
        policy = self.auth_policy()
        if not policy:
            return error
        methods = policy.get("methods")
        if not isinstance(methods, list) or _SDK_AUTH_METHOD in methods:
            return error
        accepted = ", ".join(str(m) for m in methods)
        return AranAuthError(
            error.status_code,
            f"{error.detail} — this deployment does not accept "
            f"{_SDK_AUTH_METHOD!r} authentication (accepted: {accepted}), so this is a "
            "server policy, not a bad token.",
            error.problem,
        )

    def query(self, oql: str, *, into: str = "pandas", format: str = "parquet",
              project_id: str | None = None) -> Any:
        """Run ``oql`` and return a DataFrame.

        ``into`` selects ``"pandas"`` (default), ``"polars"`` or ``"arrow"``.
        """
        return self.execute(oql, format=format, project_id=project_id).into(into)

    def post_json(self, path: str, body: Mapping[str, Any]) -> Any:
        """POST JSON and decode the response. The write half of the client.

        Separate from :meth:`execute` because that one is the query path — it returns
        bytes, cross-checks a row count and knows about parquet. This is a plain JSON
        call for the model endpoints.
        """
        return self._json_call("POST", path, json=dict(body))

    def post_multipart(self, path: str, *, fields: Mapping[str, Any],
                       files: Mapping[str, Any]) -> Any:
        """POST multipart/form-data — how a dataset's bytes reach Aran.

        The bytes go to Aran, which uploads them to the lake itself. No presigned URL
        ever reaches a client: only Aran talks to the lake.
        """
        return self._json_call("POST", path, files={**fields, **files})

    def get_json(self, path: str) -> Any:
        """GET and decode. Used to poll a job to completion."""
        return self._json_call("GET", path)

    def _send(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        """Send one request, raising for an unreachable server or an error status.

        Not for :meth:`auth_policy`, which must never raise: a refusal here asks it why.
        """
        try:
            response = self._client.request(method, path, **kwargs)
        except httpx.HTTPError as exc:
            raise AranError(f"could not reach Aran at {self.base_url}: {exc}") from exc

        # httpx does not follow redirects, so a 3xx is never the answer asked for: an API route
        # that redirects is sending a script to a sign-in page, and returning it as success
        # would hand the caller None where a refusal should have been raised.
        if response.status_code >= 300:
            raise self._error(response)
        return response

    def _error(self, response: httpx.Response, *, query: bool = False) -> AranError:
        error = _error_for(response, query=query)
        if isinstance(error, AranAuthError):
            error = self._explain_refusal(error)
        return error

    def _json_call(self, method: str, path: str, **kwargs: Any) -> Any:
        response = self._send(method, path, **kwargs)
        if not response.content:
            return None
        try:
            return response.json()
        except ValueError as exc:
            raise AranError(f"Aran returned a non-JSON response to {path}") from exc

    def auth_policy(self) -> Mapping[str, Any] | None:
        """What credentials this server accepts: ``{"methods": [...], "requireTls": bool}``.

        Server-side policy, not a client setting — an operator decides it once and every
        client is bound by it. Readable without authenticating, which is the point: a client
        can tell a user *why* a credential was refused instead of relaying a bare 401.

        Returns ``None`` if the server does not publish one (an Aran older than this
        endpoint), which is a reason to say nothing rather than to guess.
        """
        try:
            response = self._client.get(_POLICY_PATH)
        except httpx.HTTPError:
            return None
        if response.status_code != 200:
            return None
        try:
            body = response.json()
        except ValueError:
            return None
        return body if isinstance(body, dict) else None

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> Connection:
        return self

    def __exit__(self, *exc_info: Any) -> None:
        self.close()

    def __repr__(self) -> str:
        return f"<aran.Connection {self.base_url} token={self.token_prefix}…>"


#: Hosts where plain HTTP carries no risk, because nothing can be listening in between.
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"})


def _check_transport(base_url: str, allow_insecure: bool) -> None:
    """Refuse to put a long-lived credential on an unencrypted wire.

    A warning would be the polite choice and the wrong one: warnings are filtered, swallowed
    by notebook frontends, and read after the token has already been sent. The failure is
    cheap to opt out of and expensive to discover later.
    """
    if allow_insecure:
        return
    parsed = urlparse(base_url)
    if parsed.scheme != "http":
        return
    if (parsed.hostname or "") in _LOCAL_HOSTS:
        return
    raise AranInsecureTransportError(
        f"refusing to send an API token over plain HTTP to {parsed.hostname!r}. "
        "Use https://, or pass allow_insecure=True if the connection is already "
        "encrypted by something else (an SSH tunnel, a service mesh)."
    )


def _reported_rows(headers: httpx.Headers) -> int | None:
    raw = headers.get(_ROW_COUNT_HEADER)
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        # A malformed count is not worth failing a good result over; it only
        # disables the truncation cross-check.
        return None


def _error_for(response: httpx.Response, *, query: bool = False) -> AranError:
    """Map an HTTP error onto this package's exceptions.

    The server answers RFC 7807 problem details, so ``detail`` is the message a
    human should see. Anything else (a proxy's HTML error page, an empty body)
    falls back to the reason phrase.
    """
    detail = response.reason_phrase or "request failed"
    problem: Mapping[str, Any] = {}
    try:
        body = response.json()
        if isinstance(body, dict):
            problem = body
            detail = body.get("detail") or body.get("message") or detail
    except ValueError:
        text = response.text.strip()
        if text and len(text) < 500:
            detail = text

    status = response.status_code
    if 300 <= status < 400:
        location = response.headers.get("Location") or "nowhere"
        detail = f"Aran answered {status} with a redirect to {location} instead of a result"
    if status in (401, 403):
        return AranAuthError(status, detail, problem)
    # On the export, 422 is the engine refusing the query (an unknown class, a syntax error).
    # Elsewhere a 422 stays AranServerError, the class earlier releases raised for it, so a
    # script's existing handler still catches it.
    if status == 400 or (query and status == 422):
        return AranQueryError(status, detail, problem)
    return AranServerError(status, detail, problem)


def connect(
    base_url: str | None = None,
    token: str | None = None,
    *,
    timeout: float = 300.0,
    verify: Any = True,
    allow_insecure: bool = False,
    set_default: bool = True,
    project_id: str | None = None,
) -> Connection:
    """Open a connection, and make it the one module-level :func:`query` uses.

    Both arguments fall back to ``ARAN_URL`` and ``ARAN_TOKEN``, so a notebook
    that reads its credentials from the environment calls ``aran.connect()``
    with no arguments and never writes a token into a cell. ``project_id`` — the
    project's id or its handle — falls back to ``ARAN_PROJECT`` the same way.

    ``allow_insecure`` permits plain HTTP to a remote host; see
    :class:`~aran_client.errors.AranInsecureTransportError` for when that is
    the right answer.
    """
    resolved_url = base_url or os.environ.get("ARAN_URL", "")
    resolved_token = token or os.environ.get("ARAN_TOKEN", "")
    resolved_project = project_id or os.environ.get("ARAN_PROJECT") or None

    connection = Connection(
        resolved_url, resolved_token, timeout=timeout, verify=verify,
        allow_insecure=allow_insecure, project_id=resolved_project,
    )
    if set_default:
        global _default
        _default = connection
    return connection


def default_connection() -> Connection:
    if _default is None:
        raise AranConfigurationError(
            "no connection yet — call aran.connect(url, token) first, "
            "or set ARAN_URL and ARAN_TOKEN and call aran.connect()."
        )
    return _default


def query(oql: str, *, into: str = "pandas", format: str = "parquet",
          project_id: str | None = None) -> Any:
    """Run ``oql`` on the connection opened by the last :func:`connect` call."""
    return default_connection().query(oql, into=into, format=format, project_id=project_id)
