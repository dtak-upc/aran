---
title: 'REST API reference'
sidebar_label: 'REST API'
description: 'How the API reference is generated from the service''s own OpenAPI description, and how to regenerate it.'
# Diátaxis mode: reference
---

The REST reference is generated from the running service and not written by
hand. The service describes itself through springdoc, a test captures that
description, and the docs site renders the captured file. Because nothing on
the reference page is authored, it cannot describe an endpoint that does not
exist.

Each operation lists the statuses it can answer: its success status (`200`,
`201`, `202` or `204`) and its errors, each with the body the server sends, if
any. The description declares one bearer scheme, which covers both a sign-in
token and an API token, and marks the two routes that need neither. A status the
reference gives one sentence for can carry several codes.
[Authentication](#authentication) and [Errors](#errors) on this page say more
about both.

## Where it is

The rendered reference appears in the sidebar as **REST endpoints**, at
`/api/rest-endpoints/`, drawn from the committed snapshot
`docs-site/openapi/aran-api.json`. It is grouped by
tag, such as **Datasets**, **Data products** and **Schema versions**. Each
controller names its tag and gives every operation an explicit id such as
`listProducts` or `promoteSchemaVersion`, so a client generated from the
document gets readable method names. A test fails when an operation has a
generated id such as `list_6`, or a tag that is a class name.

The cube routes, `/api/projects/{id}/cubes/**`, are not in the reference:
they are off by default, behind the flag described in
[Shape as cube](../reference/configuration-reference.md#shape-as-cube).

## Why a committed snapshot

There were three options, and two fail in ways this repository has already
seen.

Hand-written pages drift silently. The frontend's checked-in `openapi.d.ts`
served a single type, went stale and ended up contradicting the backend, and
nothing detected it.

Fetching `/v3/api-docs` at docs-build time would always be current, but it
makes the documentation build depend on a running backend with a database. That
is fragile for a static site, and it means you cannot build a docs preview
from a fork.

A committed snapshot, with CI failing when it drifts, keeps the accuracy of
the first option and the independence of the second. The docs build reads a
file. A CI job regenerates that file from the service and fails the build if
the committed copy no longer matches, so the snapshot cannot go stale unnoticed.

## Regenerating it

```bash
# 1. Capture the spec from the service (needs Docker — the test boots the
#    application against a Testcontainers PostgreSQL)
./gradlew :aran-application:test --tests '*OpenApiGenerationTest'

# 2. Canonicalise it and write it into the docs site
cd docs-site && node scripts/openapi-sync.mjs --write

# 3. Commit docs-site/openapi/aran-api.json
```

To check without writing:

```bash
cd docs-site && node scripts/openapi-sync.mjs --check
```

which is what CI runs. The Java job of the `CI` workflow runs it on every
push and every pull request, after the test that generates a fresh spec. The
job does not commit anything, so a change that moves a controller or a wire
DTO must regenerate and commit the snapshot itself. A stale snapshot fails with the paths that
appeared or vanished, not a diff of several thousand lines, and the job
uploads the freshly generated spec as an artifact.

The sync script sorts keys first. springdoc makes no promise about property
order, and an order-sensitive comparison would fail on reordering alone,
which would teach everyone to ignore the check.

## What shapes the spec

`OpenApiConfig` in `aran-application` adds to what springdoc derives on its
own:

- A title, a description, the build's version and one server, `/`, so every
  path is relative to the deployment's own address.
- One bearer security scheme, required on every route but the two anonymous
  reads.
- The statuses each route can answer. The success status comes from the
  handler, and a status only the handler knows (a `409` with `NAME_TAKEN`,
  say) is declared on it. A request body, a typed parameter or a required
  header that can be malformed adds `400`. The security filters and the
  exception handler add `429` and `500` to every route, and `401`, `403` and
  `503` to every route that needs a token.
- The body of each error: the problem body on most routes, and the Iceberg
  REST error body on the Iceberg routes.
- Non-nullable record components are marked required. Aran's wire DTOs are
  Java records, and a component without `@Nullable` is required. Springdoc
  cannot infer that, so the customiser walks the DTO records and adds the
  `required` entries.
- `*/*` response content is rewritten to `application/json`. Springdoc emits
  the wildcard for handlers that do not declare a media type. All of them
  return JSON, and a wildcard gives a client generator nothing to work with.

## Authentication

Every `/api/**` endpoint except `GET /api/auth/policy` and `GET /api/health`
needs a bearer token in the `Authorization` header. The reference describes
this as one bearer scheme that accepts two kinds of token: an access token from
the deployment's sign-in service (Keycloak), which is what the web client
sends, and a personal API token, which starts `aran_pat_` and is created with
`POST /api/tokens`. An API token can also travel inside HTTP Basic, which is
how a JDBC driver sends it, when the deployment accepts `api-token-basic`.
The job event stream also takes the token as its `access_token` query
parameter, because a browser's `EventSource` cannot send a header. The actuator routes
are not on this port: they live on the internal management port, **8082** by
default.

```bash
curl -H "Authorization: Bearer $ARAN_TOKEN" http://localhost:8081/api/projects
```

Each project in the answer carries its `id`, which the `/api/projects/{id}/…`
routes and the export take, and its `handle`, the name the
[JDBC catalog](./jdbc.md#one-catalog-per-project), the
[Iceberg warehouse](./iceberg.md#choose-the-warehouse) and
the [Python SDK](./python-sdk.md) accept for it.

The tenant comes from the caller's own `membership` row (or
the token's owner) and never from a parameter. For scripting, mint an API
token rather than reuse a browser session. Token scopes gate routes, not
read/write semantics; see
[Connect your tools](./index.md#token-scopes-the-split-is-by-route-not-by-meaning).

See [Invoke a capability operator](./invoke-a-capability-operator.md)
for worked request and response examples against the operator endpoints,
which most automation uses.

## Errors

An error from an endpoint comes back as a problem-detail body, with the
content type `application/problem+json`:

```json
{
  "status": 409,
  "title": "Conflict",
  "detail": "ann@example.com belongs to another organization. An account can belong to one organization only.",
  "instance": "/api/tenant/members",
  "errorCode": "MEMBER_OF_ANOTHER_ORGANIZATION"
}
```

| Field | Meaning |
| --- | --- |
| `status` | The HTTP status code. |
| `title` | A short label for the kind of error, such as `Conflict`, `Invalid request` or `Resource not found`. |
| `detail` | The sentence written for the caller. An unexpected server error says only *An internal server error occurred.*, because its cause is written for the server log. |
| `instance` | The request path. |
| `errorCode` | A fixed code to branch on, for example `LICENSE_EXPIRED` or `ALREADY_A_MEMBER`. Only some errors carry one, so branch on the status code when it is absent. [Error codes](../reference/error-codes.md) lists them all. |

Some errors add fields of their own. A refused promote adds `classes` and
`projects`. A licence limit adds `limit`, `currentUsage` and `maxAllowed`.
An expired licence adds `licenseStatus` and `expiresAt`. A service Aran
depends on that is down adds `component` (see below).

A `400` titled `Invalid request` for a request body that leaves out a
required field, or holds a value longer than Aran stores, names the field
first in its `detail`, for example `oql: must not be blank` or
`name: product name must be at most 120 characters`. A data product's name
holds at most 120 characters, an API token's 120, an alignment's label 200,
and a dataset's or a repository's name 255. A repository's connection fields
are held to the lengths Aran stores, from 64 characters for a region to 1024
for an endpoint.

A `400` with `errorCode` `OUTBOUND_TARGET_REFUSED` means a repository was
saved with a host Aran will not dial: a link-local address, one of Aran's own
services, or a private address where the deployment forbids them. An Iceberg
catalog that names a table location Aran does not read (a local file, or a
scheme other than `s3://`, `s3a://`, `http://` and `https://`) is refused
with the same `errorCode`: a `400` for an import, and a `422` for a query or a
preview over the table, because a query that cannot run answers `422`. The
message says which; it never carries a resolved address or a local path.

A `503` with `errorCode` `DEPENDENCY_UNAVAILABLE` means a service Aran
depends on did not answer: the request was fine and may succeed when you try
again shortly. Its `component` names the service: `DATABASE`, `GRAPH_STORE`,
`LAKE` or `IDENTITY_PROVIDER`. The body never names a host or an address.
A query, an export or a product preview that cannot read the lake or the
graph store answers this `503` too, not a refused query. A JDBC client gets
the same sentence in its SQL error, after `[DEPENDENCY_UNAVAILABLE]`, with
SQLState `08006`.

A `500` with `errorCode` `OPERATOR_EXECUTION_FAILURE` means an operation
failed in a way Aran did not anticipate. Its sentence says that trying again
may work, and ends with the reference to give your administrator: the request's
correlation id (see below), under which the server log holds the cause.

A `404` does not prove that a resource does not exist: Aran gives the same
answer for a resource in another organisation, so a caller cannot learn
which ids exist.

Every response carries an `X-Correlation-ID` header. Aran keeps the value you
send in that header, or generates one, and writes it on every server log
line for the request. Quote it when you report a problem.

Three kinds of error have a different shape:

- A refusal before the request reaches an endpoint, such as a missing or
  invalid credential, a token whose scope does not cover the route, or a
  rate limit, can carry a different body. Rely on its status code.
- The Iceberg catalog's routes, under `/api/iceberg/v1` and
  `/api/iceberg/files`, answer the error body the Iceberg REST specification
  defines. See
  [Iceberg catalog](./iceberg.md#errors).
- An operator invocation that the operator itself fails answers with
  `errorCode` and `errorMessage` in place of `detail`: `422` when the
  operator refused the request, `500` with `OPERATOR_EXECUTION_FAILURE` when
  it failed in a way Aran did not anticipate. See
  [Invoke a capability operator](./invoke-a-capability-operator.md).

## If the reference is missing

The snapshot is committed, so a normal checkout always has it. The site
still builds without it, for example on a branch cut before the snapshot was
committed, but then has no REST endpoints page and the build prints a warning.
Generate the snapshot with the steps above.
