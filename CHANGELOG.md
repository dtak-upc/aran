# Changelog

All notable changes to Aran are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project follows [Semantic Versioning](https://semver.org/). **Aran is pre-1.0:
breaking changes land in minor releases.**

This file covers the **platform** (the Java modules, `aran-web`, `aran-lake`),
which share one version. The Python SDK (`aran-client`) and the MCP sidecar
(`aran-mcp`) have their own version numbers; their changes are listed here too.

## [Unreleased]

### Added

- A project switcher in the top bar names the working project on every page and changes it from
  any page. Repositories and Datasets list the working project's rows, with "All projects" beside
  it (`?scope=all`).
- The development stack gives the `demo` account a sample project, built through the API by
  `scripts/dev-sample-data.py`: the seminar files and the demo Postgres (one schema read live,
  one table copied), integrated, with rules and products.
- `ARAN_DB_PORT` moves the development Postgres off port 5432. `./aran start` picks a free port
  when another Postgres holds 5432.

### Changed

- Alignments, Products and the workbench's worksheets pane no longer have a project chooser of
  their own: they read the working project from the top bar.
- `./aran start` starts the demo source Postgres (port 5434) and makes `demo` an owner of the
  development organization.
- CI runs on `ubuntu-24.04` instead of `ubuntu-latest`.

## [0.1.0] — 2026-12-10

The first tagged release. The platform built before the tree was versioned is not itemised;
the entries below are the changes since then, and they include the hardening pass that came
before the tag. "Breaking changes" matters only to a deployment that ran an untagged build:
such a deployment re-creates its databases, realm and Fuseki dataset.

### Breaking changes

- **An Iceberg catalog that names a local file is refused.** A registered catalog tells Aran
  where a table's metadata lives, and a local path or `file:` URL had the query engine read a
  file of the machine Aran runs on; the copy of the table then uploaded its rows into the
  member's dataset. A location must now be `s3://`, `s3a://`, `http://` or `https://`, with no
  `.` or `..` path segment. Anything else is refused with `errorCode` `OUTBOUND_TARGET_REFUSED`
  and a sentence naming the table and the scheme: an import answers `400`, and a query or a
  preview over the table answers `422`, where it used to answer `QUERY_ENGINE_ERROR`.
  *Migration:* a development install that reads a catalog over a local `file://` warehouse sets
  `ARAN_ICEBERG_ALLOW_LOCAL_LOCATIONS=true`; leave it off wherever someone other than the
  operator can register a catalog.
- **A query or an Iceberg copy reads only under its sources' own locations.** A query with a
  live source used to run with no file or network lockdown, and the copy of an Iceberg table
  ran with none at all, so a table's manifest could name a data file on any host, or on the
  local disk, and the engine read it. Every query is now locked down after setup, before its
  views bind (an Iceberg view reads its manifests while it binds), to its own
  working directories plus each live source's bucket or the Iceberg table's own directories
  (its metadata directory, location and write paths), and the copy likewise. A table whose data
  files are in another bucket or on another host is refused, and the error says that the file
  is outside the table's location. A table of an attached relational database still reads.
- **An `aran-mcp` tool that fails says so, with a code.** `list_products` and `read_product`
  mark a failed call as an error (`isError`) and answer one JSON object: `code`, `message` and,
  when there is one, `remedy`. Aran's own codes keep their sentence and take their remedy from
  the server's register; the server's own are `PRODUCT_NOT_FOUND`, `PRODUCT_NAME_AMBIGUOUS`,
  `TOKEN_REFUSED`, `ARAN_UNREACHABLE`, `ARAN_TIMED_OUT` (Aran is up but did not answer in
  time), `REQUEST_FAILED` and `TOOL_FAILED`. Before, an unknown or
  ambiguous product and a refused query came back as a successful call holding
  `{"error": …}` (with `errorCode` for a refused query), and any other failure as the MCP
  library's bare "Error executing tool" text. *Migration:* read `code` and `message` from a call
  marked as an error instead of `error` from a successful one.
- **A JSON file with a key no query could read is refused at bootstrap.** An empty key, a key
  ending in `[*]`, a dotted key over an object or an array, and a key repeated in one object
  used to bootstrap and then fail every query on their class. The refusal names the key. An
  integer beyond the 64-bit range now types its column double; typed integer, it was read as
  NULL.
- **A JSON source's schema describes every record, not the first.** A key that record 1 lacked
  was never a column, and a key typed integer from its first value rounded the decimals later
  records held. Bootstrap now reads the whole document once, streaming, and merges every record:
  each key any record holds is a property, an integer and a decimal give a double, other mixed
  values give text, and a null says nothing about the type. A key that is a list or an object in
  some records and something else in others is one text column holding each value's JSON text. Newline-delimited JSON is read record
  by record. The rule against two arrays of primitives in one object now applies across records,
  so a file with `tags` in one record and `colors` in another is refused where it used to
  bootstrap. A JSON class whose records hold more than 1000 different keys is refused
  as a map keyed by data (one key per id or per date). A JSON file with no object records, or
  with object records beside records that are not objects, is refused; it used to give a dataset
  with nothing in it to query. *Migration:* refresh a JSON dataset to pick up its missing columns and widened types,
  which the refresh reports as schema changes; a file now refused needs one of its two primitive arrays removed or turned into objects, or its
  map turned into an array of objects.
- **The standalone stack's Keycloak keeps its accounts in the stack's Postgres**, in a
  `keycloak` database, so `down` and `up` no longer lose them. An install created before this
  has no such database, and its Keycloak does not start until one is created. Re-importing the
  realm then restores `alice` with the realm file's published password and re-enables `demo`.
  *Migration:* follow "Upgrading an install created before Keycloak used Postgres" on the
  standalone page of the documentation: create the database, reset `alice`'s password and
  disable `demo` before starting the rest of the stack.
- **A grouped query's result follows its `SELECT` list.** A `GROUP BY` query returned its keys
  first, each under its full property IRI with any `AS` alias dropped, then the aggregates, and it
  returned keys the query had not selected. The result now has the columns the `SELECT` list
  names, in that order, under the alias or the property's short name; an aggregate without an
  alias is named by its function (`COUNT(*)`, `SUM`), and a repeated name gets a number
  (`name`, `name0`). *Migration:* a client that read a grouped result by position or by the IRI
  header reads it by the new names. A materialised data product built from a grouped query takes
  the new column names at its next refresh; a virtual one at the first start after the upgrade.
- **The SQL screen refuses text it could read differently from DuckDB.** Wrapper SQL, SQL mode
  in the workbench, the `products` and `sources` JDBC schemas and denial constraints go through
  one screen. It now refuses a `$` outside quotes (dollar-quoted strings, `$1` parameters, a `$`
  in a bare name), a character outside ASCII outside quotes or a comment, a number written
  straight against a name (`1FROM`), a quote or comment that is never closed, brackets that do
  not balance, two string literals in a row, a second statement after a `;`, a control
  character, and a numbered parameter such as `?1`. A wrapper and a constraint may not use `//`
  either. *Migration:* quote a name that needs `$` or a non-ASCII letter, write adjacent
  literals as one, and write integer division with `/` and `floor()`.
- **A wrapper in the active schema that fails the screen stops that organization's queries.**
  The catalogue used to load whatever wrapper text the schema graph held. It now refuses to
  load, and the error names the class and the reason. *Migration:* check your wrappers for the
  constructs above before upgrading; fix a refused wrapper in the Wrapper tab, then rebuild and
  promote.
- **The operator API starts only the operations it lists.** Every operation of every operator
  could be started through `/api/operators`. Now only these can: `bootstrap` and `drift-probe`
  (`bootstrapping`), `profile` (`profiling`), `discover` (`join-discovery`), and `catalog`,
  `cube-evidence`, `explain`, `run`, `rewrite-oql`, `check-oql`, `run-oql` and
  `constraint-impact` (`query-engine`). Any other operation answers 403 on `/invoke` and
  `/submit`, and `GET /api/operators` leaves it out. A dataset or project id in the parameters
  must be one the caller can see, or the call answers 404. `profile` accepts a `snapshotId` only
  as the current snapshot of the `datasetId` sent with it, and no longer accepts `wrapperSql`,
  `classIri` or `federated`. A READ token can no longer run `verify-wrapper`. *Migration:* use the
  project routes under `/api/projects/{projectId}/model` to compile, promote, integrate a source
  incrementally, suggest alignments and discover constraints, and the dataset's `drift` route to
  check a dataset for drift.
- **Rollback follows the promote rule, and a draft no run produced needs an owner.** Any member
  could roll the organization back to any earlier version, and could promote a draft that no
  integration run produced. A rollback now needs an owner, or a member of the project whose run
  produced that version; a version or a draft that no run produced needs an owner. Each entry of
  the versions list carries `canRollBack`. *Migration:* none for owners; a member asks an owner,
  or a member of the producing project.
- **A dataset route answers 404 for a dataset of another repository.** Delete, preview, wrapper
  preview, drift history and the refresh routes looked the dataset up by id alone, so a member of
  one project could reach another project's dataset through their own repository's URL. They now
  answer 404 unless the dataset belongs to the repository in the URL. Incremental integration and
  constraint discovery answer 404 for a dataset outside the project, and a drift repair answers
  400 for a class or property outside the dataset. *Migration:* call each route under the
  dataset's own project and repository.
- **The `/auth` proxy forwards sign-in only.** In the standalone stack it forwarded every path
  to Keycloak, so the admin console, the Admin REST API and the `master` realm answered on Aran's
  port. It now forwards the configured realm's endpoints and Keycloak's static files, and answers
  404 for the rest. *Migration:* administer Keycloak with its admin CLI inside the `keycloak`
  container, as the standalone page of the documentation shows.
- **The built-in `demo` account cannot be added to an organization.** Every route that adds a
  member, or names a new organization's first owner, answers 409 `DEMONSTRATION_ACCOUNT` for it:
  its password is published, so a membership would make that password a working credential.
  *Migration:* create a real account for the person.
- **Every identifier is renamed to Aran, with no aliases.** Environment variables are `ARAN_*`
  and Spring properties `aran.*`; the Keycloak realm is `aran` (clients `aran-web`,
  `aran-backend`, `aran-cli`); the databases are `aran` and `aran_lake`; schema graphs are
  `urn:aran:*`; response headers are `X-Aran-*`; Java packages are `edu.upc.dtak.aran`, Gradle
  modules `aran-*`, and the Python packages `aran_lake`, `aran_client` and `aran_mcp`.
  *Migration:* rename your environment variables and property keys, and re-create the
  databases, the Keycloak realm and the Fuseki dataset — or start from a fresh install.
- **Star columns across a join are named after their class.** `SELECT *` and `Class.*` over a
  join return `IPaper_title` where they used to return `t0_title`; two that would spell the same
  name get `_2`, `_3`, … after the first. A **virtual** data product re-plans at every read, so
  its readers see the new names from the first query after the upgrade; a **materialised**
  product keeps the old names in its stored snapshot until its next refresh. *Migration:* rename
  the columns your client SQL names, and refresh materialised products that are read by name.
- **The `NOSQL_DOCUMENT`, `KEY_VALUE` and `WEB_API` repository types are removed.** They could
  be registered and connection-tested, and no data could ever flow from them. A request naming
  one is refused with a 400, and Flyway `V44` deletes any stored repository of those types
  together with its datasets. *Migration:* export the data to a CSV, JSON or Parquet file and
  upload it, or reach a SaaS API through a Singer tap repository.
- **`SourceConnector` is introspection only.** Its capability half — `accessModes()`,
  `federatedScan()`, `duckDbExtensions()` and `refreshPolicies()` — and `BindingStrategy` are
  deleted: nothing read them. `SourceSchema` is the RDFS graph alone. *Migration:* a connector
  implements `sourceKind()`, `supports()` and `introspect()`, and builds `new SourceSchema(model)`;
  access modes and refresh are decided per repository kind outside the connector.
- **`FILE_SYSTEM` repositories are upload-only.** Aran no longer reads a directory on the
  server for them: scanning one lists nothing, previewing a file by name is refused, and the
  connection test probes nothing. `rootPath` is gone from the repository API (a request that
  still sends it is accepted and the field ignored), and `aran.fs.allowed-roots` /
  `ARAN_FS_ALLOWED_ROOTS` no longer exists. This removes a server-side filesystem read surface.
  *Migration:* upload the file as a dataset of the repository; drop `ARAN_FS_ALLOWED_ROOTS` from
  your deployment.
- **`GET /api/repository-types` no longer returns `connectorAvailable`.** Every repository type
  can take data in, so the flag could only be `true`; each entry is now `{type}`. *Migration:*
  treat every listed type as ingestible.
- **A star over one class names its columns by their short names.** `SELECT * FROM C` and
  `SELECT C.*` answered under full property IRIs, so a data product saved from the most natural
  first query recorded IRIs as its column names. Each column now has the name `SELECT C.prop`
  gives it. A star across a join keeps `<Class>_<property>`. A star column that would take a
  name the query writes itself (a projected property or an `AS` alias), or one an earlier
  column has, gets `_2`, `_3`, wherever the star sits; a named column after a star used to
  become `title0`. A bare `ORDER BY` key reaches a star's columns by the name the result shows
  (`ORDER BY title`, `ORDER BY Author_full_name`); it used to be refused. The workbench shows no
  IRI tooltip on an OQL star's headers, because they are no longer IRIs; SQL over an `int_`
  view still shows them. *Migration:* a JDBC, CSV, Iceberg or MCP reader of such a product
  reads `title` instead of `http://…/title`.
- **A row an enforced rule cannot decide goes to the quarantine view.** A rule that evaluated
  to NULL on a row (a comparison with a NULL column) removed the row from the integrated class
  and from its quarantine view alike, so the row vanished. It is now in `q_<class>`: every row
  of a class is in exactly one of the two views, and several enforced rules act as one
  conjunction. The `constraint-impact` operation's count of such rows is renamed from
  `nullDropped` to `undecided`. *Migration:* a client of `constraint-impact` reads `undecided`.
- **Errors on the Iceberg catalog and file routes use the Iceberg REST error body.** They
  answered problem JSON, in which an Iceberg client cannot find the reason. The body is now
  `{"error": {"message", "type", "code"}}`, with Aran's `errorCode` and licence fields beside
  those three; statuses are unchanged, and a file route's 404 carries a sentence instead of an
  empty body. A refusal written before a route is chosen (a missing or invalid token) keeps
  its earlier body. *Migration:* a client that read `detail` on these routes reads
  `error.message`.
- **The REST reference has readable operation ids and tags.** Every operation has an explicit
  id (`listDatasets`, `createProject`) instead of a generated one (`list_3`, `create_1`), and
  is grouped under a named tag instead of a controller's class name. Paths, parameters and
  bodies are unchanged. *Migration:* a client generated from the earlier document gets new
  method names when it is generated again.
- **Project members have a role.** A viewer reads the project, queries and exports it, and
  keeps worksheets of their own. An editor also changes its content. An admin also manages its
  members; the creator of a project is its admin, and a project keeps at least one (removing or
  demoting the last is a 409 `LAST_PROJECT_ADMIN`). An organisation owner now reads every
  project and manages its members, and changes a project's content only as one of its editors
  or admins. A caller who reads a project and lacks the role an action needs gets a 403
  `PROJECT_ROLE_REQUIRED` that names the role; a project the caller cannot read stays a 404.
  `POST /api/projects/{id}/members` takes a `role` (default `VIEWER`),
  `PATCH /api/projects/{id}/members/{userId}` sets one, and project payloads carry `myRole`.
  The operator operations `bootstrap`, `drift-probe`, `profile` and `discover` need the editor
  role. *Migration:* existing members become editors, and each project's creator (or its
  earliest member) its admin; set a member who should only read to viewer.
