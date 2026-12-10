---
title: 'Invoke a capability operator'
sidebar_label: 'Invoke an operator'
description: 'Call an operator through the REST API, pass its parameters, and follow the resulting job.'
# Diátaxis mode: how-to
---

Every capability in Aran (bootstrapping, profiling, join discovery,
constraint discovery, schema integration, querying) is an operator behind one
REST shape. Use this page when you script those capabilities yourself; the UI
calls the same endpoints for you.

## Discover what is available

```http
GET /api/operators
Authorization: Bearer <token>
```

This returns every registered operator as a **manifest**. Each manifest
lists the operator's id, display name, and one entry per operation you may
call, with that operation's parameter schema. Manifests describe themselves,
so this list is authoritative and this documentation is not.

Only the operations the web app and the Python client use can be called
through this API. The others are internal to Aran: its own services run them,
for example when you compile alignments or download a query result. Calling one
answers `403` with *The operation '…' of \<operator\> is internal to Aran and
cannot be called through the operator API.* The listing leaves them out. A
name that is not an operation of that operator at all, such as a typo, also
answers `403`.

The operations you can call today:

| Operator id | Operations you can call |
| --- | --- |
| `bootstrapping` | `bootstrap`, `drift-probe` |
| `profiling` | `profile` |
| `join-discovery` | `discover` |
| `query-engine` | `catalog`, `cube-evidence`, `explain`, `run`, `rewrite-oql`, `check-oql`, `run-oql`, `constraint-impact` |

`constraint-discovery`, `schema-integration` and `mapping-catalog` have no
operation you can call. Use the project routes instead: compiling and
promoting alignments, adding a source incrementally, suggesting alignments and
discovering constraints all live under `/api/projects/{projectId}/model`.
Checking a dataset for schema drift is `GET
/api/projects/{projectId}/repositories/{repositoryId}/datasets/{datasetId}/drift`.

## Choose invoke or submit

Two endpoints take the same body.

```http
POST /api/operators/{operatorId}/invoke    # synchronous, result in the response
POST /api/operators/{operatorId}/submit    # durable job, returns a job id
```

Each operation's manifest entry has a `longRunning` flag. **When it is true,
use `/submit`.** The work then runs on the job substrate, so its stages,
result, and error survive the request. Everything else can go through
`/invoke`.

Of the operations you can call, `bootstrap` and `profile` are long-running.

## Token scope decides which endpoint you can reach

A `READ`-scoped token can POST **only** `/api/operators/query-engine/invoke`,
and there only the operations Aran classifies as reads. Today that is every
`query-engine` operation in the table above. An operation added later is
refused to a READ token until it is classified. Nothing else is allowed:

- `/submit` on any operator, `query-engine` included, answers 403
  *This API token is read-only.*
- Any operation on any other operator is refused with
  *a READ-scope API token cannot invoke '…' on \<operator\>*.
- No token of any scope reaches `/api/tenant/members`, `/api/tenant/admin`,
  `/api/admin`, `/api/tokens`, or an organisation owner's membership routes —
  `/api/tenants/{id}/members` and `/api/tenants/{id}/membership/**`: 403
  *Administration requires an interactive session.*
  `GET /api/tenants/{id}/license` stays readable with a token.

Everything else on this page needs a `FULL` token.

## Invoke synchronously

```http
POST /api/operators/join-discovery/invoke
Content-Type: application/json
Authorization: Bearer <token>

{
  "operation": "discover",
  "parameters": {
    "datasetIdA": "5f2c…",
    "datasetIdB": "9ab1…",
    "threshold": "0.5"
  }
}
```

All parameters are strings, including numbers and JSON. A JSON array
parameter is a string that contains JSON, not a nested object.

| Response | Meaning |
| --- | --- |
| `200` | `success: true`, payload on `data` |
| `400` | A required parameter is missing or blank, a parameter only Aran itself may set was sent, a `snapshotId` came without its `datasetId`, the parameters name more than one project, or a job was submitted that names no project |
| `403` | The operation is internal to Aran, or the token's scope does not cover the route or the operation, or (`PROJECT_ROLE_REQUIRED`) the operation changes a project in which you are not an editor or admin |
| `404` | A dataset or project named in the parameters is not one you can see (see below), or the **operator id** names no active operator |
| `422` | The operator refused the request: read `errorCode` and `errorMessage` |
| `500` | The operation failed in a way Aran did not anticipate: `errorCode` is `OPERATOR_EXECUTION_FAILURE`, and `errorMessage` says to try again and gives a reference for your administrator |
| `503` | A service Aran depends on did not answer (`DEPENDENCY_UNAVAILABLE`); try again shortly |

