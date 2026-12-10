# Sidecar security contract

One test suite, run against every Python service Aran calls over HTTP.

```bash
PYTHONPATH=".:aran-lake/src" aran-lake/.venv/bin/python -m pytest tests/sidecar_contract -q
```

`scripts/validate.sh` runs it in both the full and `--offline` paths. It imports each
service's configuration and bearer check directly, so it needs neither Docker nor a
database.

## Why it exists

`aran-lake` and `freyja` had drifted apart while each looked correct on its own:

- freyja served unauthenticated when its secret was unset, logging a warning.
  It reads `tenant_id` from the request body and asserts it to the lake with a
  privileged secret, so that configuration was a cross-tenant read primitive.
- The lake rejected a lowercase `bearer` scheme that freyja accepted, so the same
  client passed one service and got a 401 from the other.
- The lake accepted a whitespace-only secret; freyja rejected it.

Neither service's own tests caught this, because each was internally consistent, and a
written contract did not catch it either. This suite catches it.

## Adding a sidecar

1. Implement the four rules described on the contributor guide's
   [Python sidecar security contract](../../docs-site/docs/contributing/python-sidecar-security.md)
   page. `freyja/api/security.py` is written to be copied.
2. Add an entry to `registry.py` adapting your service to two operations:
   - `resolve(env)` → `{caller_id: secret}`, or raise. Startup-time.
   - `authenticate(env, authorization)` → the matched caller id, or raise. Request-time.
3. Run the suite. Every test now applies to your service.

The adapters exist because the two services implement the contract differently: the
lake through pydantic settings and a FastAPI `Header` dependency, freyja through a
plain resolver and a `Request`. The contract is about behaviour, not shared code. A
service can implement it any way it likes, as long as it behaves identically at the
boundary.

## What is checked

| Rule | Tests |
| --- | --- |
| 1. Fail closed at startup | No secret, blank secret, empty map, malformed JSON, non-object JSON |
| 2. Refuse dev secrets in prod | Dev sentinel rejected under `prod`, allowed under `dev`, real secret accepted |
| Resolution shape | Plural map, singular promoted, plural wins over singular |
| 3. Constant-time comparison | `compare_digest` is called; the comparison loop has no early `break` |
| 4. Wire behaviour | Correct token names the caller; scheme is case-insensitive; absent/blank/scheme-only/empty/wrong-scheme/wrong-secret all 401; whitespace tolerated; the right caller is named among several; a misconfigured service denies |

`test_profiling_sql.py` checks one more thing the two services must agree on: every
statement freyja composes to profile a snapshot passes the lake's SQL screen, for
column headers that spell a statement type or a reader (`Export Value`, `load`,
`Update Date`, `read_csv`).

Rule 3 is checked structurally, by parsing the module, because a timing assertion in
CI would be flaky. It is parsed rather than grepped because both modules mention "break"
in prose explaining why they do not do it.

## The lake's HTTP contract

`lake_http_contract.json` is a second contract, about wire shapes rather than
security: every `aran-lake` route Aran's Java client (`HttpLakeClient`) calls, with
its method, path template, the headers the lake reads on it (names only), the query
parameters and request fields with their JSON types, the status, and the response
fields the client reads. Each entry carries a sample. One entry, `health`, is Aran's
health probe rather than the client's: it names its `caller`, and
`ComponentHealthIndicatorsTest` in `aran-application` checks that the probe asks for
it. This suite does not read the file; two others do:

- `aran-adapters/aran-adapter-persistence`'s `LakeHttpContractTest` (plain JUnit, no
  Docker) runs the real client against an in-process stub built from the file. The
  stub refuses a request the file does not describe and answers with only the listed
  fields, and the test fails on a `LakeClient` method with no entry or an entry no
  call reaches.
- `aran-lake/tests/test_java_client_contract.py` (the lake's suite, Testcontainers
  Postgres) checks that the lake's OpenAPI operation declares every listed query
  parameter, header and request field (the lake ignores a name it does not know, so
  without this a renamed parameter would answer 200 and drop the client's value),
  then sends each sample request to the real app, in file order, and checks the
  status and the listed response fields. `{{<route>.<field>}}` in a sample quotes an
  earlier route's answer: the upload a completion names, the job a poll reads.

A field the lake adds is not listed and breaks nothing. Renaming or dropping a listed
route, header, query parameter, request field or response field on either side fails
one of the two tests. The presigned upload and
download go to the object store, whose contract is S3's, and are not entries.

## More

The [documentation site](https://dtak-upc.github.io/aran/) has the contributor guide.
[CONTRIBUTING.md](../../CONTRIBUTING.md) explains the validation gate.
