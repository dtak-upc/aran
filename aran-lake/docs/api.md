# aran-lake — HTTP API (v0.2)

All endpoints require:

* `Authorization: Bearer <secret>` — one of the configured caller secrets
  (see ADR 005).
* `X-Tenant-Id: <uuid>` — the tenant the request operates on.
* `X-Actor-Id: <uuid>` — optional, identifies the Aran user behind a request
  for audit. The lake records it as `created_by` on the snapshots, uploads
  and import jobs the request creates (and an import's snapshot carries its
  job's). It is attribution asserted by a caller that has already
  authenticated with a shared secret, not authority: the lake checks nothing
  against it, and a caller holding a secret can name any user. On the routes
  that record it (snapshot init and complete, `POST /api/imports`) a
  malformed value is a 400; every other route ignores the header. Aran sends
  it whenever a user, or a job a user started, is behind the call, and omits
  it for its own scheduled work.
* `X-Correlation-ID: <string>` — optional. Bound to every lake log line of the
  request as `correlation_id` (trimmed, at most 128 characters; blank is
  ignored). Aran sends the id of the user request or job behind the call, and
  FREYJA forwards the one Aran sent it, so one id threads all three services'
  logs. It is used for nothing else.

Errors are JSON: `{"detail": "<message>"}`. Status codes follow standard
REST conventions.

## Snapshots

### `POST /api/datasets/{dataset_id}/snapshots/init`

Mint a presigned PUT URL for a new snapshot upload.

```json
{
  "declared_size_bytes": 12345,
  "content_type": "text/csv",
  "format_options": {"header": true, "delim": ";"}
}
```

* `content_type` is **required** in v0.2 (no default).
* `format_options` is optional; the lake stores it as opaque JSONB and
  passes it to the runner at query time. See "Supported formats" below.

Returns 201:

```json
{
  "upload_id": "<uuid>",
  "upload_url": "https://garage/...?X-Amz-Signature=...",
  "object_key": "<tenant>/_staging/<dataset>/<upload>.bin",
  "expires_at": "2026-05-24T10:15:00Z",
  "required_headers": {"Content-Type": "text/csv"}
}
```

The client then `PUT`s the bytes directly to `upload_url` with the
required headers — no auth on the PUT, the URL is signed.

### `POST /api/snapshots/uploads/{upload_id}/complete`

Confirm the PUT succeeded and register the snapshot.

```json
{
  "content_hash": "<sha256-hex>",
  "actual_size_bytes": 12345,
  "row_count": 100
}
```

The claimed `content_hash` is verified against the staged bytes before
anything is registered: the lake streams the object through SHA-256 and
returns **409** if it disagrees, naming both hashes. The staged object and
the upload record survive a 409, so a caller that miscomputed the digest can
retry `/complete` with the right one. Objects larger than
`ARAN_LAKE_HASH_VERIFY_MAX_BYTES` (default 1 GiB) are verified on size alone
and log a warning naming the unverified hash. The S3 ETag is deliberately
unused for this — it is MD5, and multipart-dependent.

Returns 201 with the snapshot row. If a snapshot with the same *verified*
content_hash already exists for this dataset, the staged upload is deleted
and the existing snapshot is returned (idempotent dedup). Verification comes
first because the hash is both the dedup key and the object key: an
unverified claim that collided with another snapshot's hash used to return
that snapshot with a 201 and delete the bytes just uploaded.

### `GET /api/snapshots/{snapshot_id}/download` *(NEW v0.2)*

Mint a short-lived presigned GET URL for the snapshot's raw bytes.

Returns 200:

```json
{
  "snapshot_id": "<uuid>",
  "object_key": "<tenant>/snapshots/<dataset>/<hash>.bin",
  "download_url": "https://garage/...?X-Amz-Signature=...",
  "expires_at": "2026-05-24T10:05:00Z",
  "content_type": "application/vnd.apache.parquet"
}
```

TTL defaults to 5 minutes (`ARAN_LAKE_DOWNLOAD_PRESIGN_TTL_SECONDS`).
Useful for streaming raw parquet through pyarrow, exporting to a
third-party engine, or any "give me the file" workflow that shouldn't
go through SQL.

## Query

### `POST /api/query`

Execute SQL against a snapshot. The source is bound as the view
`snapshot` using format-aware dispatch (parquet, CSV, NDJSON, Excel).

```json
{
  "snapshot_id": "<uuid>",
  "sql": "SELECT region, count(*) FROM snapshot GROUP BY region",
  "row_limit": 10000
}
```

Response: an Arrow IPC stream
(`Content-Type: application/vnd.apache.arrow.stream`), whatever the
request's `Accept` header or query string asks for — there is no JSON form.

Response headers:

* `X-Aran-Lake-Row-Count` — rows returned.
* `X-Aran-Lake-Row-Limit-Hit` — `"true"` if the row cap was hit, `"false"`
  otherwise.

The SQL screen rejects DDL/DML/COPY/PRAGMA, anything that reads outside
the bound snapshot (`read_*`/`*_scan`/`duckdb_*`, a bare string literal in
`FROM` position), and any body that is more than one statement — a
semicolon anywhere but the very end is refused, because the runner
executes your SQL inside its own `SELECT * FROM (…) LIMIT n` wrapper.

The screen is not the boundary. Before your SQL runs, the connection is
limited to the bound snapshot object and its configuration is locked: a
statement that names another object, a local file or a URL fails with a
permission error (400), and a `SET` or `RESET` cannot undo it. Each query
spills to a temporary directory of its own, so it cannot read another
query's spill files either.

Returns 400 on rejected SQL, 400 on unsupported snapshot format, 404 on
missing snapshot, 408 on query timeout; the lake then interrupts the timed-out query.

## Imports

### `POST /api/imports`

Enqueue an async import from a remote source. v0.2 status: endpoint +
queue wired, handler still returns `status: not_implemented`.

```json
{
  "dataset_id": "<uuid>",
  "source": {
    "kind": "postgres",
    "connection_string": "postgresql://...",
    "query": "SELECT * FROM patients WHERE ..."
  }
}
```

Returns 202 with `{job_id, status, poll_url, note}`.

## Jobs

### `GET /api/jobs/{job_id}`

Poll job status. Returns 200 or 404.

```json
{
  "id": "<uuid>",
  "tenant_id": "<uuid>",
  "job_type": "import.from_postgres",
  "status": "SUCCEEDED",
  "payload": { ... },
  "result": {"snapshot_id": "<uuid>", "row_count": 100, "deduped": false},
  "error_message": null,
  "created_at": "...",
  "started_at": "...",
  "finished_at": "...",
  "created_by_caller": "aran"
}
```

State machine: `PENDING → RUNNING → {SUCCEEDED | FAILED}`. A job the lake
was running when it stopped or restarted ends FAILED with an `error_message`
that starts with `interrupted:`; resubmit it.

## Health

### `GET /health`

No auth. Runs `SELECT 1` against the catalog database. Returns 200 with
`{"status": "ok", "version": …, "database": "ok"}` when it answers, and 503
with `"status": "degraded"` and `"database": "error: <exception class>"` when
it does not. It does not check Garage. The container healthcheck, the
development start script and Aran's System page read the status code, so a
lake whose database is down shows as down.

## Supported snapshot formats (query)

| content_type | reader | typical `format_options` |
|---|---|---|
| `application/vnd.apache.parquet` (and aliases) | `read_parquet` | usually empty |
| `text/csv`, `application/csv`, `text/tab-separated-values` | `read_csv_auto` | `header`, `delim`, `quote`, `escape`, `encoding`, `all_varchar` |
| `application/x-ndjson`, `application/jsonl`, `application/json` | `read_json` | `format` (`newline_delimited` \| `array`), `records`, `columns` |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `application/vnd.ms-excel` | `read_xlsx` (DuckDB `excel` extension) | `sheet` |

Other content types can be *uploaded* (the lake stores them) but cannot
be queried until support is added. Querying an unsupported type returns
400.