- **Each project has a live schema of its own.** Compiling, promoting and rolling back reach
  only that project, and a query reads the schema of the project it names. Another project's
  classes never block a promote: the promote guard and its `REMOVES_OTHER_MODELS_CLASSES`
  refusal are gone. A compile refuses a dataset of another project
  (`DATASET_OF_ANOTHER_PROJECT`). Product table names and cube star names are unique per
  project. `POST /api/query/export` and every query-engine operation require `projectId`; a
  missing or malformed one is a 400 that says a project is required.
  `GET /api/schema/versions` requires `?projectId=`, each version carries `projectId` and
  counts within its project, and a diff across two projects' versions is a 400. A version or
  graph of a project the caller cannot read is a 404. The Python SDK's `connect()`, `query()`
  and `execute()` take `project_id` (or `ARAN_PROJECT`). *Migration:* pass the project with
  every query. Flyway V56 demotes every active version and deletes versions that no
  integration run produced (rollback and restore copies), so each project is rebuilt and
  promoted once before it can be queried; a product or cube pinned to a deleted version keeps
  that pin and goes stale at its project's next promote. The earlier organisation-wide graph
  stays in Fuseki, unread.
- **JDBC has one catalog per project, and the Iceberg catalog one warehouse per project.** A
  project has a *handle*: a SQL-safe name derived from its name (lower case, other characters
  become `_`, a later project of the same handle takes `_2`), returned as `handle` by the
  project routes. JDBC lists one catalog per project the caller can read, each with the
  schemas `graph`, `products` and `sources`. A statement reads the catalog its tables name
  (`research.products.sales`), else the connection's catalog (`setCatalog`, or the `catalog`
  connection property), else the caller's only project; with several projects and none named
  it is refused with the list of catalogs. The single catalog `aran` is gone. The Iceberg
  routes are `/api/iceberg/v1/{prefix}/…`: a client names the handle as its warehouse,
  `GET /v1/config` answers it as the prefix, and the routes without a prefix are gone. A
  catalog or warehouse the caller cannot read is refused in the words of one that does not
  exist. The Python SDK's `project_id` and `ARAN_PROJECT` take an id or a handle, and
  `aran-mcp`'s project filter takes a handle too. *Migration:* with more than one project,
  name the catalog (JDBC) or the warehouse (Iceberg); replace `aran.products.t` by
  `<handle>.products.t`. A three-part name `x.products.y`, `x.graph.y` or `x.sources.y` is
  read as a catalog, so a DuckDB struct access of that shape needs another alias.
- **Two projects of an organisation may have the same name.** `POST /api/projects` no longer
  answers 409 for a name in use: that refusal told a member the name of a project they cannot
  read. The handle stays unique in the organisation and is what tells two such projects apart;
  the later one's ends in `_2`. The web client shows the handle beside a shared name wherever
  it names a project (the projects list, every project chooser, the top bar, a list's project
  column, the command palette), and the create form says when a project you can read already
  has the name. `aran-mcp`'s project filter reads its value as an id,
  then as a handle, then as a name; a name that is no project's handle selects every project
  of that name. *Migration:* a script that relied on the 409 to avoid a second
  project lists the projects first.
- **Every job belongs to a project.** Only people who can read that project list it, read it
  or follow its events. An operator submission takes its project from the dataset it names or
  from `projectId`; one that names neither is a 400, and so is a request whose datasets and
  `projectId` are not all of one project. Enrolling a dataset and `POST /model/suggest` accept
  only the project's own datasets (another project's is a 404; suggest answered 500 before).
  A product's source list shows a dataset of another project by id only. A viewer's schema
  rollback is a 403 `PROJECT_ROLE_REQUIRED`, like every other change. The Python SDK's
  `profile_dataset` takes `project_id`. *Migration:* a job recorded before this release with no
  project is no longer listed or readable.
- **The dashboard summary reports schema versions per project.**
  `GET /api/dashboard/summary` no longer has `activeSchemaVersion` and `draftSchemaVersion`; it
  has `projectSchemas`, one `{projectId, activeSchemaVersion, draftSchemaVersion}` for each
  project the caller reads. The Home tile, the setup checklist and the workbench's no-schema
  guide read the working project's entry. *Migration:* read the entry of the project you mean.

### Added

- **A refused rebuild names what to fix and links to it.** **Integration Failed** on **Compile ·
  Promote**, and the **Check**'s **A rebuild would fail**, name the dataset by its label and
  identifier, the class by its name and the alignment by its label, where the server's sentence
  named them by IRI, and link to the fix: **Open the alignment** opens the **Align** stage with that
  alignment marked, scrolled to and focused (`?stage=align&mapping=<id>`, read once and then
  dropped from the address); **Edit the wrapper** and **Open the wrapper** open the dataset's
  **Wrapper** tab on that class (`?class=<iri>`, likewise read once); **Open the
  dataset** and **Open Enroll** open those. **Details** keeps the server's own sentence one click
  away, and a refusal for several datasets without a schema counts the others. A dataset of
  another project is never named. A failed
  job gains `errorDetail`, the ids the failure names (`datasetId`, `classIri`, `otherClassIri`,
  `propertyIri`, `otherPropertyIri`, `integratedClassIri`, `mappingId`, `columns`), present only on
  a FAILED job that named any; `POST /api/projects/{id}/model/validate` gains `detail` with the same
  keys. Every refusal the schema integration raises while it works through the alignments names
  that alignment. No error sentence changed.
- **`GET /api/schema/versions/{id}/promote-impact`** says what promoting a version would take
  with it, for its own project: the data products whose query reads a class it removes (a virtual
  one stops working, a materialized one fails at its next refresh), the products that read a class
  it changes, the materialized products that turn stale, and the enforced rules on a class it
  removes, with `canPromote` and `promoteRefusal` as the version list has them. Which classes a
  product reads is asked of the active schema, so a product reading a changed class is named as
  such, never as broken. A viewer may read it; a version of a project the caller cannot read is
  not found.
