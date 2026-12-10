"""
The lake's half of its HTTP contract with Aran's Java client.

``tests/sidecar_contract/lake_http_contract.json`` at the repository root lists every
lake route Aran calls. Aran's ``LakeHttpContractTest`` drives the real client against a
stub built from it; this test checks that the app's operation declares every query
parameter, header and request field the entry lists, sends each entry's sample request to
the real app, in file order (a later entry quotes an earlier one's answer: the upload it
completes, the snapshot it downloads, the job it polls), and checks the status and every
response field the client reads. Fields the lake sends beyond those are its own: adding
one never breaks the contract, renaming or dropping a listed one does.

The object store is the in-memory fake ``test_snapshots`` uses: the presigned upload is
S3's contract, not the lake's, so the bytes it would have put there are placed directly.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from tests.test_snapshots import _FakeS3

from tests.conftest import auth_headers

CONTRACT = Path(__file__).resolve().parents[2] / "tests" / "sidecar_contract" / "lake_http_contract.json"
_PLACEHOLDER = re.compile(r"\{\{([a-z_]+)(?:\.([a-z_]+))?\}\}")
_TYPES = {
    "string": lambda v: isinstance(v, str),
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "boolean": lambda v: isinstance(v, bool),
    "object": lambda v: isinstance(v, dict),
}


def _routes() -> list[dict[str, Any]]:
    return json.loads(CONTRACT.read_text())["routes"]


def _conforms(where: str, spec: Any, value: Any, *, exact: bool) -> list[str]:
    """What is wrong with ``value`` against ``spec``; ``exact`` refuses fields the spec lacks."""
    if isinstance(spec, list):
        if not isinstance(value, list):
            return [f"{where}: not a list"]
        if not value:
            # An empty list says nothing about its items' shape, and the state built
            # by the earlier entries always gives these lists one item.
            return [f"{where}: empty, so its items' fields went unchecked"]
        return [p for i, item in enumerate(value) for p in _conforms(f"{where}[{i}]", spec[0], item, exact=exact)]
    if isinstance(spec, dict):
        if not isinstance(value, dict):
            return [f"{where}: not an object"]
        found = [f"{where}.{key}: missing" for key in spec if key not in value]
        if exact:
            found += [f"{where}.{key}: not in the contract" for key in value if key not in spec]
        return found + [
            p for key in spec if key in value
            for p in _conforms(f"{where}.{key}", spec[key], value[key], exact=exact)
        ]
    kind, _, nullable = spec.partition("|")
    if value is None:
        return [] if nullable == "null" else [f"{where}: null, contract says {spec}"]
    return [] if _TYPES[kind](value) else [f"{where}: {value!r} is not {spec}"]


def _resolve(node: Any, tenant_id: UUID, answers: dict[str, Any]) -> Any:
    if isinstance(node, str):
        def fill(m: re.Match[str]) -> str:
            if m.group(1) == "tenant":
                return str(tenant_id)
            return str(answers[m.group(1)][m.group(2)])
        return _PLACEHOLDER.sub(fill, node)
    if isinstance(node, dict):
        return {k: _resolve(v, tenant_id, answers) for k, v in node.items()}
    if isinstance(node, list):
        return [_resolve(v, tenant_id, answers) for v in node]
    return node


def _schema(openapi: dict[str, Any], schema: dict[str, Any]) -> dict[str, Any]:
    """A schema with its ``$ref`` followed and an optional's ``anyOf [X, null]`` unwrapped."""
    while True:
        if "$ref" in schema:
            schema = openapi["components"]["schemas"][schema["$ref"].rsplit("/", 1)[-1]]
        elif "anyOf" in schema:
            schema = next(s for s in schema["anyOf"] if s.get("type") != "null")
        else:
            return schema


def _unread(where: str, openapi: dict[str, Any], spec: Any, schema: dict[str, Any]) -> list[str]:
    """Request fields of the contract the operation's body schema does not declare."""
    if not isinstance(spec, dict):
        return []
    properties = _schema(openapi, schema).get("properties", {})
    return [f"{where}.{key}: the lake does not read it" for key in spec if key not in properties] + [
        p for key in spec if key in properties
        for p in _unread(f"{where}.{key}", openapi, spec[key], properties[key])
    ]


