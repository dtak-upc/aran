---
title: 'Use the Python SDK'
sidebar_label: 'Python SDK'
description: 'Run OQL from a notebook or a script, get a DataFrame back, and align a new dataset into the schema without leaving Python.'
# Diátaxis mode: how-to
---

`aran-client` runs OQL against an Aran server and returns a pandas or
polars DataFrame. It is a network client only. The schema graph, tenancy and query planner all
stay on the server.

## Install

You need Python 3.9 or newer and a source checkout of Aran: the SDK is not
published to PyPI. From the root of the checkout, run:

```bash
pip install -e "./aran-client[pandas]"     # or [polars], or both
```

`pyarrow` is a required dependency: it turns the parquet Aran streams into a
DataFrame. The extras are `pandas`, `polars`, `notebook` (the review widget)
and `dev`.

## Create a token

1. Open your avatar at the bottom of the left rail and choose **API Tokens**.
2. Create a token. The **Read only** scope (`READ`) is enough to query and export. The
   schema-writing calls further down (`register_dataframe`,
   `propose_mapping`, `confirm_mapping` and `profile_dataset`) need a
   **Full access** (`FULL`) token, because they POST to routes outside the READ allowlist.
   `propose_mapping` needs FULL even though it changes nothing.
   See [Connect your tools](./index.md#token-scopes-the-split-is-by-route-not-by-meaning).

## Connect and query

```python
import aran_client as aran

aran.connect("http://localhost:8081", token="aran_pat_…", project_id="research")
df = aran.query("SELECT Paper.title, Paper.year FROM Paper")
```

The app's default port is 8081; the standalone compose publishes host
port 8080. `aran.connect()` also reads `ARAN_URL`, `ARAN_TOKEN` and
`ARAN_PROJECT` from the environment, so you can set them and call
`aran.connect()` with no arguments. That keeps the token out of the notebook
cell.

Each project has a schema of its own, so a query names the project whose
schema it reads: the connection's `project_id`, or the query's own
`project_id=`, which wins. A query with neither raises
`AranConfigurationError` before anything is sent.

`project_id` takes the project's id or its handle, the name its
[JDBC catalog](./jdbc.md#one-catalog-per-project) and Iceberg warehouse carry
(`research` for a project called Research). The client turns a handle into the
id once per connection, from the projects the token can read
(`GET /api/projects`), and sends the id. A handle the token cannot read raises
`AranConfigurationError` naming the handles it can. A project's id is in its
address in Aran, `/projects?project=<project id>`. `ARAN_PROJECT` takes either
too.

| Call | Returns |
| --- | --- |
| `aran.connect(url, token, project_id=…)` | A `Connection`, also stored as the default. |
| `aran.connect(..., set_default=False)` | A second connection, without clobbering the default. |
| `aran.query(oql, into="pandas")` | A DataFrame, from the default connection. |
| `conn.query(oql, into=…, project_id=…)` | `"pandas"` (default), `"polars"`, or `"arrow"`. |
| `conn.execute(oql, format=…, project_id=…)` | A `QueryResult`. `format` is `"parquet"` (default) or `"csv"`. |

`QueryResult` carries `.row_count`, `.format`, `.raw`, `.arrow()`,
`.to_pandas()`, `.to_polars()` and `.into(frame)`. Use `execute()` when you
need the row count but not the data: it reads the count from the
`X-Aran-Row-Count` response header without decoding the body.

A query here has no row cap. It runs the same path a data product runs, with
the same planner and constraints, so the workbench's 1,000-row limit does not
apply.

`connect()` takes no `tenant` parameter. Aran resolves the tenant from the
token's owner and enforces it on every request.

:::warning[Alias your projections, then check `df.columns`]
An unquoted `Paper.title` projection does not reliably come back labelled
`title`: case-folding is the parser's call. An OQL result names a column by
its property's local name, `SELECT *` included; only SQL over an `int_` view
returns full property IRIs as column names. Alias explicitly (`SELECT Paper.title AS title …`) and check `df.columns`
before indexing by name.
:::

### The `Connection` object

```python
conn = aran.Connection(base_url, token,
                       timeout=300.0, verify=True,
                       allow_insecure=False, client=None, project_id=None)
```

- `verify` takes anything httpx accepts: `False`, or a CA-bundle path.
- `client` injects your own `httpx.Client`.
- `Connection` is a context manager and has `.close()`.
- `conn.token_prefix` is the safe-to-print head of the token
  (`aran_pat_` plus six characters).
- `aran.default_connection()` returns the module default, or raises
  `AranConfigurationError` telling you to call `aran.connect` first.

For an endpoint the SDK has no wrapper for, use `conn.get_json(path)`,
`conn.post_json(path, body)` or `conn.post_multipart(path, fields=…, files=…)`. All three decode RFC 7807
problem details into the exceptions below.

### Errors

Every error inherits `AranError`, and every error carries `.error_code` and
`.status_code`, so one handler can read both whatever it caught. `.error_code`
is Aran's fixed code to branch on and `.status_code` the HTTP status; each is
`None` when the failure has none, for example when Aran could not be reached
or the client is misconfigured. The
[error codes](../reference/error-codes.md) page lists what each code means and
what to do about it.

The HTTP family inherits `AranHttpError`, which also carries `.detail` and
`.problem` (the full problem-detail body). Catch it when you want one handler
for everything the server refused. Its `.error_data` is the structured detail
beside the code, empty when there is none. For `INVALID_OQL` that is the
`stage`, the `position`, `line` and `column` of a syntax error, and the
refused `token` with the `alternatives` that would have resolved.

- `AranQueryError` (a 400, or a 422 from a query) carries the query engine's
  own message, so a bad column name reads the same here as in the workbench.
  A query refused for a habit from SQL, such as `LIKE` or a `JOIN`, ends with
  the hint that says what OQL writes instead.
- `AranAuthError` (401 or 403) means the token is at fault, not the query.
- `AranServerError` is any 5xx, and any other error status the client has
  no more specific class for (a 404, 409 or 429, or a 422 from a call that is
  not a query, for example). One with
  `.error_code` `OPERATOR_EXECUTION_FAILURE` failed on the server in a way
  Aran did not anticipate: trying again may work, and its message ends with
  the reference to give your administrator. A redirect
  (any 3xx) is raised as `AranServerError` too, naming where it pointed: the
  client never follows one, so it is never a result.
- `AranConfigurationError` is a client-side misconfiguration, raised before
  any request is sent.
- `AranJobError` means a job the call waited on ended `FAILED` or
  `CANCELLED`. It carries the job's id as `.job_id` and the job's own code as
  `.error_code` (for example `PROFILING_FAILED` or `JOB_TIMEOUT`; `None` for a
  cancelled job). Its `.status_code` is `None`, because the job itself was read
  without an error.

A deployment can also refuse a whole class of credential. Check the active
policy directly:

```python
conn.auth_policy()   # {"methods": ["oidc", "api-token-bearer"], "requireTls": True, "firstRunPending": False}
```

`firstRunPending` is for the sign-in page, not for scripts; ignore it. The
call returns `None` when the server has no policy endpoint. When a deployment
refuses a token because it does not accept that kind of credential, the error
says so instead of implying the token is wrong.

## Extend the schema from a DataFrame

These calls need a `FULL` token.

```python
ds = aran.register_dataframe(conn, df, project_id=…, repository_id=…, name="papers")
for c in aran.propose_mapping(conn, project_id=…, left_dataset_id=ds, right_dataset_id=other):
    print(c, c.name_score, c.value_score)      # a proposal, not a decision
aran.confirm_mapping(conn, chosen, project_id=…,
                     target="…#corrected", kind="datatype")
```

`register_dataframe` accepts a pandas or polars frame or a
`pyarrow.Table`; anything else raises `TypeError`. It uploads, bootstraps
and profiles by default, and blocks until the bootstrap and profile jobs
finish (`timeout=300.0` covers both, `poll_interval=1.0`). Pass
`profile=False` to skip profiling and accept weaker proposals: without column
statistics, only name similarity contributes to the alignment score.

`propose_mapping` calls the same alignment engine the **Alignments** page uses
and returns `MappingCandidate` objects with `.source`, `.target`, `.label`,
`.kind`, `.score`, `.name_score`, `.value_score` and `.metrics`. `.metrics`
holds every numeric evidence value the engine emits, so a new metric appears
without a client release. Nothing changes in the schema until you call
`confirm_mapping`.

`confirm_mapping` sends the candidate's own `kind` unless you pass one.
The valid kinds are `class`, `datatype`, `object` and `join`; a candidate
with no kind and no `kind=` argument raises `ValueError` before anything
is sent.

Two things to know. Aran uploads and runs this on the server, so there is no
in-process query mode. And a proposal compares two datasets, not one dataset
against a target class, because that is the shape the alignment engine works
with.

### Jobs and profiling, directly

```python
aran.profile_dataset(conn, dataset_id=…, snapshot_id=…, project_id=…)   # submits and blocks; FULL
aran.wait_for_job(conn, job_id, timeout=300.0, poll_interval=1.0)
```

A job belongs to a project, and only that project's readers can see it.
`profile_dataset` sends the project with the request: `project_id` (its id or
handle), or the connection's project when you leave it out. The dataset must
be in that project: a dataset of another project is refused with a 400. When
neither the call nor the connection names a project, the request carries none
and Aran files the job under the dataset's own project.

`wait_for_job` polls `GET /api/jobs/{id}` until `SUCCEEDED`, `FAILED` or
`CANCELLED`, and raises `AranJobError` on the last two, with the job's
`errorMessage`, its id and its code. `register_dataframe` and
`profile_dataset` wait the same way, so they raise it too.

### Review proposals in a notebook widget

```python
w = aran.review_mappings(aran.propose_mapping(conn, project_id=…,
                                              left_dataset_id=ds, right_dataset_id=other))
w                                    # renders in the cell: accept, correct, or skip each row
w.accepted                           # empty until you press Confirm
w.apply(conn, project_id=…)          # writes only what you accepted
```

Install the `notebook` extra with `pip install -e "./aran-client[notebook]"`. The widget runs in
JupyterLab, VS Code and Google Colab. Colab blocks the extension mechanism an
ordinary notebook widget needs, so this widget does not use it.

Editing a proposed target is your override, and there is no separate control
to click. An unreviewed widget has accepted nothing, and `apply()` refuses to
write it, since that would write mappings nobody agreed to. `apply()` writes
each accepted proposal with the kind the engine proposed for it.

## Transport

A token is a long-lived credential, sent on every request. `connect()`
refuses to send one over plain HTTP to a remote host:

```python
aran.connect("http://aran.example.org", token=…)   # refused: AranInsecureTransportError
aran.connect("http://localhost:8081",   token=…)   # fine: nothing in between
aran.connect("https://aran.example.org", token=…)  # fine
aran.connect("http://aran.example.org", token=…, allow_insecure=True)  # explicit opt-in
```

This client-side check is a second layer. The deployment's own
`aran.security.auth.require-tls` setting is what refuses a plaintext
credential from every client, whether the SDK, JDBC or anything else.

## Related

- [OQL syntax reference](../oql/syntax-reference.md)
- [Align and integrate schemas](../use/align-and-integrate-schemas.md): the interface equivalent of `propose_mapping`/`confirm_mapping`.
- [Connect your tools](./index.md)