- **A failed connection test names its cause and the field to check.** The register and edit
  dialogs write one sentence under the field it concerns (wrong username and password, a
  database or schema that does not exist, a host that does not resolve, a closed port, a
  catalog's HTTP status) and mark that field, keeping the source's own message below. The
  answer of both test routes gains `cause` and `fields`. A relational test now also checks the
  schema (PostgreSQL, Oracle, SQL Server) and counts the tables it can list, and a socket read
  during the test is bounded by the test's timeout. An object-storage pass says the endpoint
  answered and that the keys, the bucket and the region were not checked. A JDBC driver that
  cannot be downloaded is a failed test with cause `DRIVER_UNAVAILABLE` instead of an error
  response, and its detail says which kind of failure it was without naming a server path. A
  database that connects and then fails to list its tables reads as such, not as a host that did
  not answer. The sentences of a failed test and of a refused address are new.
- **A dataset says whether queries read it yet.** Its **Overview** opens with the answer and the
  step that changes it: not enrolled, enrolled but not compiled, in a draft not promoted, read in
  version *N* as which classes, read live, or read from an earlier copy because a refresh or a
  new version is not rebuilt and promoted yet. The **Datasets** list and a repository's
  **Datasets** tab carry a short form under each status, the **Enroll** stage says whether the
  active schema holds each enrolled dataset, and a finished refresh or new version in the jobs
  panel says queries read the new copy once the schema is rebuilt and promoted. The dataset list
  payload gains a `reach` field (null on the update answer); it is re-read after a compile, a
  promote, a rollback, an enrol and a removal.
- **Enrol many datasets at once.** The **Enroll** stage of the Alignments page has a box per
  dataset, a box that ticks every dataset ready to enrol, and **Enroll selected (n)**. Nothing
  is ticked by default. The datasets are enrolled one request at a time, in the table's order,
  and each gets its outcome: enrolled with its number of source classes, or why not (a dataset
  whose bootstrap has not finished "has no schema yet"). The failed ones stay ticked for a
  retry, and the summary links to **Compile · Promote** once one is enrolled. Changing project
  stops a run. No server change: each dataset is the existing enrol request.
- **One register of error codes.** `aran-core/src/main/resources/aran/error-codes.json` lists
  every code the server answers a refusal or a failure with (the `errorCode` of an error body,
  of a failed operation and of a failed job, and the licence codes): the statuses it travels
  with, the routes that can answer it, what it means and what to do about it. A build fails when
  the server can send a code the register does not list or the register lists one nothing sends,
  and when the web client, the Python SDK or the MCP server compares against an unlisted code.
  No code or message changed.
- **Jobs have a time limit.** A job still pending or running after `ARAN_JOBS_DEADLINE`
  (`aran.jobs.deadline`, 2 hours by default) fails with `JOB_TIMEOUT` and a sentence naming the
  limit, and its thread is interrupted. Aran checks once a minute, from the stored rows, so a job
  whose own last write failed is closed too. A job's outcome is written once: a job that finishes
  after its limit stays failed, and the check never overwrites a job that has just finished.
  What a timed-out job held is released at once: its product is **Failed** and can be refreshed,
  a dataset waiting for its first bootstrap or import is **Failed**, and a refresh records the
  timeout on its last error. A build, import, refresh, new version or compile that returns after
  its limit does not publish its snapshot, copy or draft.
- The Python SDK's HTTP errors carry the server's code and detail: `AranHttpError.error_code`
  (for example `INVALID_OQL`, or `None` when the answer had none) and `.error_data` (for
  `INVALID_OQL`, the stage, position, line, column, token and alternatives). A refused export,
  which now answers 422, raises `AranQueryError` as the old 400 did; a 422 from any other call
  still raises `AranServerError`.
- The Python SDK's errors all carry `.error_code` and `.status_code`, `None` where the failure
  has none (Aran could not be reached, the client is misconfigured). A job that ends FAILED or
  CANCELLED (`wait_for_job`, and `register_dataframe` and `profile_dataset`, which wait on one)
  raises the new `AranJobError`, a subclass of `AranError`, with the job's own code
  (`PROFILING_FAILED`, `JOB_TIMEOUT`, …) and `.job_id`; the message is unchanged.
- **Concept tooltips in the web UI.** A reusable `InfoTip` component surfaces one-paragraph
  explanations of the platform's load-bearing jargon — bootstrapping, profiling, federation,
  wrappers, denial constraints, alignments, join discovery, schema versions, data products and
  their access modes, OQL — next to the screens that first confront a user with each term. Copy
  lives in one module (`aran-web/src/lib/concepts.ts`) so the same concept reads the same on
  every screen.
- **A refused query names the SQL habit behind it.** A query refused for a `JOIN`, a table
  alias, `LIKE`, `IN`, `BETWEEN`, `OFFSET`, a subquery, a function, a column written without
  its class and other habits from SQL now ends its message with one sentence that
  says what OQL writes instead, or that only SQL mode has it. The parser's own words stay
  unchanged at the start of the message, and the `INVALID_OQL` detail carries the sentence as
  `hint` and `sqlMode`. Every door that shows the message carries it: the workbench, the
  Python client, JDBC and a data product's refusal. The workbench's error card shows the hint
  on its own line and, when it points at SQL mode, offers **Open a SQL tab**.
- **"Why Aran" documentation page** (`docs-site/docs/start-here/why-aran.md`): what Aran adds
  next to a lakehouse or an ETL stack, who it is for, and — explicitly — who it is not for.

- **A performance suite for the query engine** (`aran-operators/query-engine`, package
  `…queryengine.harness`), in two tiers. `PerfGateTest` and `PerfGoldenTest` run on every build
  and assert only machine-independent facts — DDL statement counts, snapshots the resolver is
  asked for, views the emitted SQL names, exact row counts over generated data, and plan-shape
  goldens under `src/test/resources/perf-goldens/`. No wall-clock threshold is ever a gate.
  `PerfBenchmarkTest` is opt-in (`make perf`, or `-Daran.perf=true`, or `RUN_PERF=1
  ./scripts/validate.sh` in either mode) and writes `build/perf/report.{json,md}`.
- **Synthetic data at scale**, generated by DuckDB from `range(N)` with every cell a closed form
  of the row index — so a workload's declared row counts and column statistics are computed from
  the data rather than typed by hand, which is what makes a plan golden at scale mean anything.
- **Two performance findings from the suite.** Planning cost rises with the product of
  join-path depth and union fan-in, and deep enough it exhausts the heap rather than merely
  taking a while. Each enforced denial constraint costs about 2 ms of planning on every query,
  catalog-wide, whether or not the query touches its class.
- **A contract between Aran and `aran-lake`**, checked from both sides.
  `tests/sidecar_contract/lake_http_contract.json` lists each lake route Aran calls, its health
  probe included: method, path, headers, query parameters, request fields, status and the
  response fields Aran reads. The Java tests run Aran's real lake client and health probe
  against the file, and the lake's suite checks that the lake reads every listed header,
  parameter and field and sends the same requests to the real lake, so a route, parameter or
  field renamed on one side fails the gate.
- **`LICENSE`** — Apache License 2.0. Until now the repository carried no licence
  at all, which under default copyright law meant no one had the right to use,
  copy, or modify any of it.
- **`NOTICE`** — copyright attribution, and the provenance of the vendored
  constraint-discovery research code (`edu.upc.lima`, `edu.upc.lattice`,
  `edu.upc.data`, `edu.upc.utils`).
- **`SECURITY.md`** — vulnerability reporting via GitHub private advisories with
  an email fallback, response targets the project can actually meet, an explicit
  scope, and a safe-harbour statement.
- **`CHANGELOG.md`** — this file.
- **Third-party notices in every image.** The `aran`, `aran-lake` and `aran-freyja` images
  carry, in `/licenses`, `LICENSE`, `NOTICE` and a list of the third-party software they
  contain, with each component's licence and the licence and `NOTICE` texts it ships: the
  server's jars (`./gradlew :aran-application:generateLicenseReport`), the web bundle's npm
  packages (written into the built bundle as `THIRD-PARTY-NOTICES.txt`) and each Python image's
  installed packages (written by `pip-licenses` in the image build, with the texts it misses
  read from each package's installed files). The upstream texts of the few jars that carry
  none of their own are kept in `third-party-licenses/java`, and the Gradle task fails on a new
  jar outside Apache-2.0 that has neither. Building the lake or the
  sidecar image by hand now needs the repository root as a second build context:
  `docker build --build-context project=. -t aran-lake:dev aran-lake/`.

### Changed

- **The Compile · Promote stage says what waits for a compile.** With every alignment live the
  stage read **up to date** while an enrolled dataset had a newer copy that queries do not
  read, or was not in the active schema at all. It now reads **changes to compile** and names
  those datasets, with the step each needs (rebuild and promote; or add incrementally where
  that is allowed).
- **The drift review, the version comparison and the stopped-query note say what is true.** A
  rename no longer carries a percentage ("85% confident"): the figure is a match score, and the
  line under it already says what the match rests on. A repairable rename reads "Aran knows
  the new name and can update the alignment" instead of naming an IRI. An empty comparison of
  two versions adds that it does not cover the copies of the data each version reads, or the
  enforced rules. After **stop waiting**, the workbench says the server may keep working for
  about four minutes, not two: a query may take two minutes to prepare its sources and two to
  run.
- **The dataset, repository and jobs screens say what happened in plain words.** The dataset
  pages no longer name internal steps ("bootstrap", "Snapshot Binding ID", "triples"); a new
  upload, an applied version and a saved wrapper each say that queries read them after the next
  rebuild and promote, with a link to the rebuild; the **Datasets** button and the repository
  page say **Add datasets**, and the repository page offers it; an upload whose identifier is
  taken links to **Upload it as a new version of** that dataset, and a sheet whose tables are
  all added says so. Registering a repository opens on
  the only project a person may change, the file kind reads **Upload files (no connection
  needed)** and offers no connection test, and a viewer's reason is said once per page. A
  dataset's header offers **Check for schema changes** only where a source can change; the
  Profile tab heads its type **Detected type** and the Overview says which type queries use;
  the wrapper preview heads columns by property name; joins and data products in a delete's
  reach are named in words, each product with what the delete does to it; and a version held
  for review says in the jobs list once it has been applied or discarded.
- **The Check refuses what the rebuild refuses first.** `POST …/model/validate` now answers
  `invalid` with `WRAPPER_STALE` for an edited wrapper that reads a column its source has lost, and
  with `DATASET_OF_ANOTHER_PROJECT` for a dataset of another project in the model, before it runs
  the integration. Both used to pass the Check and fail the rebuild that followed.
- **After a promote the page stays and says the version is live.** **Compile · Promote** reads
  "v*N* is live now." with **Query it in the workbench** and **See v*N* in Schema versions**,
  instead of opening **Schema versions**; **Schema versions** says the same above the history,
  with **Query it in the workbench**. A promote that left later model edits out still says so.
- **The promote confirmation says what the promote takes with it.** Under the class changes, a
  section **What this takes with it** names, with a link, each product of the project that stops
  working or fails at its next refresh because it reads a removed class, and each that reads a
  changed class; counts the materialized products that turn stale; and lists the enforced rules
  on a removed class, which stop applying. Each list shows five and counts the rest. When nothing
  is reached it says so in one sentence; when this cannot be read it says so and the promote
  stays possible. A promote the server would refuse is not offered: the dialog shows the reason
  and its button stays disabled. A draft that has become the active version since the page was
  read (promoted from another tab) is said to be live already, never offered to replace itself.
- **Promote is offered only where the server would accept it.** Each row of
  `GET /api/schema/versions` gains `canPromote` and, when it is false, `promoteRefusal`: the
  sentence the promote itself answers with, for a draft a newer compile replaced, a version
  already promoted, or a caller without the editor role. The two are decided by one rule, so the
  page and the promote cannot disagree. **Schema versions** and **Compile · Promote** keep such
  a draft's **Promote** disabled with the reason beside it (on **Schema versions**, one sentence
  per reason, naming every draft it applies to), and **Home** no longer lists a replaced draft as
  waiting to be promoted. After the promote, **Compile · Promote** no longer shows the draft's
  comparison with the schema it has just replaced.
- **Saving a materialised data product builds it in the same step.** The workbench's "save as
  data product" dialog offers **save and build** as its main action, with **save only** beside
  it; a virtual product, which has nothing to build, keeps one **save**. After **save and
  build** the dialog shows the build's progress, may be closed while it runs, and ends with the
  number of rows built. The product stays saved whatever its build does, and the dialog says
  why there is none: a build that cannot start (a storage limit, a role taken away) leaves it
  `DRAFT`, and a build that starts and then fails leaves it `FAILED`. The server is unchanged:
  the client creates the product, then starts its build.
- **A product that has never been built offers "Build", not "Refresh".** The same control on
  the products list (**⟳ build**) and on the product's page (**Build**, **Building…** while it
  runs) reads **⟳ refresh** / **Refresh** once the product has a snapshot. The sentences that
  told a person to refresh a product with no snapshot (its preview, its connect section, its
  download, the agents panel, a failed first build) now say to build it.