def _not_read_by_the_lake(route: dict[str, Any], openapi: dict[str, Any]) -> list[str]:
    """
    What the client sends that the lake's operation does not declare. The lake's request
    models ignore an unknown field and FastAPI an unknown query parameter, so a name the
    lake renamed would still answer 200 while the client's value is thrown away.
    """
    from aran_lake import correlation

    operation = openapi["paths"][route["path"]][route["method"].lower()]
    declared = {(p["in"], p["name"].lower()) for p in operation.get("parameters", [])}
    name = route["name"]
    found = [f"{name}: query parameter {q} is not one the lake reads"
             for q in route.get("query", {}) if ("query", q.lower()) not in declared]
    # The correlation id is read by a middleware, not by any operation.
    found += [f"{name}: header {h} is not one the lake reads"
              for h in route["headers"]
              if ("header", h.lower()) not in declared and h.lower() != correlation.HEADER.lower()]
    if "request" in route:
        body = operation.get("requestBody", {}).get("content", {}).get("application/json", {})
        found += _unread(f"{name} request", openapi, route["request"], body.get("schema", {}))
    return found


def test_the_contract_lists_every_route_once() -> None:
    names = [r["name"] for r in _routes()]
    assert names
    assert len(names) == len(set(names))


def test_every_route_the_java_client_calls_answers_as_the_contract_says(
    http_client, tenant_id,
) -> None:
    from aran_lake.storage.garage import upload_staging_key

    headers = {
        **auth_headers(tenant_id),
        "X-Actor-Id": str(uuid4()),
        "X-Correlation-ID": "contract-correlation",
    }
    # The OpenAPI document rather than ``app.routes``, which lists an included router as one
    # opaque entry rather than its routes.
    openapi = http_client.app.openapi()
    served = {(path, method.upper()) for path, operations in openapi["paths"].items()
              for method in operations}
    answers: dict[str, Any] = {}
    samples: dict[str, Any] = {}
    fake = _FakeS3()
    with patch("aran_lake.storage.garage.boto3.client", return_value=fake):
        for route in _routes():
            name = route["name"]
            assert (route["path"], route["method"]) in served, \
                f"{name}: the lake does not serve {route['method']} {route['path']}"
            problems = _not_read_by_the_lake(route, openapi)
            assert not problems, problems
            unknown = set(route["headers"]) - set(headers)
            assert not unknown, f"{name}: this test cannot send headers {unknown}"

            # The sample response is what the Java stub answers; here the real lake answers.
            sample = {k: _resolve(v, tenant_id, answers)
                      for k, v in route["sample"].items() if k != "response"}
            problems = _conforms(f"{name} sample request", route.get("request", {}),
                                 sample.get("request", {}), exact=True)
            assert not problems, problems

            if "staged_bytes" in sample:
                staging_key = upload_staging_key(
                    tenant_id, UUID(samples["init_upload"]["path"]["dataset_id"]),
                    UUID(answers["init_upload"]["upload_id"]))
                fake.objects[staging_key] = sample["staged_bytes"].encode()

            resp = http_client.request(
                route["method"],
                route["path"].format(**sample["path"]),
                params=sample.get("query"),
                json=sample.get("request"),
                headers={h: headers[h] for h in route["headers"]},
            )
            assert resp.status_code == route["status"], f"{name}: {resp.status_code} {resp.text}"
            body = resp.json()
            problems = _conforms(f"{name} response", route["response"], body, exact=False)
            assert not problems, problems

            answers[name] = body
            samples[name] = sample


@pytest.mark.parametrize(("value", "spec", "ok"), [
    ("x", "string", True), (None, "string", False), (None, "string|null", True),
    (True, "integer", False), (3, "integer", True), ({}, "object", True),
])
def test_the_type_check_reads_the_contract_types(value, spec, ok) -> None:
    assert (_conforms("v", spec, value, exact=True) == []) is ok