Aran checks the parameters before the operator runs, and a failed check has
no side effects:

- A missing or blank required parameter fails with `400`. Aran does not
  check types or reject unknown parameters, except the few that only Aran's
  own services may set, which fail with `400`.
- Every parameter that names a dataset (`datasetId`, `datasetIdA`,
  `datasetIdB`) or a project (`projectId`) must name one you can see: a
  project you are a member of (or any project, for an organisation owner),
  or a dataset in such a project's repositories. Anything else answers
  `404`, the same answer the project routes give, so it does not tell you
  whether the dataset exists.
- The datasets and the project one request names must all belong to one
  project, even when you can read several. A project reads only its own
  datasets, so a join discovery between two projects' datasets answers
  `400`.
- `bootstrap`, `drift-probe`, `profile` and `discover` change the project, so
  they also need the editor or admin role in it. A viewer, or an
  organisation owner who is not an editor or admin of the project, gets
  `403` with `errorCode` `PROJECT_ROLE_REQUIRED`. The `query-engine`
  operations only read, so any role will do.
- Every `query-engine` operation takes a `projectId`. Each project has a
  schema of its own, and the operation plans and runs over that project's
  active schema only. Without one it is refused with `400`.
- A `snapshotId` must be the current snapshot of the `datasetId` sent with
  it. Without a `datasetId` it answers `400`; any other snapshot answers
  `404`.

:::note[You cannot set the tenant]
Your token supplies the tenant and user, never the body. Aran ignores
anything you put in the body for them.
:::

## Submit as a job

```http
POST /api/operators/bootstrapping/submit
Content-Type: application/json

{
  "operation": "bootstrap",
  "parameters": { "datasetId": "5f2c…", "projectId": "1a2b…" }
}
```

This returns `202` with `{"jobId": "…"}` immediately. Every job belongs to
a project: Aran files it under the project of the dataset its parameters
name, or under the `projectId` you pass. A submission that names neither
answers `400` and starts nothing. A `projectId` that is not an id also
answers `400`. The project must be one you can see, and an operation that
changes the project needs the editor or admin role in it. An unknown
operator id answers `404` here.

You can list and read a job, and follow its events, only while you can
read its project. Anyone else gets `404`, as for a job that does not
exist. `GET /api/jobs` lists the newest jobs of the projects you can read;
add `projectId` to list one project's.

Then either poll:

```http
GET /api/jobs/{jobId}
```

The fields that matter are `status` (`PENDING` and `RUNNING` while it
works; `SUCCEEDED`, `FAILED` and `CANCELLED` are terminal) and
`errorMessage`. Or subscribe to the event stream:

```http
GET /api/jobs/{jobId}/events
Accept: text/event-stream
```

The stream carries stage changes as the operator reports them, such as
"downloading snapshot" and "building lattice". When an operator fails, it
fails the job and carries its `errorCode` onto the job row. A job that failed
in a way Aran did not anticipate carries `OPERATOR_EXECUTION_FAILURE` and the
same sentence with a reference as a `500` does. A job that ran past the job
time limit carries `JOB_TIMEOUT`.

## Check that the services are up

No operation you can call checks the services Aran depends on. Use the
health probes instead:

- `GET /actuator/health` on the management port (`8082` by default,
  `ARAN_MANAGEMENT_PORT`) needs no credential and carries a `freyja`
  indicator that performs a real `GET /healthz` against the sidecar, UP only
  on a 2xx answer. The
  standalone compose stack does not publish that port to the host, so there
  you call it from inside the container.
- `GET /api/tenant/admin/system` is owner-gated (interactive session only;
  no API token reaches it) and returns `{version, commit, status,
  components[{name, status, details}]}` with broken components first.
  Its neighbour `GET /api/tenant/admin/deployment` — owner-gated the same way —
  says what the deployment turns on (cubes, Singer taps, placement, the wrapper
  cache, the licensing mode), each setting as `{property, env, value}`. `env` is
  null for the Singer taps, which are set in the configuration file only.

## Authenticating without a browser

For scripts, mint an **API token** instead of reusing a browser session.
Manage tokens under your avatar (bottom of the left rail) → **API Tokens**,
or over
[the token REST API](./index.md#manage-tokens-over-rest),
which itself requires an interactive session. Send the token as a bearer
token, exactly as shown above, and mind the
[scope rules](#token-scope-decides-which-endpoint-you-can-reach).

## Related

- [Write a new operator](../contributing/write-a-new-operator.md): adding one of your own.
- The task guides in [Use Aran](../use/index.md), which use these endpoints for a
  specific task.