- **The shell, Home, sign-in, Projects, Administration, API tokens and Activity say what is
  true.** The health dot says offline only when Aran itself does not answer, names a component
  that is down otherwise, and probes the realm people sign in to. An address that names no page
  shows "Page not found" instead of Home. Home's checklist opens the Alignments stage each step
  needs, counts ready datasets, and its tour points at the checklist when there is no project;
  every button that creates a project says "Create project". The project panel names who created
  a project, shows its handle, keeps your role current after a change, asks before making
  someone an admin or lowering your own role, and says when a linked project cannot be opened.
  The API tokens example uses the Python client with the chosen project's handle, and both token
  tables say "Read only" or "Full access". On Activity a member is offered only the kinds they
  can see and action codes move to a hover. On Usage a name opens that person's activity.
- **Alignments and Schema versions say what is left to do.** The Alignments header says
  "Changes to compile", "Draft v*N* not promoted" or "Up to date" from the same facts as the
  stage tabs, and asks for a project instead of opening the first. After a rebuild that holds
  every accepted alignment the Compile stage says the draft is built and waits for its promote,
  with **Promote** in that message, instead of asking for another rebuild; the graph id moved into the Turtle disclosure. Review
  names its buttons by their labels, leads a join suggestion with what it found ("many to one",
  not "n..1") and says an exact join score tops out near 50 %. The alignment preview and the
  Check no longer offer an alignment the Add then refuses (two classes of one dataset under one
  class), the Check says where an `Int_` name comes from, a property's class is named in the
  Align graph and the accepted list, an accepted alignment names the member who added it, and a
  reloaded draft lists its deferred alignments. **Schema versions** says **Restore** for a
  version newer than the active one and words that confirmation as a restore, marks a compared
  pair "(older)" and "(newer)" and a single pick "(selected)", and its
  read-only note names the project; for an organisation owner outside a project, that note on
  Alignments and on Schema versions links to the project's members.
- **Plainer words in the workbench, on data products and on class pages.** A failed statement's
  engine error is said once, without the driver's wrapper or a guessed catalog table, and a
  property, literal or HAVING error names the class rather than the planner's alias (`t0`). A SQL tab says which
  tables it reads and why a table is not there. Share copies the saved worksheet's link when the
  tab is saved, the "to a file…" exports show only for a result larger than the page, the save
  dialog says the table name readers will use, the product list confirms a delete, "use with
  agents" is disabled with the reason an agent cannot read the product, and the classes list
  names its project.
- **The documentation pages moved to addresses that name their sidebar group.** The sidebar
  is grouped by what a reader came to do: Start here, Use Aran, Query language, Connect your
  tools, Run Aran, Reference, How it works and Contribute. Each page now lives under its
  group's address (`/docs/start-here/`, `/docs/use/`, `/docs/oql/`, `/docs/tools/`,
  `/docs/run/`, `/docs/reference/`, `/docs/how-it-works/`, `/docs/contributing/`), so
  `/docs/administration/standalone` is now `/docs/run/standalone` and
  `/docs/programmatic-access/jdbc` is now `/docs/tools/jdbc`. Every old address redirects to
  the new one, with its anchor, and the redirects stay. The web client links to the new
  addresses.
- **The web client knows your role in each project.** In a project you only read (as a viewer,
  or as an organisation owner who is not one of its editors) every page and tab still opens,
  every control that changes the project is disabled, and one sentence says why. Queries,
  exports, previews, dry runs and your own worksheets stay enabled. The projects list and the
  project choosers show your role. A change the server refuses for want of a role shows the
  server's sentence and reads your roles again. A product's connect section names the
  project's handle: the catalog in its JDBC statement, the Iceberg warehouse and the SDK's
  project. The demo has a second project that the demo user only reads.
- **A JDBC error carries no server stack trace.** The client gets the message, the error code
  and the SQL state. An unexpected failure's trace goes to the server log; a refused statement
  is logged at debug level only.
- **A JDBC error carries Aran's code and a standard SQLState.** The message holds the code in
  square brackets (`[INVALID_SQL] …`, then the words it had before; the driver puts its own
  words in front of the bracket), and `getSQLState()`
  answers by the code's kind: `42000` for a statement the engine refuses, `0A000` for a write or
  a prepared statement, `3D000` for a catalog you cannot read, `08006` when a service Aran
  depends on is down, `42501` and `54000` for a licence refusal and a licence limit, and `HY000`
  for a statement that failed while it ran. A write or a prepared statement is refused with the
  new code `UNSUPPORTED_STATEMENT`. A failure on the server nobody anticipated
  (`OPERATOR_EXECUTION_FAILURE`) no longer passes on the text the server threw, which could name
  a temporary file; it says the operation failed and gives a reference the administrator finds
  in the server's log. Before, the SQLState was `00000`. *Migration:* a client that
  matched the start of the message must allow for the bracketed code in front.
- The from-source stack (`make all`, `make dev`) runs with `ARAN_LICENSING_MODE=unlimited`, as
  the standalone install does. It ran under the seeded plan's limits of 5 users and 3 projects.
  Set the variable before starting to try another mode.
- The response of `POST /api/projects/{id}/model/runs/{runId}/promote` gains
  `laterModelChanges`: true when the model was edited after the run read it, so those edits are
  not live and the model is marked for a full rebuild.
- A rebuilt draft no longer carries the note `Replacement draft version N`. **Schema versions**
  offered that text as the promote's notes, so it was recorded as if a person had written it. A
  draft's notes are now empty until a promote adds some, and a rollback's new version is noted
  `Rollback to version N`.
- **One query may spill at most 10 GiB to disk.** A query that sorts, joins or groups more than
  fits in memory used to write as much as it needed, until the disk was full for every other
  query and for the lake. Past the limit it now fails with an error naming
  `max_temp_directory_size`. `ARAN_QUERY_MAX_TEMP_DIRECTORY_SIZE` sets it; the limit is per
  query. A data product build has the same limit.
  *Migration:* a product whose build needs more spill than that needs a higher setting.
- The workbench pager says that each page runs the query again, that pages can repeat or skip
  rows without `ORDER BY` on a unique column, and that an export has every row.
- The rollback confirmation says that queries go back to the data copies the target version
  recorded, so a dataset refreshed since then reads its older copy until the next rebuild and
  promote. It listed every other effect of a rollback but not this one.
- The join discovery panel lists **Exact value overlap** first and labels the learned model
  **Predicted join quality (experimental)**, with a line saying that the model receives fewer
  inputs than it was trained on and that its scores are a rough ranking. The how-to on join
  discovery says the same. The default method is still the exact one.
- **A second backend against the same database refuses to start.** The startup sweep fails every
  job left pending or running, so a second backend used to fail the first one's live imports,
  rebuilds and materializations. Startup now takes a PostgreSQL advisory lock before it migrates
  the database, holds it until the backend stops, and fails with "Another Aran backend is already
  running against this database" while another backend holds it. A crashed backend does not
  usually block its own restart: the lock goes when PostgreSQL sees its connection close. If the
  backend's host died or the network was cut, PostgreSQL keeps the lock until its TCP keepalive
  ends the connection, about a minute later: the backend asks for a short keepalive on that
  connection.
  `ARAN_SINGLE_INSTANCE_ENFORCE` (default `true`) turns the check off.
  *Migration:* an update that starts the new backend before stopping the old one now fails to
  start it; stop the old backend first. Compose already does.
- **An operator invocation that fails on the server answers 500, and an unknown operator 404.**
  `POST /api/operators/{id}/invoke` answered 422 for every failure, so a failure Aran did not
  anticipate (`OPERATOR_EXECUTION_FAILURE`) read as a refused request. It now answers 500 with the
  same body; a refusal stays 422 and an outage 503. An operator id that names no active operator
  answered 422 with `OPERATOR_NOT_FOUND`; it now answers the 404 problem body
  `POST /api/operators/{id}/submit` already gave. *Migration:* a client that branched on
  `OPERATOR_NOT_FOUND` should branch on the 404.
- **A failed export answers the engine's code and detail, not a 400.** `POST /api/query/export`
  turned every failure of the query into `400` with the engine's sentence, so a client read a
  server fault as a wrong query. A refused query now answers `422` with `errorCode` (for
  example `INVALID_OQL`) and, where the engine gives it, the structured `data` the workbench's run
  carries (stage, position, line, column, token, alternatives); a failure Aran did not anticipate
  answers `500` with `OPERATOR_EXECUTION_FAILURE`; an outage stays `503`. An empty query or an
  unknown format is still `400`. *Migration:* a client that read a refused export as a 400
  should read the 422.
- **A service Aran depends on that is down answers 503, not 500.** When the database, the graph
  store (Fuseki), the lake or Keycloak cannot be reached or does not answer in time, a request
  answers `503` with `errorCode` `DEPENDENCY_UNAVAILABLE`, a `component` naming the service
  (`DATABASE`, `GRAPH_STORE`, `LAKE` or `IDENTITY_PROVIDER`) and a sentence saying to try again
  shortly. It answered "An internal server error occurred." The body names no host or address;
  the server logs one warning with the cause. An error the service itself answered keeps its
  previous status. A query the lake or the graph store cannot serve is reported the same way: a
  workbench run, an export, a drift check and a product preview answer this 503 instead of a
  refused query carrying the adapter's text, and a JDBC client gets the same sentence as its
  error. *Migration:* a client that retried only on 500 should retry on 503 too.
- **An alignment that puts two classes of one dataset under one integrated class is refused,
  and so is one that puts two columns of one source class under one integrated property.** The
  first shape (two arrays of objects in one JSON file, aligned into one class) gave the class's
  two sources one view name, so the class failed to query or returned one source's rows twice
  and the other's not at all. The second kept one of the two columns and dropped the other
  without a message. Adding or accepting such an alignment answers `400` naming both classes and
  the dataset, or both columns; the **Check** and a full rebuild refuse a model that already
  holds one. A join's label names a property too: the **Check** and the compile refuse a join
  that puts a second column of a class under its label's property, and a join of an integrated
  class with itself. *Migration:* a model that holds either shape no longer compiles. Give each class of the
  dataset its own integrated class, and align only one column of a source class with each
  integrated property.
- **A relationship name belongs to one join.** Two joins that shared a relationship name under
  different labels (`custCountry|hasCountry` and `suppCountry|hasCountry`), or under one label
  between two different pairs of classes, both compiled and promoted, and every query through
  that name was then refused as an ambiguous join property. Adding or accepting a join whose
  relationship name an accepted join of another label holds now answers `400` naming that
  join; the **Check**, the compile and the incremental add refuse a model in which one
  relationship name has two labels, two pairs of classes or two directions
  (`INVALID_ALIGNMENT`). Several sources of one class on one join, which share label and
  relationship, are unchanged. The **Add Alignment** form previews the refusal. *Migration:* a
  model that holds such a pair no longer compiles; give each join a relationship name of its
  own.
- **A denial constraint is refused when it holds a subquery, and enforcing one checks it
  again.** A rule may reference only its class's own columns: `title = (SELECT 1)`, or a bracket
  that opens with `FROM`, `VALUES (`, `TABLE`, a pivot or another query form, is refused when it
  is saved. Ticking **enforced** now re-validates the rule against the class as it is served and
  runs it once over every row the class's sources give, including rows its other rules set aside; a rule that fails either is refused with a `400` that names it and
  gives the engine's reason, and stays unenforced. A rule whose class is not in the active schema
  version cannot be enforced until that version is promoted. On a class read live from its
  source, enforcing runs one query on the source. Un-ticking is never checked.
  *Migration:* a rule already enforced keeps working as before; rewrite a stored rule that holds
  a subquery before you enforce it again, and promote a class before enforcing its rules. A rule
  holding `trim(FROM x)` is refused as a subquery; write `trim(x)`.
- **One word for one concept, in the web app and in the server's messages.** The web app says
  *organization* where some screens said tenant or workspace, *alignment* where some said mapping
  or correspondence, and *members* and *active schema* throughout, in American spelling. The
  server's error sentences use the same words: `only an organization owner can view storage`,
  `1 accepted alignment depends on this`. Error codes, field names and routes are unchanged.
  *Migration:* a script that matches on the text of an error message needs the new wording; match
  on `errorCode` or the status instead.
- **The standalone stack caps each container's log** at 5 files of 20 MB. Docker kept every
  container's whole log, so a service failing in a restart loop could fill the host's disk.
  The first-run password banner in `aran-app`'s log is now lost once that log rotates past it;
  `./aran admin reset-password` sets a new one.
  *Migration:* `docker compose -f compose.standalone.yml up -d` recreates the containers with the
  cap. Copy the first-run password before you do, if you still need it from the log.
- **Join elimination is off by default.** The planner removed a join that a declared foreign
  key made redundant. The key is the source database's statement about its own tables, while a
  query reads lake copies taken by separate imports, and nothing checks the key on those copies:
  with the copies out of step the rewritten query returned rows the join would have dropped. The
  rewrite is now experimental and runs only with `ARAN_PLANNER_JOIN_ELIMINATION=true`
  (`aran.query.planner.join-elimination`). When it is on, it also keeps the join whenever the
  class it would remove has an enforced denial constraint or a wrapper that does more than select
  columns, because rows that view drops would otherwise come back; whenever a wrapper on either
  side is anything but one `SELECT` straight from its table that hands the key column over as
  it is; and whenever the key is not an integer on both sides, stored as one in the referenced
  copy, because text and decimal keys do not keep the database's notion of equal through the
  copy.
  *Migration:* none. A query that lost its join keeps it and returns what the join returns.
- **One exception type for the services' state conflicts (409).** `StateConflictException` is
  removed: the dataset-version, dataset-rename and promote refusals throw `ConflictException`, and
  `PromoteConflictException` extends it. Their HTTP answers are unchanged — the same 409, title,
  `detail`, `errorCode` and, on a promote refusal, `classes` and `projects` — and each is now
  logged at DEBUG with its code, as the other conflicts already were. The identity provider's
  `ACCOUNT_EXISTS` and the database's unique-key `CONFLICT` keep their own handlers.
  *Migration:* code that embeds `aran-core` and caught these refusals as `IllegalStateException`
  or `StateConflictException` catches `ConflictException`, a plain `RuntimeException`.
- **A refused `POST /api/tenant/members` carries an `errorCode`.** The 409 for a person the
  organization cannot add keeps its `status`, `title` (`Conflict`), `detail` sentence and
  `instance`, and now also names the refusal: `ALREADY_A_MEMBER`,
  `MEMBER_OF_ANOTHER_ORGANIZATION`, `ACCOUNT_NEVER_SIGNED_IN` (the identity provider holds an
  account that has never signed in to Aran) or `NOT_REMOVED_FROM_THIS_ORGANIZATION` (an account
  in no organization that this one did not remove, so not its to re-enable). The identity
  provider's own refusal stays `ACCOUNT_EXISTS`. Nothing else in the body changes.
  `MemberConflictException` is removed from `aran-core`; the service throws `ConflictException`.
  *Migration:* none required; a client that told these refusals apart by their sentence can
  branch on `errorCode` instead.
- **The web UI's lists are one table, and each sorts, moves and keeps its actions in view the
  same way.** Rows are a little roomier than before; a list's columns, words and the order it
  opens in are unchanged.
  - *Press a column heading to sort*, and press it again to reverse; a screen reader hears which
    way. Until then a list keeps the order it always had, and a row with nothing to sort by (a
    version never promoted, a class with no row estimate) goes last either way. New: data
    products by name, row count and the age of their data; cubes by name, fact class, dimension
    count and creation date; a product's columns by name and type, and its reads by count, rows
    and last read; integrated classes by name, source count, estimated rows and the products that
    read them, and a class's properties by name and type; a dataset's source schema by class,
    property and type; a repository's datasets by name; schema versions by number, creation date
    and promotion date; the alignments' Enroll list by dataset, the accepted alignments by either
    side, concept, kind and date added, join discovery's candidates by either attribute and
    score, and your API tokens by name, last use and expiry. Administration's lists sort as they
    did.
  - *Move between rows with the arrow keys, Home and End*, from anywhere in a row of a list whose
    rows hold a control, Administration's included: focus lands on the row's main control — the
    name's link in the products, the classes and a repository's datasets, "view cube.yaml" in the
    cubes, the checkbox that picks a row in the version history, the review queue and join
    discovery, Browse in the Enroll list — and passes over what a row shows under it (a product's
    failure, a candidate's evidence). A text field, a list box or a radio button keeps its own
    arrow keys.
  - *The actions stay on screen* while a list scrolls sideways: at every width in the cubes, the
    version history, the Enroll list, the accepted alignments, the review queue and the rejected
    pairs; in the data products list from 768 px wide, with the product's name kept in view from
    1024 px. On a phone the products list scrolls as one, so the age under each product's name is
    never covered.
- **`aran-lake` records which Aran user created each snapshot, upload and import.** Aran now
  sends `X-Actor-Id` on every lake call a user — or a background job a user started — is
  behind, and the lake records the user as `created_by` on the snapshots, uploads and imports
  Aran creates, which until now was empty on every row. An import's snapshot carries its job's
  user. Aran also passes the user to FREYJA, which forwards it on the reads it makes while
  profiling; the lake does not record reads. Aran's own scheduled work (dataset refresh) sends
  none. The header is attribution from an authenticated caller, not authority: the lake checks
  nothing against it.
- **One correlation id threads Aran's, FREYJA's and `aran-lake`'s logs, background jobs
  included.** The `X-Correlation-ID` of a request reaches the jobs it starts (it was lost at the
  job boundary, so a job's lake calls carried none), and Aran sends it to FREYJA as well as to
  the lake. The lake logs it as `correlation_id` on every line it writes for the request, FREYJA
  ends each line it logs for the request with `[correlation_id=…]` and forwards the id on its lake
  reads — in both, the line for a request that failed with an unhandled error included — and with
  `ARAN_LOG_FORMAT=ecs` Aran's own lines carry the acting user as `actorId`. Both services trim
  the id and cut it to 128 characters, and FREYJA ignores one that is not printable ASCII, which
  it could not forward.

- **Tenant isolation in the platform database rests on one mechanism: the tenant each query
  names in its own predicate.** The Hibernate tenant filter that some repositories also enabled
  is removed. It never applied to a load by primary key or to native SQL, could be enabled only
  inside a transaction, and covered only some repositories, so it was never a boundary. Every
  query but one already named its tenant; that one, the join behind accepted mappings by
  application state, named it on one side only and now names it on both. A build-time test
  fails on any repository query that does not name its tenant. Nothing to configure, and no
  response changes.
- `scripts/standalone-smoke.sh` reads the first-run password from `aran-app`'s log when
  `ARAN_ADMIN_PASSWORD` is not set, so a fresh standalone stack is checked with one command. It
  waits up to a minute for the banner, which the backend prints a few seconds after its API
  starts to answer.
- **Licence metadata now matches the licence.** `aran-client/pyproject.toml` and
  `aran-lake/pyproject.toml` declared `Proprietary`; `aran-lake/README.md` said
  "Proprietary — UPC Barcelona, DTAK group"; `aran-web/package.json` declared
  nothing. All four now say Apache-2.0.
- **Versions reconciled onto one platform number.** The tree carried four
  unrelated versions (`0.1.0-SNAPSHOT`, `0.0.0`, `0.1.0`, `0.2.0`) and no tags.
  The platform — Java modules, `aran-web`, `aran-lake` — is now `0.1.0`;
  `aran-client` keeps its own lineage. `aran-lake`'s health endpoint reports
  `0.1.0` where it previously reported `0.2.0`; its API history is preserved and
  relabelled in `aran-lake/docs/v0.2-changes.md`.

### Removed

- **The HBase (Phoenix) engine is no longer offered.** It never ran against a real cluster, and
  a form entry that cannot bring a row in read as a feature. It is gone from the engine list,
  and registering or updating a repository with it is refused with a 400. Its code stays until
  a run against a cluster has been watched.
- **`aran-lake`'s `POST /api/query` no longer answers JSON.** It always returns an Arrow IPC
  stream. The JSON form was selected by a query parameter named `accept` (not the `Accept`
  header its documentation named), no client used it, and it lost the column types.
  *Migration:* a client that sent `?accept=application/json` reads the Arrow stream instead
  (pyarrow: `pa.ipc.open_stream(body).read_all()`).
- **FREYJA's `/operators/distance` no longer takes `population_stats`, nor `/operators/rank`
  `top_k`.** Both were accepted and ignored: distances were never z-score normalised, and the
  ranking always held every candidate. Both request models refuse unknown fields, so a request
  still sending either now gets a 422. Aran never sent either. *Migration:* drop the field from
  a direct caller's request; keep the first *k* entries of the ranking yourself.

### Fixed

- A workbench query stopped at its time limit says so. It read
  `Query execution failed: INTERRUPT Error: Interrupted!`; it now reads "The query took longer
  than 2 minutes, the limit for a query that returns a page of rows, and was stopped." Every
  other failure keeps its message.
- The REST reference says what each operation answers. Almost every operation listed only a
  200; each now lists the success it really answers (201 for a create, 202 for a job start,
  204 where there is no body) and the errors it can answer, each with the body the server
  sends: the problem body with its `errorCode` and, where they apply, its licence and outage
  members, or the Iceberg error body on the Iceberg routes. The reference names how to sign in
  (a bearer token: a Keycloak access token or an API token), marks the two routes that need
  none, gives `If-Match` on a worksheet save as required, and carries Aran's title and the
  build's version instead of the generator's defaults. No route's behaviour changed; a client
  generated from the reference may type the bodies of 201, 202 and 204 answers differently
  when it is generated again.
- A refresh whose bootstrap fails on the new copy puts the previous copy back, with the status
  the dataset had, as a failed new version of an upload already did. The dataset used to turn
  failed and point at a copy its schema did not describe, which a query reading that copy
  could serve. The job still fails with the bootstrap's reason. A dataset that never had a copy
  keeps the new one and turns failed, as before.
- A dataset is refreshed by one job at a time. A refresh asked for while a refresh or the first
  import of the same dataset runs is refused with `409 DATASET_BUSY`, and a scheduled refresh
  that falls due meanwhile is skipped without recording a failure. Two refreshes at once could
  each take the other's new copy for the previous one and, when one failed, put the wrong copy
  back.
- A scheduled refresh that cannot start, because its source is unreachable or another job holds
  the dataset, no longer cancels the other refreshes that fell due in the same poll. They were
  lost until their next interval.
- A previous copy put back after a failed refresh, a refresh blocked by schema drift or a failed
  new version keeps the age it had. It used to read as taken that moment on a product's sources.
- **An Iceberg table whose manifests cannot be read no longer stops the backend.** On the
  bundled DuckDB, a manifest the engine could not read while it prepared a scan (a missing file,
  a failing store, a refused connection, or a manifest outside the table's own location, which
  Aran now refuses to read) ended the whole backend process, or the profiling sidecar. Aran now
  reads a table's manifests before it scans the table, and a failure is an ordinary error that
  names the table, gives the engine's reason and fails only that query, verify, product read or
  import. *Known limit:* a store that answers that check and then fails the read that follows
  (a failing or hostile store, a manifest evicted from the engine's cache in between, or a
  metadata file overwritten in place) can still stop the backend until the engine is upgraded.
- A page that reads one project's schema no longer loads for ever when there is no project to
  read (the workbench, Schema versions, Integrated classes, a class page, the command palette
  and the schema map). Someone with no project is guided to create one; someone with several
  and none chosen is asked to choose, and a Run is refused with the same sentence.
- The Check on the compile stage works again: it always answered that a project was missing.
- Removing a person from the organisation waits for a role change of one of their projects that
  is under way. Before, the two could cross and leave a project with no admin.
- Promotes and rollbacks in one organisation now happen one at a time, and a promote marks the
  old version `HISTORICAL` and the new one `ACTIVE` in one database transaction. Two promotes at
  once could each replace the active schema and record the other's version, so queries read a
  schema other than the one **Schema versions** shows; the second promote of one draft could
  also fail on a database constraint. It now gets `409 NOT_A_DRAFT`. When a promote fails after
  the active schema was replaced, the previous one is put back before the error is reported.
- A second rebuild of an integration model while one is still running is refused with `409` and
  the error code `COMPILE_ALREADY_RUNNING`, and the body carries the running job's `jobId`.
  Two compiles of one model used to run side by side, each writing a draft and racing for the
  model's run. **Alignments** follows the running compile instead of showing an error.
- Promoting a full rebuild no longer clears the model's rebuild mark when the model was edited
  after the rebuild read it, for example a wrapper saved or an applied alignment rejected while
  it ran. Those edits were in neither the promoted schema nor the mark, so the next incremental
  add was accepted over a model the active schema did not match. The mark now stays set and
  **Alignments** says the changes are not live.
- Two rebuilds that finished at the same moment in one organisation could take the same draft
  number, and the second failed on a database constraint. Draft numbers are now taken one at a
  time.
- Promoting a draft again after a promote that made it active but failed before recording the
  project's baseline now finishes that promote. It used to answer `409 NOT_A_DRAFT` for ever,
  and the project could not add a source incrementally until it rebuilt and promoted again.
- In the standalone stack, reloading a page or opening a link while signed in no longer leaves
  a blank page. The sign-in library checks for an existing session in a hidden frame that ends
  on `/silent-check-sso.html`, and the backend served that page, like every other, with
  `X-Frame-Options: DENY`. The browser refused the frame and the check never ended. That one
  page is now served with `SAMEORIGIN`; every other page keeps `DENY`.
- The web client no longer waits for ever on its start-up sign-in check. If the check has not
  answered after 15 seconds, the client starts signed out and logs why, and the sign-in button
  works as usual. This is what a deployment sees whose own web server forbids frames for every
  file; the production build page says which header to send instead.
- A dataset whose bootstrap cannot build the reading query (the wrapper) of one of its classes
  fails with `BOOTSTRAP_FAILED` and the class's name. It used to turn ready with that class left
  without a wrapper: the class could be enrolled and aligned like any other, and after the
  compile it gave no rows and no error. A compile now refuses such a class as well, with
  `SOURCE_CLASS_WITHOUT_WRAPPER` and the class's name, so a dataset bootstrapped before this
  change is caught: re-bootstrap it, then rebuild.
- An export, and a JDBC read of any of the three schemas, stops once its query has run for
  15 minutes and returns *The query took longer than 15 minutes, the limit for an export or a
  JDBC read, and was stopped.* These ran with no time limit at all, so a runaway query held a
  request thread and a database connection until it finished, long after its client had
  gone. `ARAN_QUERY_EXPORT_TIMEOUT` sets the limit; a data product build still has none.
- A large upload, import or data product build no longer fails while the lake is still taking
  its copy. To finish an upload the lake reads the stored file again to check its hash and then
  copies it, and Aran waited 30 seconds for that answer, so a file of a few gigabytes failed in
  Aran although the lake went on to keep the copy. Aran now waits as long as it does for the
  upload itself, 10 minutes.
- A data product larger than the server's free memory can be built. The build read its
  result file into memory before uploading it, so a large product failed with an
  out-of-memory error, and one over 2 GiB could never be built. The file is now streamed to
  the lake from disk.
- Previewing a data product (and an agent's `read_product`), a dataset's stored copy and a
  wrapper no longer holds the whole copy in the server's memory. Each downloaded the copy into memory to read a few rows from it, so a large
  copy cost its full size in memory for every preview, and a copy over 2 GiB could not be
  previewed at all. The copy is now streamed to a temporary file and read from there.
- A table imported from PostgreSQL that is larger than the server's free memory can be
  bootstrapped. Bootstrap downloaded the lake's copy into memory to read its schema, so an
  import up to the lake's 10 GiB limit succeeded and then failed with an out-of-memory error,
  and one over 2 GiB could never be bootstrapped. The copy is now streamed to a temporary
  file, and only its parquet footer is read. A CSV or JSON upload is still read into memory
  to bootstrap; the upload limit bounds its size.
- A JDBC client can no longer make one fetch hold a whole result in the server's memory. A
  fetch returns at most 10 000 rows, whatever fetch size the client sets; the driver fetches
  again until every row has arrived.
- A federated PostgreSQL source that stops answering fails a query after 10 seconds instead
  of holding it for minutes. Connecting to the source had no time limit of its own, and
  stopping a query does not interrupt a connection attempt, so a host that dropped packets
  held the query until the operating system gave up. MySQL and MariaDB sources have no such
  limit, because DuckDB's MySQL connector offers no connect timeout: a host that drops packets
  holds the query until the operating system gives up, and a host that accepts the connection
  and then sends nothing holds it until the source closes the connection.
- Aran removes, at startup, the temporary files a run stopped by force left behind: query working
  directories, DuckDB spill directories, database import files, and the scratch files of a tap
  (its settings file holds the tap's credentials), a bootstrap, a preview and constraint
  discovery. They stayed until someone
  deleted them, so each crash left its downloads and results on disk, and a crash caused by a
  full disk left the disk full for the next start. The log says how much was removed. Everything
  there older than the new start is removed, so one backend must own the temporary directory.
- A query no longer fails because another query's cache fill evicted a file it was reading. The
  snapshot and wrapper-output caches deleted their least recently used files as soon as they went
  over budget, including files a running query had bound, which then failed with a missing-file
  error. A file stays until every query reading it has ended, and the cache shrinks back to its
  budget then.
- Binding a query's sources now counts against the query's time limit. Before the query runs,
  Aran attaches each live source, binds each view and may cache a wrapper's output; none of it
  had a limit, so a slow source held the request before the query's own timeout started. Past
  the limit the query fails with *Preparing the sources took longer than 2 minutes and was
  stopped.* An export and a JDBC read use the export limit; a data product build has none. The
  limit cannot end a connection attempt, which only the PostgreSQL connect timeout above bounds.
  A wrapper whose output takes longer than the limit to cache is not cached again until a
  restart, so the next query reads the wrapper directly instead of failing the same way.
- The demo's dataset page no longer sends a request the simulation cannot answer. Its
  refresh-policy read left the page and failed, and the page logged "Failed to load refresh
  policy". The demo answers that its datasets, all uploads, have no refresh policy, and the demo
  check fails on any `/api` request that leaves the page.
- The class picker on a dataset's **Constraints** tab has an accessible name, "Class the
  constraints apply to"; a screen reader announced it as an unnamed combo box. The demo-mode
  accessibility check now runs every WCAG A and AA rule axe has, not only colour contrast, over
  the ten list pages and a dataset's Overview, Profile, Wrapper and Constraints tabs. The
  **Alignment Creator** heading no longer skips a level, and the selection column of **Schema
  versions** has a header a screen reader can read.
- The **Profile** tab of a dataset read live from its source no longer shows an error for
  having no copy. It says, in a neutral line, that the dataset is read live and that there is no
  stored copy to profile. A dataset that should have a copy and has none still shows the error,
  reworded: "This dataset has no stored copy yet, so there is nothing to profile."
- An agent keeps reading a data product while its refresh runs and after a refresh fails. The
  MCP sidecar listed only `READY` and `STALE` products, so such a product vanished from
  `list_products` and `read_product` while JDBC and the Iceberg catalogue went on serving its
  previous build. The sidecar now lists a product when it has a snapshot, as the server serves
  it, or when it is virtual and `READY`, and reports each product's `status`. The dialog behind
  **use with agents (MCP)** says which build an agent reads and that the last refresh failed or
  that a refresh is running.
- A bootstrap, import or refresh whose profiling step fails says so. The step's failure was
  dropped, so the dataset turned **Ready**, the job succeeded and the Profile tab stayed empty
  with nothing saying why. The job still succeeds, since the dataset is usable, but its result
  now carries `profiling: failed` with the error code and the reason, the server logs a warning,
  and the jobs drawer and the Profile tab say "Profiling did not run: <reason>. Run it again from
  the Profile tab."
- A restart no longer leaves a dataset waiting for ever. A dataset saved before its bootstrap or
  import job ran stayed **Bootstrapping…** after a restart, refused new versions and could only be
  deleted, and an integration run that a restart interrupted stayed running. The startup sweep
  now marks such a dataset failed, with the job's `ORPHANED_ON_RESTART` reason and a retry, and
  fails such a run as a failed rebuild is failed. The sweep also runs before Aran accepts its
  first request, so it can no longer fail a job a request had just started.
- **A member added from Aran signs in without a profile form.** The whole display name went to
  Keycloak as a first name with no last name, which Keycloak's default user profile requires, so
  every new member was stopped at "update your account" on first sign-in. The name is now split at
  its last space, and the shipped realm no longer requires a last name, so a one-word name signs in
  too. *Existing installs:* Keycloak imports the realm only once, so make the last name optional
  by hand; see "A new member is asked to fill in their profile at first sign-in" in the
  troubleshooting guide.
- **A name longer than Aran stores is a 400, not a database error.** A data product's name holds
  120 characters, an API token's 120, an alignment's label 200, and a dataset's or a repository's
  name 255; a longer one is now refused with a detail that names the field and the limit, where it
  used to fail at the database with a 500. A dataset's name was checked against 256, one more than
  its column. The table, stream or Iceberg table a dataset is imported from becomes its name, so
  each is held to 255 too (an Iceberg table identifier allowed 512). A repository's connection
  fields are held to their columns: host, database, schema, user name, bucket, access key and
  warehouse 255, catalog URI 512, endpoint 1024, engine, provider, region and tap 64. A member's
  display name holds 256 characters. The upload route now checks its `dataset` part like the JSON route's body, so a
  malformed, empty or nameless part is a 400. The "Save as data product" dialog stops at 120
  characters.
- **A request body that leaves out a required field is a 400 that names the field.** Alignment,
  wrapper, constraint, product, worksheet, export, operator and API token requests without, say,
  their `classIri` or `oql` used to fail deeper in with a 500. Each now answers 400 `Invalid
  request` with a detail such as `oql: must not be blank`. A `null` inside a list or a map (a
  worksheet tab, a cube's measure or dimension, an operator parameter's value) is refused the same
  way. A constraint toggle sent without `enforced` is refused instead of being read as `false`, and
  an operator call may leave out its `parameters` map. A worksheet save that has both an invalid
  body and no `If-Match` header now answers 400 for the body rather than 428.
- A product preview the query engine refuses says why. A virtual product whose query no longer
  plans against the active schema, or any other refusal, answered 500 "An internal server error
  occurred." on the product page and to `read_product`. It answers 422 with the engine's
  `errorCode` and sentence, as the same query does in the workbench. A preview that fails because
  the lake or the graph store is down answers the 503 described under Changed; a failure the engine
  did not anticipate stays a 500. `aran-mcp`'s `read_product`
  returns that code and sentence as a failed tool call the agent can act on.
- Scheduling or starting a refresh of an uploaded dataset answers 409 with `errorCode`
  `NO_UPSTREAM` and the sentence saying it has no upstream to refresh from. It answered 500.
- A malformed id or number in an address no longer answers 500. A path value that does not
  convert, such as `/api/projects/{id}/products/not-a-uuid`, answers 404 like any other missing
  resource; a query parameter that does not convert, such as `days=thirty`, answers 400 naming
  the parameter and what it takes. Neither writes an error with a stack trace to the log.
- A wrapper whose rows depend on the clock or on chance is no longer served from the
  wrapper-output cache. The cache is keyed by the snapshot and the wrapper text and never
  invalidated, so a wrapper keeping "the last 30 days" with `current_date` or `now()` returned the
  rows of the day the cache was filled until the entry was evicted, and again after a restart.
  Such a wrapper (one calling a clock, random, id or sequence function of DuckDB's, or naming
  `current_date` and its kin even in double quotes) now runs on every query. It is not refused.
- A schema that already puts two columns of one source class under one integrated property
  serves the same column every time: the first by IRI. Which one was served could change after a
  recompile or a restart. The log names the column left out.
- A denial constraint is checked in the form it is enforced in. Saving explained the bare
  expression while the views splice it in brackets, so a rule ending in `ORDER BY`, `LIMIT` or
  `OFFSET`, or holding SQL that DuckDB accepts in a query but not in a view, passed the check
  and then broke every query on its class once enforced. A rule that
  fails on a real row, such as a cast one value cannot take, broke every query on its class the
  same way, with an error that did not name the rule; it is now refused when it is enforced.
- Queries that run at the same time and each need more memory than they have no longer fail.
  Every DuckDB session wrote its temporary files to one shared directory, `.tmp` under the
  working directory, under the same file names, so two sorts, joins or aggregates spilling at
  once failed with "Could not read enough bytes from file" or "Cannot open file". Each session
  of Aran and of the lake now has a temporary directory of its own under the system's, removed
  when the session closes.
- `ARAN_TRACING_ENABLED=true` exports traces to the collector at `ARAN_OTLP_ENDPOINT`. The two
  trace settings used names Spring Boot 4 no longer reads, so no trace reached a collector
  whatever the variable said. A test now fails on any setting Spring Boot has removed.
- **Administration › Storage** no longer counts an uploaded file that is held for review as
  reclaimable. The held file was missing from the list of copies something still points at.
- A refresh that schema drift blocked says what to do next. Its message advised forcing a
  re-bootstrap, which reads the previous copy the refresh had just put back and adopts nothing.
  It now says that the dataset keeps its previous copy and that the alignments using what
  changed must be repaired or rejected before refreshing again.
- A CSV or JSON snapshot is read with its column types, and a JSON document's keys, decided
  over the whole file. The reader used to decide them from the first 20 480 rows, so a text cell
  further down a numeric CSV column failed every query on the class, and a JSON key first seen
  further down was not a column. A CSV is always read with a header: a file whose header cells
  looked like its data (years over counts) was read with the names `column0`, `column1`, and
  now keeps its names. DuckDB takes the header from the first line that fits the file's
  columns, so lines before it that do not fit are skipped. Snapshots cached
  before the upgrade are read again once. Object-storage CSV and JSON objects are now read in
  full when their schema is extracted. Bootstrap and the wrapper preview now read the whole file
  too, so a larger file takes longer to describe and to preview.
- A CSV's columns are the ones the query reads. Bootstrap guessed the delimiter from the first
  line (tab, then `;`, then `,`), so a comma file with a `;` inside a quoted header got columns
  the reader never produced and every query on it failed. Bootstrap now asks DuckDB, through the
  reader a query uses, and records each name exactly as DuckDB gives it: DuckDB trims the spaces
  around a header name, and a repeated name gets DuckDB's suffix (`id`, `id_1`). A file DuckDB
  cannot read fails bootstrap with DuckDB's reason, such as "This file is not utf-8 encoded",
  without the server's temporary path. The wrapper preview reads a CSV the same way. A name with
  spaces around it keeps the name it had, so the drift check reports no change for it.
- An empty CSV file is refused at bootstrap with "The CSV file is empty: it has no header line."
  It used to give a dataset with no columns, or with one made-up column, `column0`.
- A Parquet column whose name has spaces around it can be queried. Bootstrap recorded the name
  without the spaces, so the wrapper named a column the file did not have and every query on the
  class failed.
- Columns whose names differ only in characters an IRI cannot hold stay separate columns. Two
  Cyrillic, Greek or CJK headers of the same length, or `a b` next to `a_b`, became one property,
  and the class lost a column or every query on it failed on a duplicated name. A later column
  whose IRI is taken now gets `_2`, `_3`, … after its name; its label stays the real name. This
  holds for every file and live source kind, and for the keys of a JSON object. Names that differ
  only in case count as the same, because DuckDB compares names without case. A source with two
  columns of exactly the same name in one class, or a JSON object with two keys that differ only
  in case (`email`, `Email`), is refused at bootstrap. Because the suffix follows column order, a new version
  that swaps such columns, or adds or removes a column in front of them, gives an identifier to
  another column: the drift check reports it as a new change kind, `COLUMN_IRI_CHANGED`
  ("identifier changed"), which is always breaking, so that version is held for review.
- OQL's `ORDER BY` sorts the column the query names. It matched the key against output names
  first, so `ORDER BY Paper.title` could sort by another class's `title`, or by an alias that
  happened to share the name, and a `LIMIT` then kept the wrong rows. A key written as
  `Class.property` now binds that column whatever its output name; a bare name must be one output
  column, and a bare name that fits more than one is refused instead of guessed.
- With two or more `GROUP BY` keys, `HAVING` on a key filters that key. It could filter another
  one: the keys were read in the order the query wrote them, while the engine returns them in the
  order of the underlying columns.
- A `TIMESTAMP` literal keeps its fraction of a second. `'2024-03-15 10:30:00.250'` was compared
  as `10:30:00`. A fraction finer than a microsecond is refused instead of rounded.
- OQL's `HAVING` refuses `SUM(*)`, `AVG(*)`, `MIN(*)` and `MAX(*)` with the error `SELECT` gives
  (*Only COUNT(\*) is allowed; SUM(\*) is not valid*). It read each as `COUNT(*)`, so
  `HAVING SUM(*) > 5` filtered groups on their row count. The documented grammar already allowed
  only `COUNT(*)` there.
- A full rebuild of an integration model no longer marks every bootstrap-seeded wrapper as edited
  by a person. It did, so after a later change to a source's schema the wrapper was kept instead
  of re-seeded, and the next compile failed with `WRAPPER_STALE` instead of following the source.
  A wrapper that an earlier rebuild already marked stays marked: nothing records which marks were
  a person's.
- Registering a repository starts from an empty form. It used to keep the fields of a repository
  edited, or of a form typed and cancelled, earlier on the page — database, user, the masked
  password, schema, storage endpoint, bucket and keys — and a new repository could be saved with
  them. The register dialog also opens without its short delay.
- The Copy button beside a new API token says it could not copy on a plain-`http` install, where
  the browser offers no clipboard. The click used to fail silently, and the token is shown once.
- `aran-lake` loads the excel extension on every connection that reads an Excel snapshot. It
  remembered loaded connections by address, so a new connection at a closed one's address skipped
  the load and the read failed with `read_xlsx` not found.
- The query engine's `UNKNOWN_OPERATION` error lists `constraint-impact` among the operations it
  accepts. Its hand-written list had dropped it; the list now comes from the operator's manifest.
- The `freyja` component of `/actuator/health` now probes FREYJA's `/healthz` and reports DOWN
  when it answers 503 (join-ranking model not loaded). It probed `/health`, a route FREYJA does not
  serve, and counted the 404 as UP.
- **Administration › System** tells the truth about Keycloak and the lake. Keycloak showed DOWN on
  every healthy standalone install, because Aran probed the public issuer address, which nothing
  answers inside the container; it now probes the JWK set address Aran reads its signing keys
  from. The lake showed UP with its database gone: Aran probed a route the lake does not serve and
  counted any answer as UP. It now probes `/health`, which answers 503 when the lake's database
  does not answer. Every component is UP only on a 2xx answer.
- The startup guard accepts `ARAN_FUSEKI_USERNAME=admin`. It refused it, though `admin` is the
  only user the shipped Fuseki image creates, so a production build had to hand-edit Fuseki's
  `shiro.ini`. `ARAN_FUSEKI_PASSWORD=admin` is still refused: the password is the secret.
- Aran's plain-format log lines carry the request's correlation id, in square brackets before the
  logger name. Only `ARAN_LOG_FORMAT=ecs` printed it, so the id the web client shows beside an
  error could not be found in Aran's own default log. The trace and span bracket is now printed
  only when a span is bound, without padding. A caller's `X-Correlation-ID` is trimmed, cut to
  128 characters and has any character other than a letter, a digit, `.`, `_`, `:` or `-`
  replaced by `_` before Aran logs, echoes or forwards it.
- Constraint discovery reads CSV with Apache commons-csv instead of the LGPL javacsv. A file with
  text after a closing quote now fails discovery instead of losing that text, and any Unicode
  whitespace at a cell's edges is trimmed, not only spaces and tabs.
- The web client no longer says an agent's read of a virtual product is capped at 1,000 rows. It
  takes the agent's row limit like any other product's.
- A Fuseki that accepts a connection and never answers no longer holds requests and jobs that
  read the schema graph for ever. Aran gives up on a connection after `ARAN_FUSEKI_CONNECT_TIMEOUT`
  (5 seconds), and on any request Fuseki has not started to answer after
  `ARAN_FUSEKI_REQUEST_TIMEOUT` (60 seconds), with an error that names Fuseki. That covers schema
  graph queries, updates, graph writes and dataset creation; an answer that stalls after it has
  started is not bounded. Aran does not follow redirects from Fuseki, so `ARAN_FUSEKI_URL` must
  be Fuseki's final address. Aran creates an
  organisation's Fuseki dataset only when Fuseki answers that it is missing; it used to try after
  any failure, so a timeout was followed by a second wait.
- Testing a relational repository's connection, listing its tables and previewing one give up
  after 10 seconds when the host does not answer the connect, and after 60 seconds of silence
  from a server that accepted it. A wrong or firewalled MySQL or MariaDB host held the request for
  about two minutes, and a server that accepted and never answered held it for ever. Registering
  a live table reads its columns under the same two limits. A table import is bounded on the
  connect only: it reads a whole table, and a long pause there is normal. These bounds apply to
  PostgreSQL, MySQL and MariaDB.
- A JDBC driver download that stalls, before or during its transfer, fails after five minutes
  instead of waiting for ever, and leaves no partial file. It no longer holds up the first use
  of another engine. Every engine's first driver load waited behind any download in progress.
- `aran-web/e2e/specs/s1-query-stress.spec.ts`'s header claimed the spec had never been executed;
  it ran twice against a live stack on 2026-08-21. Comment only.
- A repository with a long password or secret key can be saved. Both are stored encrypted, and
  the encrypted value is longer than the value itself, so one of more than about 160 characters
  (a long-lived cloud token, a generated key) overflowed its 255-character column and the save
  failed with a database error. Flyway `V53` makes both columns unbounded text; no row changes.
- `./aran install` no longer creates `~/.bash_profile` on Linux. For a bash user who declined
  `sudo`, it put the `aran` alias in `~/.bash_profile` and created the file when it was missing,
  after which a bash login shell stopped reading `~/.profile` and its `PATH` additions. The alias
  now goes to `~/.bash_profile` only where that file exists or on macOS, and to `~/.bashrc`
  otherwise.

### Security

- An operation that fails in a way nobody anticipated no longer shows the exception's text. A
  null reference, a driver's error or a file system error reached the caller word for word, and
  could name a server path or a class. Such a failure now answers `errorCode`
  `OPERATOR_EXECUTION_FAILURE` with one sentence: the operation failed on the server, trying
  again may work, and the reference (the request's correlation id) to give the administrator, who
  finds the full error in the server log under it. A refusal written for the caller (a bad
  parameter, a conflict, a licence limit, a refused query) keeps its sentence, and now its own
  `errorCode` (`INVALID_PARAMETER`, `NOT_FOUND`, `ACCESS_DENIED` where it had none) instead of
  `OPERATOR_EXECUTION_FAILURE`.
- A failed job no longer stores the exception's text or its class name. A job row, which every
  reader of the project sees, recorded an unanticipated failure as the exception's class
  (`IllegalStateException`) and its raw message. It now records `OPERATOR_EXECUTION_FAILURE` and
  the same sentence with a reference, and logs the exception under that reference at ERROR; a
  job no request started, such as a scheduled refresh, uses its own id as the reference. A
  failure thrown on purpose keeps its own code and sentence. An import whose copy from the
  source failed records `IMPORT_FAILED` with the source's reason (a Singer tap's exit status, a
  database's refusal, a bucket whose credentials do not bind), with addresses replaced.
- An id of another project answers as an id that names nothing. A repository id under a project
  route answered 403 where an unknown id answers 404, a dataset id and a compile run answered
  in different words, and the refusal of a class alignment over two ends of one dataset printed
  that dataset's name whichever project it was in. Each now answers in one status and one
  sentence, and the alignment refusal names a dataset only when the model enrols it.
- A job's event stream asks the project again before each event. A stream stays open for up to
  fifteen minutes, and a person removed from the project in that time kept receiving the job's
  states and its result.
- A JDBC connection's settings and open statements belong to the user who opened them. Before,
  a colleague of the same organisation who presented another user's connection and statement
  id could fetch the rest of that result or close it; now those ids name nothing for anyone
  else.
- The SQL screen and DuckDB could split the same text into different tokens, for example at a
  string continued across a line break or a comment ended by a carriage return, and a statement
  could use the difference to call a file-reading function. The screen now refuses every such
  text (see Breaking changes).
- The lake's SQL screen reads a statement with text outside ASCII correctly. It took the
  lexer's byte offsets for character offsets, so after an accented letter it cut quoted names in
  the wrong place: profiling was refused for a table with a column such as `Año` beside one
  named `Export Value`, a name in CJK could end in a 500, and a quoted file path after `FROM`
  could pass the screen (the connection's confinement to its snapshot still applied).
- The SQL screen refuses `json_serialize_plan`. It binds SQL given as a string, so a
  file-reading function inside the string was invisible to the screen, and on a query over a
  live source a line of a file on the server could come back in its error.
- A wrapper is checked where it runs as well as where it is saved: `verify-wrapper`, the wrapper
  overrides of a rebuild and the catalogue each refuse a wrapper that fails the screen. The
  query connection is locked down before the wrapper-output cache is filled, and client SQL sits
  on its own lines inside the export statement, so a trailing comment cannot reach the
  statement around it.
- The operator API was a second door to work the project routes guard: a member could compile,
  run a wrapper's SQL or read a dataset of a project they are not in by calling the operator
  directly. It is now closed by default and checks every dataset, project and snapshot id against
  the caller's projects (see Breaking changes).
- Rollback, the promote of a draft no run produced, the dataset routes, incremental integration,
  constraint discovery and drift repair each check the project the same way the other project
  routes do (see Breaking changes).
- The standalone stack no longer serves Keycloak's admin console or Admin REST API on Aran's
  port, and the `demo` account can no longer become a member (see Breaking changes).
- A refused API token answers 403 with a problem body. The refusal used to be turned into a
  redirect to the sign-in page, so a script saw a 302 and not the reason. The Python SDK
  (`aran-client`) now raises `AranServerError` on any redirect instead of returning it as an
  empty success.
- A project's member list and the add-member write are scoped to the caller's organization in the
  database query itself. Both used to read the member rows by project id alone, so only the
  service's earlier visibility check kept another organization's project out of reach; now a
  project id from another organization yields no members and cannot be added to. No API response
  changes: every endpoint already refused such a project before reaching them.
- The lake's query connection is confined to the snapshot it reads. Wrapper SQL a user wrote
  reaches the lake when a wrapper's output is profiled, and the lake's SQL screen alone stood
  between it and a credential for every organization's objects. The S3 secret is now scoped to
  the bound object's URL, and before any caller SQL runs DuckDB is limited to that exact object
  and its configuration is locked, so a statement that names another object, a local file or a
  URL is refused by the engine. Each query also spills to a temporary directory of its own, so it
  cannot read another query's spill files.
- The standalone stack allows one browser origin, its public URL. `compose.standalone.yml` did
  not pass `ARAN_ALLOWED_ORIGINS`, so the application's development default, every origin, stood,
  and the startup warning named two settings the stack gave no way to set (the other is
  `ARAN_OIDC_CLIENT_SECRET`, which the stack's public web client does not use). *Migration:* a web
  application on another origin that calls the API of a standalone stack needs its origin in
  `ARAN_ALLOWED_ORIGINS`.
- A repository can no longer point at one of Aran's own services. A member could register a
  PostgreSQL repository at the stack's own metadata database, with the development credentials,
  and read every organization's rows, because private addresses are allowed by default. Aran now
  refuses any target whose host resolves to the address of its metadata database, Fuseki, lake,
  freyja or Keycloak on the same port, whatever `ARAN_BLOCK_PRIVATE_NETWORKS` says: at
  registration, connection test, scan, import, catalogue harvest and bootstrap.
  A numeric host that is not plain dotted-decimal (`0177.0.0.1`, `2130706433`) is refused,
  because Java reads it as one address and the database drivers as another.
  `ARAN_OWN_SERVICES` adds `host:port` pairs for services Aran has no URL for; the standalone
  Compose file names the lake's object store there.
  Saving a repository with a refused target answers `400` with `errorCode`
  `OUTBOUND_TARGET_REFUSED` and the reason; it answered `500` before.
- A repository's host is checked again where it is dialled. Registration accepts a host that does
  not resolve yet, and a live query, live profiling, the schema check of a live source, the copy of
  an Iceberg table and the lake's PostgreSQL import then dialled whatever was stored, so a name
  given a link-local or private address later reached it. Each now fails with the guard's message
  instead. The `http(s)` metadata location an Iceberg catalog answers with is checked the same way
  before it is read, so a hostile catalog cannot send the read, and its token, to an internal
  address.
- A connection test no longer follows redirects or shows a service's error page. The Iceberg
  catalog client and the object-storage probe followed a redirect wherever it pointed, past the
  address check, so a public host answering with a redirect to the cloud metadata address reached
  it. The Iceberg client also put up to 500 characters of an error response in the result, which
  made the body of any internal HTTP service readable through "test connection", and both probes
  quoted the first line a non-HTTP service sent. A redirect is now reported with its status and not
  followed (the object-storage probe still counts it as an answer, so the bare AWS default passes),
  and an error is reported by its status or the kind of failure alone; the rest is logged at DEBUG
  level.
- An Iceberg catalog's token no longer reaches a host other than the one serving the table. When a
  table's files were served over http(s), Aran gave DuckDB the catalog token as an HTTP secret with
  no scope, so every HTTP read in that session carried it, wherever the table's metadata pointed.
  The secret is now scoped to the origin of the table's metadata location, in queries, live
  profiling and the copy of an Iceberg table. The DuckDB recipe for reading Aran's own catalog now
  sets the same scope.
- Changing a Singer tap repository's tap no longer keeps a masked value. The stored value of a
  setting sent back as `********` was copied into the new tap's settings, and when that setting
  was a secret of the old tap but not of the new one, the new tap could send it to its own target
  and the response showed it in clear. A change of tap now needs every value typed in full; a
  masked value is refused with the same `400` as a credential kept for a moved host. Reachable only
  where the deployment declares two or more taps.

[Unreleased]: https://github.com/dtak-upc/aran/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/dtak-upc/aran/releases/tag/v0.1.0
