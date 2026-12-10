/**
 * Wire types — the shapes the aran-application REST API returns.
 * These mirror the backend DTOs (ProjectDtos, MeController.*). Kept in one
 * place so a backend contract change surfaces as a TypeScript error here.
 */

export type TenantRole = 'OWNER' | 'MEMBER'

/** One tenant the current user belongs to — from GET /api/me. */
export interface TenantMembership {
  tenantId: string
  slug: string
  name: string
  role: TenantRole
  joinedAt: string
}

/**
 * Optional surfaces THIS deployment has turned on — from GET /api/me.
 *
 * One bundle is served by every deployment, so which features exist cannot be a build-time
 * env: the server decides and says so here. A flag means the feature exists at all, never that
 * this caller may use it — authorization is unchanged and still server-side.
 *
 * Read every flag as `=== true`. Optional on the wire (below) so a payload from a server
 * predating it is read as "off", which is the safe direction: the routes behind a flag that is
 * absent answer 404, and offering a button that can only 404 is worse than hiding it.
 */
export interface MeFeatures {
  /** `aran.cubes.enabled` — the shape-as-cube wizard and the Cubes panel. Off by default. */
  cubes: boolean
}

/**
 * What this server says about itself before anyone has signed in — GET /api/auth/policy, the one
 * anonymous endpoint the sign-in page reads. A bare yes/no beside the accepted mechanisms: no
 * tenant, user, username or count (`FirstRunProbe` says why that is safe to publish).
 */
export interface AuthPolicy {
  /** The credential presentations the server accepts (`oidc`, `api-token-bearer`, …). */
  methods: string[]
  requireTls: boolean
  /**
   * No account holding a membership has signed in to this deployment yet, and it is not a dev
   * instance. A sign-in that lands on "No organization yet" does not clear it.
   */
  firstRunPending: boolean
}

/** The authenticated user plus the tenants they can act within — GET /api/me. */
export interface Me {
  userId: string
  subject: string
  email: string
  displayName: string
  createdAt: string
  tenants: TenantMembership[]
  features?: MeFeatures
}

/**
 * A project — from GET/POST /api/projects.
 *
 * Mirrors `ProjectDtos.ProjectResponse`. This was the one type in this file sourced from a
 * checked-in `openapi.d.ts`; that file was 2,779 lines serving this alone, and had gone stale
 * enough to be wrong (it still declared `bootstrapStatus` without `DRIFTED`) with nothing
 * detecting the drift. Hand-written like every other type here, so there is one convention
 * rather than two and no generated artifact quietly contradicting the backend. `npm run
 * generate:api` still exists for cross-checking the contract, and now reads the live endpoint
 * instead of a stale file.
 */
export interface Project {
  id: string
  tenantId: string
  name: string
  description: string
  createdBy: string
  /** ISO-8601; `Instant` on the wire. */
  createdAt: string
  color: string
  privacy: string
  status: string
  progress: number
  /**
   * The caller's standing in this project: their member role, or `OWNER_NOT_MEMBER` for an
   * organization owner who reads it (and manages its members) without being a member.
   */
  myRole: ProjectRole | 'OWNER_NOT_MEMBER'
  /**
   * The project's SQL-safe name for clients outside the browser: the JDBC catalog, the Iceberg
   * warehouse and the SDK's project argument. Absent from a server that does not name projects
   * for clients yet; a connect panel then says so rather than guessing one from the name.
   */
  handle?: string
}

/**
 * A project member's role. A viewer reads the project; an editor also changes what is in it; an
 * admin also manages its members.
 */
export type ProjectRole = 'VIEWER' | 'EDITOR' | 'ADMIN'

export type LicensePlan = 'FREE' | 'PRO' | 'ENTERPRISE'
export type LicenseStatus = 'ACTIVE' | 'SUSPENDED'
export type LicenseFeature = 'AUDIT_LOG_EXPORT'

/**
 * Which provider answers for an organization's limits (`aran.licensing.mode`). A string beyond the
 * three is possible only from a server newer than this client; it is shown as written.
 */
export type LicensingMode = 'database' | 'signed-token' | 'unlimited'

/** GET /api/tenants/{id}/license — entitlements + current usage. */
export interface LicenseSummary {
  tenantId: string
  /** Where the limits come from (UI audit J7-F12). */
  mode: LicensingMode | string
  plan: LicensePlan
  status: LicenseStatus
  mutationsAllowed: boolean
  maxUsers: number
  currentUsers: number
  maxProjects: number
  currentProjects: number
  /** Bytes the organization may hold in the lake; null for no ceiling (the OSS default). */
  maxStorageBytes: number | null
  /** The storage gate's own ESTIMATE (last sample plus what landed since); null without a ceiling. */
  storageBytesEstimate: number | null
  /** Bytes the organization may send to clients over `egressWindowDays`; null for no ceiling. */
  maxMonthlyEgressBytes: number | null
  /** Bytes sent to clients over the same rolling window the gate measures; null without a ceiling. */
  egressBytesInWindow: number | null
  egressWindowDays: number
  features: LicenseFeature[]
  expiresAt: string | null
}

/** A project-member visibility row — from GET /api/projects/{id}/members. */
export interface ProjectMember {
  userId: string
  addedAt: string
  role: ProjectRole
}

/** RFC 7807 problem detail — the API's error shape. */
export interface ProblemDetail {
  title: string
  detail: string
  status: number
  /**
   * Set on 402 license-limit-exceeded responses: the limit's name (`maxUsers`, `maxProjects`,
   * `maxStorageBytes`, `maxMonthlyEgressBytes`, or `feature.<name>` for a feature the plan lacks),
   * the usage that met it and the ceiling. `errorCode` is `LICENSE_LIMIT_EXCEEDED`.
   */
  limit?: string
  currentUsage?: number
  maxAllowed?: number
  /**
   * Set on a 402 read-only refusal (`errorCode` `LICENSE_EXPIRED`): `EXPIRED` when the licence's
   * expiry has passed, `SUSPENDED` when it was suspended, and when it lapsed if it has an expiry.
   */
  licenseStatus?: 'EXPIRED' | 'SUSPENDED'
  expiresAt?: string
  /**
   * Set when the body is an OperatorResult rather than an RFC-7807 document: a
   * rejected operator invocation answers 422 with {success:false, errorCode,
   * errorMessage}, and the operator's own message is the one worth showing.
   */
  errorCode?: string
  errorMessage?: string
  /**
   * A rejected operator invocation's own `data` (the 422 body is the whole OperatorResult). For a
   * query-engine `INVALID_OQL` this is the structured detail beside `errorMessage` — see
   * {@link OqlErrorDetail} (W-B2).
   */
  data?: Record<string, string>
  /** On a 409 promote refusal (UI-OD2): the class IRIs another project's model promoted. */
  classes?: string[]
  /** On the same refusal: the owning projects' names — only those the caller is a member of. */
  projects?: string[]
  /** On a 409 `COMPILE_ALREADY_RUNNING`: the id of the model's compile that is still running. */
  jobId?: string
}

/**
 * The envelope every operator invocation answers with, on success and on a
 * rejected run alike. `data` holds the operator's own payload, whose shape is
 * per-operator — callers narrow it themselves, usually by parsing a JSON string
 * out of a known key.
 */
export interface OperatorResult {
  success: boolean
  errorCode?: string
  errorMessage?: string
  data?: Record<string, string>
}

export type RepositoryType = 'RELATIONAL_DB' | 'OBJECT_STORAGE' | 'FILE_SYSTEM' | 'SINGER_TAP' | 'ICEBERG_REST';

/**
 * One entry of `GET /api/relational-engines` — what a database engine can actually do.
 *
 * Every repository kind can be ingested from, but not every engine under RELATIONAL_DB can move
 * a row — an engine whose extract is not built registers and introspects and ingests nothing.
 *
 * `bulkExtract` names the mechanism an engine *would* use; `bulkExtractReady` says whether this
 * release implements it. They are separate on purpose — merging them is how a capability comes to
 * be advertised before it exists.
 */
export interface RelationalEngineInfo {
  id: string
  displayName: string
  defaultPort: number
  supportsFederation: boolean
  bulkExtract: 'NONE' | 'LAKE_NATIVE' | 'JDBC_GENERIC'
  bulkExtractReady: boolean
}

/**
 * One entry of `GET /api/repository-types` — the published kind schema the connector gallery is
 * drawn from (`RepositoryTypeController`, `RepositoryKinds`, audit J2-F18). Facts only: a kind's
 * display name is the frontend's (`REPOSITORY_TYPE_LABELS`).
 */
export type KindMaturity = 'SUPPORTED' | 'PREVIEW' | 'CONNECT_ONLY' | 'UNTESTED'
export type KindCapability = 'TEST_CONNECTION' | 'BROWSE' | 'IMPORT' | 'READ_LIVE' | 'UPLOAD_FILES' | 'REFRESH'
export type KindCapabilityCondition = 'ALWAYS' | 'ENGINE' | 'FEDERATION_ENABLED' | 'FEDERATION_DISABLED'
export type KindFieldType = 'TEXT' | 'NUMBER' | 'SECRET' | 'BOOLEAN' | 'CHOICE' | 'URL' | 'MAP'

export interface RepositoryKindSpec {
  type: RepositoryType
  maturity: KindMaturity
  /** False when this instance cannot register the kind (no Singer taps configured). */
  available: boolean
  /** Why not, as a code (`NO_TAPS_CONFIGURED`); null when available. */
  unavailableReason: string | null
  capabilities: { capability: KindCapability; condition: KindCapabilityCondition }[]
  fields: {
    key: string
    type: KindFieldType
    required: boolean
    choices: { value: string; maturity: KindMaturity }[]
    choicesFrom: string | null
  }[]
}

export interface BaseDataRepository {
  id: string
  projectId: string
  tenantId: string
  name: string
  description: string
  type: RepositoryType
  /**
   * The last connection test someone ran against this repository as stored (V46), or null when
   * none has run since it was registered or last saved. Listing never dials a source — this is
   * what the list shows instead (UI audit J2-F19). Absent on a payload predating V46.
   */
  lastConnectionCheck?: ConnectionCheck | null
}

/** The outcome of a connection test — `ConnectionCheckDto`. */
export interface ConnectionCheck {
  success: boolean
  /** The probe's one-line summary, e.g. "Connected to POSTGRESQL at db:5432. Server: …". */
  message: string
  /** On failure, the driver's or protocol's own diagnostics. */
  details: string | null
  testedAt: string
}

/**
 * The answer of either test route — `ConnectionTestResponse`. `POST …/repositories/test-connection`
 * tests unsaved settings and refuses a masked credential; `POST …/repositories/{id}/test-connection`
 * tests the stored repository (optionally with the edit form's settings), masked credentials
 * resolved server-side.
 */
export interface ConnectionTestResult {
  success: boolean
  /** One sentence: what happened and what to check, naming the field as the form labels it. */
  message: string
  details?: string | null
  testedAt: string
  /** Why the test failed; null on success. Absent on a server that predates it. */
  cause?: ConnectionCause | null
  /** The request fields (`host`, `password`, `catalogUri`, `config.<key>`, …) the cause concerns, first one first. */
  fields?: string[]
}

/** `ConnectionCause` — why a connection test failed. */
export type ConnectionCause =
  | 'HOST_NOT_FOUND' | 'TARGET_REFUSED' | 'CONNECTION_REFUSED' | 'TIMED_OUT' | 'TLS'
  | 'AUTHENTICATION' | 'DATABASE_NOT_FOUND' | 'SCHEMA_NOT_FOUND' | 'PERMISSION_DENIED' | 'NOT_FOUND'
  | 'WRONG_PROTOCOL' | 'DRIVER_UNAVAILABLE' | 'SETTINGS_REFUSED' | 'SOURCE_ERROR' | 'UNKNOWN'

export interface RelationalDatabaseRepository extends BaseDataRepository {
  type: 'RELATIONAL_DB'
  engine: string
  host: string
  port: number
  database: string
  username?: string
  password?: string
  schema?: string
  federated?: boolean
}

export interface ObjectStorageRepository extends BaseDataRepository {
  type: 'OBJECT_STORAGE'
  provider: string
  endpoint?: string
  bucketName: string
  accessKey?: string
  secretKey?: string
  region?: string
}

/** Upload-only: it holds the files uploaded to it, so it has nothing to connect to (D1). */
export interface FileSystemRepository extends BaseDataRepository {
  type: 'FILE_SYSTEM'
}

/**
 * One entry of `GET /api/singer-taps` — a tap this deployment is willing to run.
 *
 * No command: it is an absolute path on the server, and a form only needs to know what exists
 * and which settings it wants. An EMPTY list means the feature is off, which is the default —
 * render that as "no taps configured", never as an empty dropdown.
 */
export interface SingerTapInfo {
  id: string
  label: string
  configKeys: string[]
  /** Which of `configKeys` hold credentials: masked in the form and in every response. */
  secretKeys: string[]
}

/**
 * A source Aran reads by running a Singer tap.
 *
 * `config` values for keys the tap declared secret come back as `********`. Sending that value
 * back on an update means "keep the stored one", per key — so a form can be re-submitted after a
 * GET without wiping the credential, and can still rotate it by typing a new one.
 */
export interface SingerTapRepository extends BaseDataRepository {
  type: 'SINGER_TAP'
  tapId: string
  config: Record<string, string>
}

/**
 * An Apache Iceberg REST catalog (Gap 2). Two independent credentials, both masked as
 * `********` in responses: `token` authenticates the catalog itself (control plane),
 * `secretKey` the object store its metadata points at (data plane). Sending a masked value
 * back on an update means "keep the stored one", per credential.
 */
export interface IcebergRestRepository extends BaseDataRepository {
  type: 'ICEBERG_REST'
  catalogUri: string
  warehouse?: string
  token?: string
  provider: string
  endpoint?: string
  accessKey?: string
  secretKey?: string
  region?: string
}

export type DataRepository =
  | RelationalDatabaseRepository
  | ObjectStorageRepository
  | FileSystemRepository
  | SingerTapRepository
  | IcebergRestRepository;

/**
 * A repository as the client supplies it — create, update, and test-connection
 * all post the same shape. `id`, `projectId`, and `tenantId` are assigned by the
 * server, so a caller building one from a form does not have them yet.
 */
export type RepositoryInput =
  | Omit<RelationalDatabaseRepository, 'id' | 'projectId' | 'tenantId'>
  | Omit<ObjectStorageRepository, 'id' | 'projectId' | 'tenantId'>
  | Omit<FileSystemRepository, 'id' | 'projectId' | 'tenantId'>
  | Omit<SingerTapRepository, 'id' | 'projectId' | 'tenantId'>
  | Omit<IcebergRestRepository, 'id' | 'projectId' | 'tenantId'>;

/**
 * One stored column profile — `DatasetDtos.StoredColumnProfile` (J3-F1). What freyja measured for
 * a column, as the registry holds it. `emptyColumn`/`binaryColumn` are the domain's
 * `isEmpty`/`isBinary`, renamed on the wire (see the DTO's javadoc).
 */
export interface StoredColumnProfile {
  columnName: string
  columnIndex: number
  sourceType: string
  cardinality: number
  entropy: number | null
  uniqueness: number
  incompleteness: number
  frequencyAvg: number
  frequencyMin: number
  frequencyMax: number
  frequencySd: number
  frequencyIqr: number
  valPctMin: number
  valPctMax: number
  valPctStd: number
  constancy: number
  lenMaxWord: number
  lenMinWord: number
  lenAvgWord: number
  numberWords: number
  wordsCntMax: number
  wordsCntMin: number
  wordsCntAvg: number
  wordsCntSd: number
  firstWord: string | null
  lastWord: string | null
  emptyColumn: boolean
  binaryColumn: boolean
  commonValues: string[]
  commonValuesSoundex: string[]
}

/**
 * What a profile generation measured (`ColumnProfile.subject`): freyja over the raw snapshot, over
 * one source class's wrapper output or live binding, or the relational catalog's own statistics.
 */
export type ProfileSubject = 'SNAPSHOT' | 'WRAPPER_OUTPUT' | 'FEDERATED_LIVE' | 'HARVESTED'

/** One stored generation — `DatasetDtos.ProfileGroup`. */
export interface ProfileGroup {
  subject: ProfileSubject | string
  /** The source class a WRAPPER_OUTPUT / FEDERATED_LIVE generation belongs to; null otherwise. */
  classIri: string | null
  /** Whether the planner may read these rows as proof of a key (`ColumnProfile.admissibleAsKeyEvidence`). */
  keyEvidence: boolean
  /**
   * What the run that produced this generation observed (V51, J3-F10). Absent for a generation
   * stored before runs were recorded and for catalog statistics, which no run produced — a
   * missing summary says nothing about the data, it must never be read as "0 rows".
   */
  run?: ProfileRunSummary | null
  columns: StoredColumnProfile[]
}

/** A column and why it carries no profile — `DatasetDtos.ColumnNoteDto`. */
export interface ProfileColumnNote {
  column: string
  reason: string
}

/** `DatasetDtos.ProfileRunSummary`: rows read, time taken, and the columns left out. */
export interface ProfileRunSummary {
  rowCount: number
  elapsedMs: number
  /** ISO-8601 instant. */
  profiledAt: string
  /** Nothing to measure (every value NULL): no profile exists for these. */
  excluded: ProfileColumnNote[]
  /** The measurement failed; nothing is stored for these either. */
  errors: ProfileColumnNote[]
}

/** `GET …/datasets/{datasetId}/profiles` — `DatasetDtos.DatasetProfilesResponse`. */
export interface DatasetProfiles {
  datasetId: string
  groups: ProfileGroup[]
}

/**
 * How queries read a dataset (`DatasetAccessMode`, J2-F3): its lake snapshot, the source live, or
 * the source live with a lake copy the planner may serve while an interval refresh keeps it fresh.
 */
export type DatasetAccessMode = 'SNAPSHOT' | 'LIVE' | 'LIVE_WITH_COPY'

/**
 * A dataset as the API answers it — `DatasetDtos.DatasetResponse`.
 *
 * `name` is the dataset's IDENTIFIER (UI-OD8): its class and property IRIs and, read live, its
 * table are named from it, so it never changes after registration — testids and URLs key on it.
 * `displayLabel` is what people call it; `datasetShownName` is the one rule for which a screen
 * shows.
 */
export interface Dataset {
  id: string
  repositoryId: string
  name: string
  description: string
  snapshotId?: string
  bootstrapStatus?: string
  /** On list and update responses; a create response does not carry it. */
  accessMode?: DatasetAccessMode
  /** The editable name over the immutable identifier (V50); null when none was given. */
  displayLabel?: string | null
  /** A new version held for review (J2-F23); null when none waits. List responses only. */
  pendingVersion?: PendingVersionSummary | null
  /**
   * Its upstream's refresh policy and freshness (J2-F17); null when it has no upstream — an
   * upload, or a dataset read live. List responses only.
   */
  refresh?: DatasetRefreshPolicy | null
  /**
   * Whether queries read it yet, and which copy (`DatasetDtos.ReachDto`). List responses only;
   * absent from an older server, the update answer and test fixtures, which then show no line.
   */
  reach?: DatasetReach | null
}

/**
 * Where a dataset stands against what queries read (`DatasetReachService.State`). Queries read
 * only what the project's ACTIVE version holds, and a dataset held as a copy from the copy that
 * version pins: a refresh or a new upload is read once a rebuild that includes it is promoted.
 */
export type DatasetReachState =
  | 'NOT_BOOTSTRAPPED' | 'NOT_ENROLLED' | 'NOT_COMPILED' | 'IN_DRAFT'
  | 'LIVE' | 'LIVE_OLDER_COPY' | 'LIVE_LEAVING' | 'UNKNOWN'

export interface DatasetReach {
  state: DatasetReachState
  /** The ACTIVE version that reads it, in the LIVE states. */
  versionNumber: number | null
  /** The draft that holds it (IN_DRAFT), or, for an earlier copy, the draft that already pins the newest. */
  draftVersionNumber: number | null
  /** The integrated classes it feeds in the ACTIVE version, by name. */
  classes: string[]
}

/** A new version of an upload held for review — `DatasetDtos.PendingVersionSummary`. */
export interface PendingVersionSummary {
  filename: string | null
  uploadedAt: string
  uploadedBy: string | null
}

/**
 * A dataset just registered with a file — always `PENDING`, because its schema is
 * still being bootstrapped by the job named here. Null only when no bootstrap ran.
 */
export interface DatasetCreated extends Dataset {
  bootstrapJobId: string | null
}

// ── schema drift ────────────────────────────────────────────────────────────

export type DriftSeverity = 'INFO' | 'WARNING' | 'BREAKING'

export type SchemaChangeKind =
  | 'CLASS_ADDED' | 'CLASS_REMOVED' | 'CLASS_IRI_CHANGED'
  | 'COLUMN_ADDED' | 'COLUMN_REMOVED' | 'COLUMN_RENAMED' | 'COLUMN_IRI_CHANGED'
  | 'TYPE_CHANGED' | 'FORMAT_CHANGED'

/** One difference between the recorded baseline and the source as it stands now. */
export interface SchemaChange {
  kind: SchemaChangeKind
  classIri: string
  propertyIri: string | null
  /** Where the moved IRI went — present for renames, and what a repair rewrites to. */
  replacementIri: string | null
  before: string | null
  after: string | null
  /** How strongly the evidence supports a proposed rename (0–1). Null for everything else. */
  confidence: number | null
  detail: string
}

/** A mapping that points at an IRI the change moved. */
export interface AffectedMapping {
  mappingId: string
  kind: 'class' | 'datatype' | 'object' | 'join'
  status: 'SUGGESTED' | 'ACCEPTED' | 'REJECTED'
  matchedIri: string
}

export interface DriftImpact {
  change: SchemaChange
  severity: DriftSeverity
  affected: AffectedMapping[]
  reason: string
}

/**
 * The verdict on one dataset. `baselineHash` is null the first time a source is seen —
 * nothing to compare against, so nothing can have drifted.
 */
export interface DriftReport {
  datasetId: string
  baselineHash: string | null
  candidateHash: string
  impacts: DriftImpact[]
}

export interface DriftRepairResult {
  rewritten: number
  models: string[]
}

/** A node in a schema graph — GET /api/graph/source/{datasetId}. */
export interface GraphNode {
  id: string
  label?: string
  iri: string
  type: string
}

/** An edge in a schema graph, as the API returns it (the renderer wants tuples). */
export interface GraphEdge {
  source: string
  target: string
  label: string
}

/** GET /api/graph/source/{datasetId} — one dataset's bootstrapped source schema, D3-ready. */
export interface SourceGraph {
  datasetId: string
  graphUri: string
  tripleCount: number
  empty: boolean
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/** GET /api/graph/schema/{versionId} — one schema version's integrated graph, D3-ready. */
export interface SchemaGraph {
  versionId: string
  graphUri: string
  tripleCount: number
  empty: boolean
  nodes: GraphNode[]
  edges: GraphEdge[]
}

/** POST /api/graph/promote/{draftVersionId} — the version the draft became. */
export interface PromotedVersion {
  id: string
  versionNumber: number
  status: string
  notes: string | null
}

/**
 * POST /api/projects/{projectId}/model/runs/{runId}/promote. `versionNumber` is a string here,
 * unlike every other version number, because the backend's response record declares it so (S14-9);
 * mirrored as sent until the backend changes.
 */
export interface PromotedRun {
  versionId: string
  versionNumber: string
  /** The model was edited after this run read it: those edits are not live, and the model is
   *  marked for a full rebuild. */
  laterModelChanges: boolean
}

export interface DatasetPreview {
  headers: string[]
  /** One cell per header; the driver decides the runtime type, so it stays opaque. */
  rows: unknown[][]
  /** The cap the preview was read with, when it states one (J2-F29). */
  rowLimit?: number | null
  /** Whether the source has more rows than shown — measured, never guessed. */
  truncated?: boolean
  /**
   * What one entry of `rows` is: a record, or a line of the file's own text — a JSON document that
   * could not be read as a table, shown as it is (`DatasetPreview.Unit`). Absent means records.
   */
  unit?: 'ROWS' | 'LINES'
  /**
   * When the copy shown was taken into Aran (ISO-8601) — its first bootstrap's schema capture — so
   * a sample says how old it is (J2-F29); null when no capture names the snapshot.
   */
  snapshotTakenAt?: string | null
}

// ── Query engine (GAV mediator, phases 5–6) ────────────────────────────────
// Shapes returned by the `query-engine` operator. The operator serialises each
// payload as a JSON string under an OperatorResult.data key (`catalog`, `ddl`,
// `result`); the api client parses it back into these.

/**
 * How the engine reads a relation, in the query engine's own words (`AccessMode` names): from the
 * lake copy, live from the source, or `UNKNOWN` when the dataset row could not be read. The engine
 * annotates each source's relation on its own, so it never reports `MIXED`; that word is the
 * client's, for a run whose scans disagree (`accessSummary`). Distinct from
 * {@link DatasetAccessMode}, which is the dataset API's user-facing vocabulary for the same fact.
 */
export type EngineAccessMode = 'MATERIALIZED' | 'FEDERATED' | 'MIXED' | 'UNKNOWN'

/** One global-property → source-property mapping inside a source view. */
export interface CatalogColumn {
  /** The global property IRI — also the column name in the int_ view. */
  global: string
  /** Local name of the global property, for display. */
  globalName: string
  /** The source property IRI this global column unfolds to. */
  source: string
  /**
   * This source's recorded XSD range for the column, e.g. `http://www.w3.org/2001/XMLSchema#integer`;
   * null when none was recorded — unknown, not "string" (W-B4). Absent from pre-W-B4 payloads.
   */
  xsd?: string | null
  /**
   * The type the `int_` view hands the column back as — the class-wide type widened across its
   * sources, in the same vocabulary as {@link ResultColumn.typeName} (VARCHAR, BIGINT, DECIMAL,
   * DOUBLE, BOOLEAN, DATE, TIMESTAMP). Absent from pre-W-B4 payloads.
   */
  sqlType?: string
}

/** A single source contributing to an integrated class. */
export interface CatalogSourceView {
  datasetId: string
  wrapperSql: string
  intView: string
  columns: CatalogColumn[]
  /** Estimated row count for this source, derived from column profiles. 0 if profiling unavailable. */
  rowCount: number
  /** The sources-tier table name (SourceCatalog) — what plain SQL types. Absent pre-tier. */
  sourceTable?: string
  /** The sources-tier column names, as the alias view projects them. Absent pre-tier. */
  sourceColumns?: string[]
  /** The dataset's name; null when its row could not be read (W-B4). */
  datasetName?: string | null
  /** How queries read this source before any per-query placement decision (W-B4). */
  access?: EngineAccessMode
  /**
   * Whether both a live path and a maintained lake copy exist, so the planner may choose either
   * per query (placement, V56) — a `scans` entry says which it chose (W-B4).
   */
  dualAccess?: boolean
  /** ISO instant of the lake copy's last successful refresh; null when there is none (W-B4). */
  copyRefreshedAt?: string | null
}

/** An integrated class in the global schema G and the sources it unfolds to. */
export interface CatalogClass {
  iri: string
  name: string
  /** The DuckDB view the engine materialises for this class, e.g. int_Artworks. */
  intView: string
  /** Estimated total row count across all sources. 0 if profiling unavailable. */
  rowCount: number
  /** Number of enforced denial constraints filtering this class's int_ view (M6). */
  enforcedConstraintCount: number
  sources: CatalogSourceView[]
}

export interface CatalogJoinProperty {
  iri: string
  name: string
  leftClass: string
  rightClass: string
  leftCol: string
  rightCol: string
  /**
   * The join's trust tier — the strongest referential edge on its columns (W-B4), whichever way
   * round the join property is written: a declared key is oriented foreign key to referenced
   * key, so the tier does not depend on the join's own left/right. `HYPOTHESIS` means nothing
   * has shown it is to-one: a join on it can multiply rows. Absent from pre-W-B4 payloads.
   */
  tier?: CubeEdgeTier
  /**
   * Local name of the class holding the foreign key — the to-one side. Present only when `tier`
   * is `DECLARED` or `VERIFIED`. A hop from `fkClass` to the other class reaches at most one
   * row; a hop the other way can multiply rows, whatever the tier.
   */
  fkClass?: string
}

export interface CatalogObjectProperty {
  iri: string
  name: string
  domainClass: string
  rangeClass: string
}

/** The derived GAV mapping catalog for the active global schema. */
export interface QueryCatalog {
  empty: boolean
  schemaVersionId: string | null
  versionNumber: number | null
  classes: CatalogClass[]
  joinProperties: CatalogJoinProperty[]
  objectProperties: CatalogObjectProperty[]
}

/**
 * One operator of the query engine's structured, optimized plan (query-engine's
 * `PlanShape.Node`). `kind` is the stable contract (`SCAN`/`JOIN`/`FILTER`/`PROJECT`/
 * `UNION`/`AGGREGATE`/`SORT`, else `OTHER`); `detail` is human-oriented and unparsed
 * except for a `SCAN`'s `", access="` suffix, which the plan view splits out as a chip.
 */
export interface PlanShapeNode {
  kind: string
  detail: string
  inputs: PlanShapeNode[]
}

/** Result of OQL rewrite: logical plan, optimized plan, and generated SQL. */
export interface OqlRewriteResult {
  sql: string
  logicalPlan: string
  optimizedPlan: string
  /**
   * The optimized plan, structured. rewrite-oql's operator response is a
   * `Map<String,String>`, so the backend JSON-encodes the `PlanShape.Node` tree into this
   * field as a STRING (unlike `QueryRunResult.planShape` below, which arrives as a nested
   * object) — `JSON.parse` it defensively, same as the plan view does.
   */
  planShape?: string
  planShapeText?: string
  /**
   * Physical-placement decisions (one per dual-access dataset the plan touches): which access
   * mode the cost model chose and why. Present only when at least one dataset had a real
   * snapshot-vs-live choice. JSON-encoded STRING here (rewrite-oql's data map is
   * `Map<String,String>`), a nested array on `QueryRunResult.placement` — the same asymmetry
   * as `planShape` above.
   */
  placement?: string
  /**
   * How the optimizer reached this plan, and whether it is the plan it would have chosen given
   * unlimited time (the D3 degradation ladder). Always present. JSON-encoded STRING here, an
   * object on `QueryRunResult.planning` — the same asymmetry as `planShape`.
   */
  planning?: string
  /** The row shape the plan produces (`ProductColumn` JSON), as a JSON-encoded STRING. */
  columns?: string
  /** The relations the optimized plan reads ({@link PlanScan}[]), as a JSON-encoded STRING (W-B7). */
  scans?: string
}

/** One output column, typed as the planner types it — the `ProductColumn` shape (W-B3). */
export interface ResultColumn {
  name: string
  /** VARCHAR, BIGINT, DECIMAL, DOUBLE, BOOLEAN, DATE, TIMESTAMP, … */
  typeName: string
  /** The `java.sql.Types` code for `typeName`. */
  jdbcType: number
}

/**
 * One relation an optimized plan reads (W-B7): `run-oql`'s and `rewrite-oql`'s `scans`. Read off
 * the plan's own leaves, so "which sources did this query read, and how" never parses a view
 * name; a class the optimizer eliminated is simply absent.
 */
export interface PlanScan {
  /** The relation as the SQL names it: `u_…` (a source member through its wrapper) or `src_…` (an
   *  EXPANDED member's raw snapshot). The engine plans every class as its members; only the demo's
   *  simulated plans read `int_…`, a whole class. */
  view: string
  classIri: string | null
  /** Null for a whole-class `int_` view (the demo's), which spans every source of the class. */
  datasetId: string | null
  /** As the plan tree's `data-access` annotates it — the placement decision included. */
  access: EngineAccessMode | null
}

/**
 * The `data` of a successful `check-oql` (W-B1): parse and lower only — never optimized, never
 * executed, so it says the names and shape check, never that the query will run. Each field is
 * a JSON-encoded STRING (the operator's data map is `Map<String,String>`).
 */
export interface OqlCheckData {
  status: 'ok'
  /** {@link ResultColumn}[] */
  columns: string
  /** {@link OqlCheckClass}[], in FROM-path order */
  classes: string
  /** string[] — the datasets behind those classes */
  datasetIds: string
}

/** A successful `check-oql`, parsed — what `api.checkOql` hands the workbench. */
export interface OqlCheck {
  columns: ResultColumn[]
  classes: OqlCheckClass[]
  datasetIds: string[]
}

/** One class a checked query reads. */
export interface OqlCheckClass {
  iri: string
  name: string
}

/**
 * The structured detail of a query-engine `INVALID_OQL` refusal (W-B2), in the failure's `data`
 * (the 422 body's `data`, {@link ProblemDetail.data}). Every value is a string, as the operator's
 * data map is `Map<String,String>`. The `errorMessage` beside it is unchanged and stays the text
 * to show; this is what a client points and suggests with.
 */
export interface OqlErrorDetail {
  /** Which half refused: the parser, the lowering (a class outside FROM, a path step with the same
   *  class at both ends, a cycle), or the planner (a name that does not resolve, or a join property
   *  the path cannot use: it joins a class to itself, connects two other classes, or its other
   *  side is not yet in the path). */
  stage?: 'parse' | 'lower' | 'plan'
  /** A parse error's character offset into the `oql` parameter as sent (decimal string). */
  position?: string
  /** 1-based line of `position`. */
  line?: string
  /** 1-based column of `position`, in UTF-16 code units like a JS string index. */
  column?: string
  /** A refusal's offending name or literal. A name written as a quoted identifier is given without
   *  its quotes (`"My Class"` is `My Class`); a string literal keeps its single quotes. */
  token?: string
  /** A JSON-encoded string[] of the names that would have resolved ("did you mean"). */
  alternatives?: string
  /** A parse refusal that is a known habit from SQL: one sentence naming what the query language
   *  writes instead. The server also appends it to `errorMessage`, after the parser's own words. */
  hint?: string
  /** `"true"` when the hint points at SQL mode: the query language has no form for what was written. */
  sqlMode?: string
}

/**
 * The planner's account of one query — mirrors the backend's `Planning.toMap()`.
 * `degradation` is `NONE` (the chosen plan), `BEST_SO_FAR` (the production budget cut planning
 * short; the cheapest plan the memo held is served — correct, possibly worse) or
 * `STRUCTURAL_FALLBACK` (no implemented plan existed when the budget tripped, so the query was
 * planned structurally — correct, never costed). `tripped` names the guard that ended planning.
 */
export interface PlanningReport {
  productions: number
  budget: number
  elapsedMillis: number
  degradation: 'NONE' | 'BEST_SO_FAR' | 'STRUCTURAL_FALLBACK' | string
  tripped: 'PRODUCTION_BUDGET' | 'WALL_CLOCK' | null
  productionsByRule: Record<string, number>
}

/**
 * One dataset's physical-placement outcome — mirrors the backend's
 * `PlacementDecider.report` entries. Costs are in λ-weighted row units (see
 * `aran.query.placement.*`); `reason` is the human-readable verdict, including forced
 * choices when the copy's refresh policy makes the snapshot leaf illegal.
 */
export interface PlacementDecision {
  datasetId: string
  chosen: 'MATERIALIZED' | 'FEDERATED'
  liveCost: number
  snapshotCost: number
  effectiveRows: number
  fullRows: number
  reason: string
}

/** Result of running a read-only SQL statement over the int_ views. */
export interface QueryRunResult {
  /** Full column names (global property IRIs). */
  headers: string[]
  /** Local-name version of each header, for display. */
  headerNames: string[]
  rows: (string | null)[][]
  /** Rows in THIS page — not the query's total, which the engine never counts. */
  rowCount: number
  /** Row offset this page starts at. */
  offset?: number
  /** Rows per page (the server's cap). */
  pageSize?: number
  /** Whether a further page exists. */
  hasMore?: boolean
  /**
   * What each column IS, as the query declared it — `KEY` (a GROUP BY key), `MEASURE` (an
   * aggregate) or `VALUE` (a plain projection). Present only for OQL queries; raw SQL has no
   * query semantics to report, and the chart recommender falls back to inferring from types.
   */
  columnRoles?: ('KEY' | 'MEASURE' | 'VALUE')[]
  /** Same meaning as `hasMore`; kept because it predates paging. */
  truncated: boolean
  elapsedMs: number
  logicalPlan?: string
  optimizedPlan?: string
  /**
   * The optimized plan, structured — already a nested object here (run-oql's whole
   * `result` payload is JSON-encoded once as a unit; `planShape` is a plain field inside
   * it, not re-stringified), unlike `OqlRewriteResult.planShape` above. The plan view takes
   * either form and parses only the string.
   */
  planShape?: PlanShapeNode
  planShapeText?: string
  /** As `OqlRewriteResult.placement`, but already a nested array (run-oql's payload is
   * JSON-encoded once as a unit). */
  placement?: PlacementDecision[]
  /** As `OqlRewriteResult.planning`, but already an object. */
  planning?: PlanningReport
  /** Each column typed as the planner types it, in the order of `headers` (W-B3). OQL only. */
  columns?: ResultColumn[]
  /** As `OqlRewriteResult.scans`, but already a nested array (W-B7). OQL only. */
  scans?: PlanScan[]
}

// ── Dashboard ──────────────────────────────────────────────────────────────

/** What waits on a person — `DashboardSummary.attention`, derived by the server from the objects' own state. */
export type AttentionKind =
  | 'DATASET_FAILED' | 'PRODUCT_FAILED' | 'DATASET_DRIFTED' | 'PRODUCT_STALE' | 'SCHEMA_DRAFT'

/** One object that needs a retry or a decision (UI audit J1-F11). */
export interface AttentionItem {
  kind: AttentionKind
  /** The dataset or product; null for a draft schema. */
  subjectId: string | null
  /** The object's name; "v3" for a draft. */
  subjectName: string
  /** The owning project; null for a draft no project's run produced. */
  projectId: string | null
  projectName: string | null
  /** A dataset's repository. */
  repositoryId: string | null
  /** Why, when the object recorded it — a failed product's last error, clipped. */
  detail: string | null
  /** A draft's schema version number. */
  version: number | null
}

/** One readable project's schema versions, as the dashboard summary reports them. */
export interface ProjectSchema {
  projectId: string
  /** The project's promoted GraphVersion's number; null before its first promote. */
  activeSchemaVersion: number | null
  /** A compiled DRAFT newer than the project's active version, waiting to be promoted; null when none. */
  draftSchemaVersion: number | null
}

/** GET /api/dashboard/summary — every number here is one the backend can count. */
export interface DashboardSummary {
  projects: number
  repositories: number
  datasets: number
  readyDatasets: number
  /**
   * One entry per project the caller can read, in the project list's order. Each project numbers
   * its own versions, so a number is read beside its project: the page reads the active project's.
   */
  projectSchemas: ProjectSchema[]
  /** Distinct datasets enrolled in a visible project's integration model. */
  enrolledDatasets: number
  /** Alignments a person accepted, across those models. */
  acceptedAlignments: number
  /** What is waiting on a person, most urgent first — at most `attentionTotal`, capped by the server. */
  attention: AttentionItem[]
  /** How many items there are before the server's cap; more than `attention.length` says the list is cut. */
  attentionTotal: number
}

// ── Activity ────────────────────────────────────────────────────────────────

/**
 * One audit line with the names the log only stores as ids (`GET /api/activity`). A name is null
 * when what it names no longer exists — the page says so in words, never an id as a name.
 */
export interface ActivityLine {
  id: string
  ts: string
  /** Who did it; null for system work. */
  actorId: string | null
  actorName: string | null
  /** Stable identifier, e.g. `tenant.member.added` (`lib/auditActions.ts` lists them). */
  action: string
  targetType: string
  targetId: string | null
  /** What the target is called: a project or worksheet name, a token's name, a schema version as `v3`. */
  targetLabel: string | null
  /** The person a member or token line is about. */
  subjectUserId: string | null
  subjectName: string | null
  /** The project the line belongs to, when it belongs to one. */
  projectId: string | null
  projectName: string | null
  /** The facts only the stored metadata holds: the role before and after, tokens revoked, the version. */
  detail: Record<string, string>
}

/** `TENANT`: an owner, who reads the whole log. `PROJECTS`: a member, who reads the lines of their projects (UI-OD11). */
export type ActivityScope = 'TENANT' | 'PROJECTS'

/** One page of the log, newest first; `next` goes back as `before` for the page after it. */
export interface ActivityPage {
  events: ActivityLine[]
  hasMore: boolean
  next: string | null
  scope: ActivityScope
}

/** The filters the server applies; every field optional. `from` is inclusive, `to` exclusive (ISO instants). */
export interface ActivityQuery {
  actions?: string[]
  actorId?: string
  projectId?: string
  from?: string
  to?: string
}

// ── Jobs ───────────────────────────────────────────────────────────────────

/** The states a job can be in. Terminal: SUCCEEDED, FAILED, CANCELLED. */
export type JobStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'

/** The 202 body of every route that starts a job: the job to watch (`jobEvents`, `getJob`). */
export interface JobStarted {
  jobId: string
}

/**
 * A durable unit of background work — `GET /api/jobs/{id}`.
 *
 * Every field the SSE stream can tell you is also on this row, so a client that
 * missed every event recovers the whole truth with one GET. `progressStage` is
 * the phase the task actually reported; it is null when the task has nothing
 * true to say yet, and the UI shows a spinner rather than inventing one.
 */
export interface Job {
  id: string
  projectId: string | null
  jobType: string
  status: JobStatus
  parameters: Record<string, string>
  progressStage: string | null
  progressPercent: number | null
  /** The task's payload; present only once SUCCEEDED. */
  result: Record<string, string> | null
  errorCode: string | null
  errorMessage: string | null
  /** On a FAILED job, the ids of what the failure is about (`datasetId`, `classIri`, `mappingId`,
   *  …) when it named any; `lib/compileFailure` turns them into names and links. */
  errorDetail?: Record<string, string> | null
  createdBy: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  /**
   * What the job is about, named — resolved by `GET /api/jobs` and `GET /api/jobs/{id}`, absent
   * (null) on the event stream and for a job naming nothing (`JobSubjectDto`).
   */
  subject?: JobSubject | null
}

/** The dataset, else product, else project a job's parameters name. */
export interface JobSubject {
  kind: 'dataset' | 'product' | 'project'
  id: string
  /** Null when the object has since been deleted. */
  name: string | null
  /** A dataset's repository — what re-running an import or refresh needs; null otherwise. */
  repositoryId: string | null
}

// ── Integration model (V16 — the durable, project-owned alignment store) ─────
// Mirrors `ModelBundleDto` from the backend. `GET /api/projects/{id}/model` is
// rendered straight from `IntegrationModelBundle`; the alignments view no longer
// keeps any of this in React state.

/** The four allowed mapping kinds — the exact alignment `type` strings the
 *  schema-integration operator round-trips (`core/domain/MappingKinds.java`). */
export type MappingKind = 'class' | 'datatype' | 'object' | 'join'

/** A mapping's lifecycle. Suggestions land as SUGGESTED; manual and accepted
 *  decisions are ACCEPTED; rejected suggestions are kept as REJECTED. */
export type MappingStatus = 'SUGGESTED' | 'ACCEPTED' | 'REJECTED'

/** Scores a `suggest-alignments` candidate carried, kept verbatim as a mapping's
 *  `evidence`. All fields optional — a manually added mapping has no evidence. */
export interface MappingEvidence {
  score?: number
  linguisticScore?: number
  valueScore?: number
  columnA?: string
  columnB?: string
  [key: string]: unknown
}

/** The integration-model header row. */
export interface IntegrationModelInfo {
  id: string
  projectId: string
  createdAt: string
  updatedAt: string
  /** The run whose draft is the active graph. `null` until a run has been promoted — which is
   *  exactly the "no baseline yet" state, so an incremental add is impossible until then. */
  activeIntegrationRunId: string | null
  /** Integrated material changed underneath the baseline (a source or an applied mapping was
   *  edited), so the next integration must be a full rebuild rather than an incremental add. */
  rebuildRequired: boolean
}

/** One enrolled `(dataset, class)` with its (optionally overridden) wrapper SQL. */
export interface ModelSource {
  id: string
  datasetId: string
  classIri: string
  wrapperSql: string | null
  /** Phase 3A compile-time verify-wrapper verdict for `wrapperSql`, computed and persisted
   *  together with it by `IntegrationModelService.setWrapper` (never written separately).
   *  Optional because existing fixtures/mocks built before Phase 3A omit it; `null`/absent both
   *  mean "never verified" and render the same as an explicit OPAQUE with no reason. */
  expansionStatus?: 'EXPANDED' | 'OPAQUE' | null
  expansionReason?: string | null
  /** False while `wrapperSql` is still the copy bootstrap produced — such a wrapper is re-seeded
   *  from the source graph on the dataset's next refresh, so it follows a schema change (V47).
   *  True once a person has saved their own through the Wrapper tab: it is never overwritten, and
   *  a compile fails with a clear error if it references a column the source has lost. Optional
   *  because fixtures written before V47 omit it; absent means "not edited". */
  wrapperEdited?: boolean
}

/**
 * A wrapper's dry run (`POST …/wrappers/check`, UI Tier C1, J4-F13): Save's own checks without
 * the write — whether it would save, each refusal in Save's words, and the verdict it would store
 * (null when the text never reached verify-wrapper).
 */
export interface WrapperCheck {
  saves: boolean
  refusals: string[]
  expansionStatus: 'EXPANDED' | 'OPAQUE' | null
  expansionReason: string | null
}

/** One alignment/correspondence owned by the project's model. */
export interface ModelMapping {
  id: string
  kind: MappingKind
  sourceIri: string
  targetIri: string
  label: string | null
  status: MappingStatus
  evidence: MappingEvidence | null
  author: string | null
  comment: string | null
  createdAt: string
  /** Where an accepted alignment stands (V19's application row), on the bundle read only:
   *  `PENDING` in no compiled draft yet, `APPLIED` compiled into `versionId` (the version that
   *  compiled it — whether it is live is `lib/alignmentStanding`'s lineage rule), or `DEFERRED`
   *  with the compiler's `reason`. Null for a mapping never accepted, and on a write's echo.
   *  Optional for fixtures that predate it. */
  application?: MappingApplicationInfo | null
}

export interface MappingApplicationInfo {
  state: 'PENDING' | 'APPLIED' | 'DEFERRED'
  versionId: string | null
  reason: string | null
}

/** One integrated class a rebuild would produce (`ModelDtos.IntegratedClassPreviewDto`). */
export interface IntegratedClassPreview {
  iri: string
  /** The name OQL uses — the IRI's local name. */
  name: string
  /** The source classes directly under it. */
  sourceClasses: string[]
}

/** One accepted alignment a rebuild would defer, with the integrator's reason (J4-F8). */
export interface DeferredAlignment {
  mappingId: string | null
  iriA: string
  iriB: string
  label: string
  type: MappingKind
  reason: string
  /** The two source classes a class alignment would join to unblock it — else null. */
  classA: string | null
  classB: string | null
}

/** `POST /model/validate` — what a rebuild would produce now, computed without writing a draft. */
export interface ModelValidation {
  /** `ok`; `empty` (nothing enrolled); `invalid` (a refused alignment, a source with no schema). */
  status: 'ok' | 'empty' | 'invalid'
  errorCode: string | null
  message: string | null
  /** When `invalid`, the ids of what to fix — the keys a failed compile job's `errorDetail` carries. */
  detail?: Record<string, string>
  integratedClasses: IntegratedClassPreview[]
  appliedMappingIds: string[]
  deferred: DeferredAlignment[]
}

/** One join-discovery candidate kept for review (`POST /model/suggestions/joins`, J4-F26). */
export interface JoinSuggestionInput {
  iriA: string
  iriB: string
  label: string
  evidence?: Record<string, unknown> | null
}

/** `constraint-impact`: what enforcing a rule would do to its class now (J4-F4). */
export type ConstraintImpact =
  | { status: 'ok'; total: number; failing: number; undecided: number; kept: number; schemaVersionId: string | null }
  | { status: 'not-active'; reason: string }

/** A compiled draft still awaiting promotion (`GET /model`'s `latestDraftRun`). */
export interface DraftRunInfo {
  runId: string
  /** "REBUILD" | "INCREMENTAL". */
  mode: string
  draftVersionId: string
  draftVersionNumber: number
  compiledAt: string
}

export interface VersionRef {
  id: string
  versionNumber: number
}

/** A denial/boolean constraint over a class's global columns (enforced in M6). */
export interface ModelConstraint {
  id: string
  classIri: string
  expression: string
  /** Enforced **and live**, not the stored flag: the server reports false for an orphaned row
   *  (V42), because the query engine skips it and it filters nothing. */
  enforced: boolean
  createdAt: string
  /** "MANUAL" (typed by a person) or "DISCOVERED" (a LIMA candidate persisted unenforced by
   *  `POST .../constraints/discover`, Phase 3B) — a label for the review UI, not a different
   *  code path: a DISCOVERED row is enforced through the same PATCH as a MANUAL one. Optional
   *  because fixtures/mocks written before Phase 3B (e.g. services/demo/demoWorld.ts) construct
   *  a ModelConstraint without it; null/absent both mean "MANUAL" (the server itself defaults a
   *  null origin to MANUAL — see ModelConstraint.java), so they render identically: no chip. */
  origin?: 'MANUAL' | 'DISCOVERED' | null
  /** True when `classIri` is no longer an integrated class of the ACTIVE catalog — usually an
   *  alignment merged that class into a new one and retired it (V42). Optional because fixtures
   *  written before V42 (e.g. services/demo/demoWorld.ts) construct a ModelConstraint without it;
   *  absent means "not orphaned", the overwhelmingly common case. */
  orphaned?: boolean
}

/** The whole model in one shape — what `GET /model` returns. */
export interface IntegrationModelBundle {
  model: IntegrationModelInfo
  sources: ModelSource[]
  mappings: ModelMapping[]
  constraints: ModelConstraint[]
  /** Datasets already represented in the active integrated graph. Adding one of these
   *  incrementally is rejected as SOURCE_ALREADY_INTEGRATED, so the picker excludes them.
   *  Server-computed from the graph — the query catalog is not equivalent, because it only
   *  lists sources that ended up beneath an integrated class. */
  integratedDatasetIds: string[]
  /** The draft the model's last compile left unpromoted — survives a reload (J4-F2). */
  latestDraftRun?: DraftRunInfo | null
  /** The version the model's last promote made ACTIVE. An incremental add is refused
   *  STALE_INCREMENTAL_BASE unless it still is `activeVersion` (a rollback moved it). */
  baselineVersionId?: string | null
  /** This project's ACTIVE schema version. */
  activeVersion?: VersionRef | null
  /** This project's compile still in flight, so a reload re-attaches to it (review UA5). */
  compileJob?: CompileJobInfo | null
}

/** A compile still running — `GET /model`'s `compileJob` (`ModelDtos.CompileJobDto`). */
export interface CompileJobInfo {
  jobId: string
  /** "model:compile" | "model:incremental-integrate". */
  jobType: string
  /** "PENDING" | "RUNNING". */
  status: string
}

// ── Schema versions (M7) ─────────────────────────────────────────────────────
// The GraphVersion history made visible: list, diff, promote-with-notes, rollback.

/** One row of the schema-version history — `GET /api/schema/versions`. */
export interface SchemaVersion {
  id: string
  /** The project whose schema this version is: each project has a schema of its own. */
  projectId: string
  versionNumber: number
  /** "DRAFT" | "ACTIVE" | "HISTORICAL". */
  status: string
  createdAt: string
  createdBy: string | null
  /** The author's display name (UI Tier C1, J4-F18); null when the account is gone. */
  createdByName?: string | null
  promotedAt: string | null
  notes: string | null
  /** Whether the server would accept a rollback to this version from the signed-in user: an
   *  owner, or an editor of the version's project. */
  canRollBack: boolean
  /** Whether the server would accept a promote of this version from the signed-in user. Absent
   *  from an older answer, which reads as "may be promoted". */
  canPromote?: boolean
  /** Why not, when `canPromote` is false: a draft a newer compile replaced, a version already
   *  promoted, or the editor role the caller lacks — the server's own sentence. */
  promoteRefusal?: string | null
}

/** One product of the project a promote reaches, and what the promote does to it. */
export interface PromoteImpactProduct {
  id: string
  name: string
  accessMode: 'MATERIALIZED' | 'VIRTUAL'
  /** STOPS_WORKING: a virtual product reads a class the version removes. REFRESH_FAILS: a
   *  materialized one does; its snapshot keeps serving. READS_CHANGED_CLASS: it reads a class the
   *  version changes, and whether its query still plans is not known. null: it only turns stale. */
  effect: 'STOPS_WORKING' | 'REFRESH_FAILS' | 'READS_CHANGED_CLASS' | null
  /** A ready materialized product turns STALE when the version goes live. */
  turnsStale: boolean
  /** The removed or changed classes behind `effect`. */
  classIris: string[]
}

/** An enforced rule on a class the version removes: it stops applying. */
export interface PromoteImpactRule {
  id: string
  classIri: string
  expression: string
}

/** GET /api/schema/versions/{id}/promote-impact — what promoting the version takes with it, for
 *  its own project only. */
export interface PromoteImpact {
  versionId: string
  versionNumber: number
  /** null when nothing is active yet: the promote is the project's first. */
  activeVersionNumber: number | null
  canPromote: boolean
  promoteRefusal: string | null
  products: PromoteImpactProduct[]
  rules: PromoteImpactRule[]
}

/** A class present in both versions whose properties or wrapper changed. */
export interface ChangedClass {
  classIri: string
  addedProperties: string[]
  removedProperties: string[]
  wrapperChanged: boolean
}

/** Class/property-level diff between two versions — `GET .../{a}/diff/{b}`.
 *  "added" = present in b but not a; "removed" = present in a but not b. */
export interface SchemaDiff {
  addedClasses: string[]
  removedClasses: string[]
  changedClasses: ChangedClass[]
}

// ── Data products (M8) ───────────────────────────────────────────────────────
// A named OQL view defined against a schema version (provenance, not a pin: a
// refresh re-plans it under the ACTIVE version). STALE means a newer schema
// version went ACTIVE after its snapshot was built; changing the OQL = a new product (v1).

/** A data product's lifecycle. */
export type DataProductStatus = 'DRAFT' | 'MATERIALIZING' | 'READY' | 'STALE' | 'FAILED'

/**
 * How a product serves its rows (Phase 5).
 *
 * `MATERIALIZED` — a parquet snapshot, computed once and served until refreshed.
 * `VIRTUAL` — no snapshot: a read expands the product's OQL through the GAV pipeline under
 * the ACTIVE schema, so it recomputes from whatever that schema points at (a live source as it
 * is now, an upload as of its last refresh) and enforces the denial constraints active now.
 */
export type ProductAccessMode = 'MATERIALIZED' | 'VIRTUAL'

/** One data product — `GET /api/projects/{projectId}/products`. */
export interface DataProduct {
  id: string
  projectId: string
  name: string
  description: string | null
  oql: string
  /** The GraphVersion id the product was defined against, recorded at creation — never
   *  changes (v1). Provenance, not an execution pin. */
  schemaVersionId: string
  /** Optional only for a payload predating Phase 5 (or an older fixture) — absent means
   *  MATERIALIZED, its only meaning before this field existed. Read it through
   *  `accessModeOf` (lib/productAccessMode.ts) rather than directly, so "missing" can't
   *  diverge from "MATERIALIZED". */
  accessMode?: ProductAccessMode
  status: DataProductStatus
  /** The lake snapshot serving previews; null until first materialization, and always null
   *  for a VIRTUAL product (it has none). */
  snapshotId: string | null
  rowCount: number | null
  materializedAt: string | null
  lastError: string | null
  createdBy: string | null
  createdAt: string
  /** The GraphVersion id the last successful build ran under (UI-OD12, V46) — provenance, not a
   *  pin: what a MATERIALIZED product's rows mean. Null when never built, VIRTUAL, or built before
   *  V46 recorded it; optional only for an older payload. */
  builtAgainstVersionId?: string | null
  /** The table it is served as in the JDBC `products` schema and the Iceberg `products` namespace
   *  (ProductCatalog — normalised, possibly suffixed). Optional only for an older payload. */
  tableName?: string
  /** Whether the read-only Iceberg catalog serves it (`ProductTable.servedOverIceberg`, the rule the
   *  catalog filters on): false for VIRTUAL, never built, and a build from before V29 recorded its
   *  columns. Optional only for an older payload. */
  servedOverIceberg?: boolean
  /** The cube whose star holds this product; such a product is deleted with its cube. */
  memberOfCube?: string | null
  /**
   * The saved worksheet it was created from (W-B10) — written once at creation, set to null by the
   * server when that worksheet is deleted. Optional only for an older payload.
   */
  originWorksheetId?: string | null
  /** The tab of that worksheet. It outlives a deleted worksheet: "from a worksheet since deleted". */
  originTabId?: string | null
  /** The worksheet's name now (a rename shows); null when it is gone. */
  originWorksheetTitle?: string | null
  /** The tab's name now; null when it or its worksheet is gone. */
  originTabTitle?: string | null
  /**
   * Its columns as recorded (`output_schema`, V29): at the last build for a MATERIALIZED product,
   * at definition for a VIRTUAL one; empty when none were recorded (UI Tier C1, J6-F9). Optional
   * only for an older payload.
   */
  columns?: ResultColumn[]
  /** Its creator's display name now; null when unknown (UI Tier C1, J6-F9). */
  createdByName?: string | null
  /**
   * What its last successful build read (UI Tier D6, J6-F16; `DataProductDto.build`): each dataset
   * live or from which lake copy, and whether the planner ran out of budget. Null for a product never
   * built, a VIRTUAL one (every read recomputes — there is no build), one last built before V52, and
   * one whose last build's record is missing (`buildProvenanceUnavailable`): absent means "not
   * recorded", never "all live". Optional only for an older payload.
   */
  build?: BuildProvenance | null
  /**
   * True when its last build ran but could not record what it read (`buildProvenanceUnavailable`):
   * `build` is null too, and the page says the account could not be recorded — which is not the
   * same as "built before builds kept it". False (or absent, for an older payload) for every other
   * product.
   */
  buildProvenanceUnavailable?: boolean
}

/** `DataProductDto.BuildProvenanceDto`: how a build read its sources. */
export interface BuildProvenance {
  planning: BuildPlanning | null
  leaves: BuildLeaf[]
}

/** The optimizer's account of a build's plan (`PlanningDto`). */
export interface BuildPlanning {
  /** The plan is not the one a search without a budget would have found: correct, possibly slower. */
  degraded: boolean
  degradation: 'NONE' | 'BEST_SO_FAR' | 'STRUCTURAL_FALLBACK' | string | null
  /** Which guard ended planning early. */
  tripped: 'PRODUCTION_BUDGET' | 'WALL_CLOCK' | string | null
  productions: number
  budget: number
}

/** One dataset a build read (`BuildLeafDto`). */
export interface BuildLeaf {
  datasetId: string
  datasetName: string | null
  repositoryName: string | null
  /** `UNKNOWN`: the dataset's row could not be read at build time, so nothing is claimed. */
  read: 'LIVE' | 'COPY' | 'UNKNOWN' | string
  /** For a copy: the lake snapshot that was read. */
  snapshotId: string | null
  /** For a copy: when it was taken; null when not recorded (a pinned copy the dataset has moved past). */
  copyAt: string | null
  /** Placement's own words when it chose between live and a copy. */
  reason: string | null
}

/**
 * `GET …/products/{id}/sources` (UI Tier C1, J6-F2): the datasets the product's plan reads under
 * the ACTIVE schema. `planned: false` carries the engine's reason and no leaves — a product that no
 * longer plans reads nothing.
 */
export interface ProductSources {
  planned: boolean
  reason: string | null
  leaves: ProductSourceLeaf[]
  /**
   * The ACTIVE schema version a `copyServes: 'PINNED'` leaf's copy is pinned at, and when it was
   * promoted — a pinned copy was taken before then, so it is at least that old. Null when no leaf
   * serves a pin; absent from a server older than C1's review 3.
   */
  schemaVersion?: number | null
  promotedAt?: string | null
}

/** One dataset a product reads, with how it is read and how old its copy is. */
export interface ProductSourceLeaf {
  datasetId: string
  /** Null when the dataset's row is gone (deleted since the schema was promoted). */
  datasetName: string | null
  repositoryId: string | null
  repositoryName: string | null
  projectId: string | null
  access: DatasetAccessMode | null
  /**
   * ISO instant the copy `copyServes` names was taken; null with no copy, one older than the record
   * (V49), or a pinned copy that is no longer the row's — its own age is recorded nowhere, so the
   * page says "pinned at the last promote" instead of showing the row's (newer) copy's age.
   */
  copyAt: string | null
  /** Which of the two `copyAt` is: the last refresh, or the moment the copy was attached. */
  copyHow: 'REFRESHED' | 'ATTACHED' | null
  /** The copy's refresh interval when it is on a schedule. */
  refreshEverySeconds: number | null
  /**
   * `LIVE_WITH_COPY` only: whether the planner may serve the copy now — placement's freshness gate
   * (an interval refresh keeping it within its bound). False: every read is live, whatever the
   * copy's age. Null for any other access; absent from a server older than the C1 review.
   */
  copyMayServe?: boolean | null
  /**
   * When `copyMayServe` is false, which rule said so: placement switched off on the deployment, or
   * the freshness gate's verdict. Null otherwise; absent from a server older than C1's review 2.
   */
  copyNotServedBecause?: CopyNotServedReason | null
  /**
   * Which artifact `copyAt` is the age of: `PINNED` — a snapshot-served leaf, read from the copy the
   * ACTIVE schema graph pinned at the last promote, whatever the row's copy has become since; `ROW`
   * — a dual-access leaf, whose own copy the placement gate measures and a forced snapshot serves;
   * null — nothing is read from a copy. Absent from a server older than C1's review 3.
   */
  copyServes?: 'PINNED' | 'ROW' | null
  /**
   * For a `PINNED` leaf whose row has since taken a newer copy: when that one was taken. No read
   * serves it until the next promote pins it, so this is never the age of what is read.
   */
  newerCopyAt?: string | null
}

/** Why a live table's lake copy is not served in its place (`ProductLineageService.Leaf`). */
export type CopyNotServedReason = 'PLACEMENT_OFF' | 'NO_SCHEDULE' | 'NEVER_REFRESHED' | 'STALE'

/**
 * `GET /api/products/references` (UI Tier C1): every product of the caller's projects with the
 * classes and datasets its OQL names — the reverse lookup behind "Used by".
 */
export interface ProductReference {
  productId: string
  projectId: string
  name: string
  accessMode: ProductAccessMode
  status: DataProductStatus
  /** False when its OQL no longer resolves against the ACTIVE schema; `message` says why. */
  resolves: boolean
  message: string | null
  classIris: string[]
  datasetIds: string[]
}

/** `GET …/products/{id}/usage` (UI Tier C1, J6-F9): metered reads and builds by kind; readers by person, builds left out. */
export interface ProductUsage {
  days: number
  byKind: ProductUsageKind[]
  readers: ProductReader[]
}

export interface ProductUsageKind {
  /** `JDBC` | `ICEBERG` | `PREVIEW` | `MATERIALIZE` | … — `UsageKind` names. */
  kind: string
  events: number
  rows: number
  bytes: number
  lastAt: string | null
}

export interface ProductReader {
  /** Null for work no person asked for — a scheduled build. */
  userId: string | null
  name: string | null
  events: number
  lastAt: string | null
}

// ── Saved worksheets (W-B9) ────────────────────────────────────────────────

/**
 * What a saved tab remembers about its last run (`WorksheetDtos.RunMetaDto`) — never a row of the
 * result (§4.3 S9). `ranAt` is an ISO instant.
 */
export interface WorksheetRunMetaDto {
  ranAt: string
  lang: 'oql' | 'sql'
  rowCount: number
  hasMore: boolean
  plannedMs?: number | null
  ranMs?: number | null
  schemaVersion?: number | null
  /** How the run read its sources, summarised; null when it did not say. */
  access?: EngineAccessMode | null
}

/** One saved tab (`WorksheetDtos.TabDto`): both buffers, each at most 64 KB (65,536 bytes of UTF-8 — not UTF-16 units). */
export interface WorksheetTabDto {
  id: string
  title: string
  lang: 'oql' | 'sql'
  oql: string
  sql: string
  lastRun?: WorksheetRunMetaDto | null
}

/** A worksheet as the project's list shows it — no tabs (`WorksheetSummaryDto`). */
export interface WorksheetSummary {
  id: string
  projectId: string
  title: string
  ownerId: string
  /** Null when the owner's account is gone. */
  ownerName: string | null
  /** Whether the caller may save over it or delete it; otherwise it opens read-only. */
  ownedByCaller: boolean
  /** What `If-Match` must name to save over it. */
  version: number
  createdAt: string
  updatedAt: string
}

/** A saved worksheet with its tabs (`WorksheetDto`). */
export interface Worksheet extends WorksheetSummary {
  tabs: WorksheetTabDto[]
}

/** The body of a create or a save: a title and one to fifty tabs. */
export interface SaveWorksheetBody {
  title: string
  tabs: WorksheetTabDto[]
}

// ── API tokens ─────────────────────────────────────────────────────────────

/** A token as the API describes it. The secret is never in this shape. */
export interface ApiTokenSummary {
  id: string
  name: string
  /** Displayable head of the token, e.g. `aran_pat_3f2a`. */
  prefix: string
  scope: 'READ' | 'FULL'
  status: 'active' | 'expired' | 'revoked'
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}

/** A member of the caller's tenant. `GET /api/tenant/members`. */
export interface TenantMember {
  userId: string
  email: string
  displayName: string
  role: 'OWNER' | 'MEMBER'
  joinedAt: string
  /**
   * Last authenticated request, to the minute; null when never seen — not "long ago" — and always
   * null for a caller who is not an owner (per-person activity is an administrator's view).
   */
  lastSeenAt?: string | null
}

/**
 * A member plus a temporary password.
 *
 * The password is present exactly once — in the response that created or reset it. Aran
 * keeps no copy and cannot show it again.
 */
export interface CreatedTenantMember {
  member: TenantMember
  /** A new one on a reinstatement too: no credential from before the removal works again (UI-OD9). */
  temporaryPassword: string
  /** True when the email was of someone this organization removed, whose account came back instead of being created. */
  reinstated?: boolean
}

/** A project named in a removal's result. */
export interface ProjectRef {
  id: string
  name: string
}

/** `DELETE /api/tenant/members/{userId}` — what the removal took away, and what changed hands. */
export interface RemovedTenantMember {
  tokensRevoked: number
  projectAccessRemoved: number
  /** Projects only the removed member belonged to, now shared with the owner who removed them. */
  projectsHandedOver: ProjectRef[]
}

/** The response to creating a token — the only place `secret` is ever populated. */
export interface CreatedApiToken {
  token: ApiTokenSummary
  secret: string
}

/* ── Tenant administration (`/api/tenant/admin/**`, OWNER only) ──────────────
   Read-only shapes. Every write an owner performs goes through
   `/api/tenant/members`; nothing below can edit what it displays. */

/**
 * One member's consumption over the reporting window.
 *
 * `userId` is null for the single synthetic row covering work with no attributable
 * human — a scheduled refresh, a system job. It is shown rather than hidden, so a
 * tenant whose usage is mostly unattributed can see that it is.
 */
export interface MemberUsage {
  userId: string | null
  displayName: string
  email: string
  role: 'OWNER' | 'MEMBER' | null
  lastSeenAt: string | null
  events: number
  rows: number
  /** Bytes this person sent to Aran — uploads. */
  bytesIn: number
  /** Bytes Aran sent back to them. The egress a cloud bill charges for. */
  bytesOut: number
  /** Null when the member ran nothing in the window — not zero, which would read as "instant". */
  p95DurationMs: number | null
}

/** `GET /api/tenant/admin/overview?days=N`. */
export interface TenantOverview {
  tenantSlug: string
  tenantName: string
  /** Start of the window every figure here is measured over. */
  since: string
  memberCount: number
  activeTokenCount: number
  totalEvents: number
  totalRows: number
  totalBytesIn: number
  totalBytesOut: number
  /** Bytes written to the lake on the tenant's behalf — the flow that grows the storage bill. */
  totalBytesStored: number
  members: MemberUsage[]
}

/**
 * What a token can do right now, computed by the server (audit J7-F8). `owner_removed` is a token
 * whose holder left the tenant without it being revoked — only removals made before UI-OD9 left
 * such rows — and it cannot authenticate.
 */
export type AdminTokenStatus = 'active' | 'expired' | 'revoked' | 'owner_removed'

/**
 * A token belonging to anyone in the tenant. `GET /api/tenant/admin/tokens`.
 *
 * Distinct from {@link ApiTokenSummary}, which is the caller's own view of their own
 * tokens: this one names the owner. An owner revokes one through
 * `DELETE /api/tenant/admin/tokens/{id}` — audited, owner-only (J7-F8).
 */
export interface AdminTokenSummary {
  id: string
  userId: string
  ownerName: string
  name: string
  /** Displayable head only — Aran stores a hash and cannot reproduce the secret. */
  prefix: string
  scope: 'READ' | 'FULL'
  lastUsedAt: string | null
  expiresAt: string | null
  revoked: boolean
  createdAt: string
  /** Optional on the wire only for a server predating it; read absent as unknown, never as active. */
  status?: AdminTokenStatus
}

/**
 * What the tenant is holding. `GET /api/tenant/admin/storage`.
 *
 * Read live from the lake on every request, not served from the newest sample: someone
 * opening this is usually asking whether they are about to fill the disk, and yesterday's
 * number is the wrong answer to that.
 */
export interface StorageReport {
  snapshotCount: number
  /** Sum over every snapshot — what the tenant believes it stored. */
  logicalBytes: number
  /** Sum over distinct content hashes — what actually occupies the bucket. */
  physicalBytes: number
  oldestSnapshotAt: string | null
  newestSnapshotAt: string | null
  datasets: DatasetStorage[]
  /** What was held at the start of the growth window; null when never measured that far back. */
  baselinePhysicalBytes: number | null
  baselineMeasuredAt: string | null
  /** True when the breakdown hit its limit, so it is the largest N rather than all of them. */
  datasetsTruncated: boolean
  unreferenced: Orphans
}

export interface DatasetStorage {
  datasetId: string
  snapshotCount: number
  logicalBytes: number
}

/**
 * Snapshots nothing points at — reclaimable disk.
 *
 * `known: false` means the scan could not run, which is emphatically not the same as zero and
 * must never render as "nothing to reclaim".
 */
export interface Orphans {
  bytes: number
  snapshots: number
  scanned: number
  /** False when the scan hit its bound, so `bytes` is a lower bound rather than the total. */
  complete: boolean
  known: boolean
}

/**
 * Version and component health. `GET /api/tenant/admin/system`.
 *
 * Relayed from actuator rather than probed separately: Aran's management port is
 * internal-only, and a second set of probes written for the UI would drift from the ones
 * an orchestrator actually acts on.
 */
export interface SystemStatus {
  version: string
  /** Null when built without git available. */
  commit: string | null
  status: string
  /** Not-UP first — the reason to open this page is to find what is wrong. */
  components: ComponentStatus[]
}

export interface ComponentStatus {
  name: string
  status: string
  details: Record<string, string>
}

/** One configured value and where it is set: the property, and the environment variable bound to it. */
export interface DeploymentSetting<T> {
  property: string
  /** Null for a setting with no environment binding (`aran.singer.taps` is a YAML list). */
  env: string | null
  value: T
}

/**
 * What this deployment turns on. `GET /api/tenant/admin/deployment`, owner-only (UI audit J7-F15).
 * Deployment-wide and read-only: every value is configuration fixed at startup.
 */
export interface DeploymentSettings {
  licensingMode: DeploymentSetting<LicensingMode | string>
  cubes: DeploymentSetting<boolean>
  /** The taps a user may pick, by id and label — never their command line. Empty: the kind is off. */
  singerTaps: DeploymentSetting<{ id: string; label: string }[]>
  placement: DeploymentSetting<boolean>
  /** Per-row weights — declared guesses until calibrated (register V56/V57). */
  placementLiveLambda: DeploymentSetting<number>
  placementLocalLambda: DeploymentSetting<number>
  placementStaleGraceFactor: DeploymentSetting<number>
  /** The wrapper-output cache's LRU budget in bytes; 0 turns the cache off. */
  wrapperCacheMaxBytes: DeploymentSetting<number>
}

/**
 * One entry of `GET .../datasets/refresh-policies` — a dataset's upstream and how often Aran goes
 * back to it.
 *
 * **A dataset with no upstream has no entry at all**, and that is the wire shape on purpose: an
 * uploaded file *is* its own source, so "not refreshable" is the absence of a record rather than a
 * policy of `NEVER`. A UI that renders a missing entry as a disabled schedule is reading it right.
 *
 * `stalenessSeconds` is null when the dataset has never been refreshed — distinct from 0, which
 * means "refreshed just now". Computed server-side so the two cannot be conflated by a default.
 */
export interface DatasetRefreshPolicy {
  datasetId: string
  sourceTable: string
  policy: 'MANUAL' | 'EVERY'
  intervalSeconds: number | null
  lastRefreshAt: string | null
  nextRunAt: string | null
  stalenessSeconds: number | null
  lastError: string | null
}

/** The shortest interval the backend accepts (RefreshPolicy.Every.MINIMUM). */
export const MIN_REFRESH_INTERVAL_SECONDS = 300

// ── Cubes (OLAP shaping) ──────────────────────────────────────────────────────

/**
 * How much a measure survives being summed.
 *
 * Not decoration: `NON_ADDITIVE` is the unit-price shape, where a SUM is meaningless and an
 * AVG-of-AVGs is the classic reporting trap, and `RATIO` is the honest way to express one
 * (aggregate numerator and denominator, then divide). The wizard shows the chip so a wrong
 * aggregator is visible at modelling time rather than in a BI tool six weeks later.
 */
export type Additivity = 'ADDITIVE' | 'SEMI_ADDITIVE' | 'NON_ADDITIVE' | 'RATIO'

/**
 * Trust tier of the referential edge a dimension joins on — the same
 * `MappingCatalog.ReferentialEdge` tiers the planner costs off (Phase 4B), surfaced verbatim
 * so the join-trust language stays one language everywhere. `HYPOTHESIS` is not "probably
 * fine": nothing has shown the edge is to-one, so a join on it can double-count fact rows.
 */
export type CubeEdgeTier = 'HYPOTHESIS' | 'DECLARED' | 'VERIFIED'

/** One column of a candidate class, with the profile evidence the suggestions are made from. */
export interface CubeEvidenceProperty {
  iri: string
  name: string
  /** The XSD range, e.g. `http://www.w3.org/2001/XMLSchema#date`; null when unprofiled. */
  xsd: string | null
  numeric: boolean
  /** Distinct values, null when the column has no profile — never conflate with 0. */
  ndv: number | null
  nullFraction: number | null
}

export interface CubeEvidenceClass {
  iri: string
  name: string
  /** Null when nothing profiled the class; the fact ranking treats it as no evidence, not zero. */
  rowCount: number | null
  properties: CubeEvidenceProperty[]
}

/** An accepted join between two integrated classes — a candidate fact→dimension edge. */
export interface CubeEvidenceEdge {
  propertyIri: string
  propertyName: string
  leftClassIri: string
  rightClassIri: string
  /** Join key columns, as the full global property IRIs the `int_` views are keyed by. */
  leftColIri: string
  rightColIri: string
  tier: CubeEdgeTier
}

/** `GET /api/projects/{projectId}/cubes/evidence` — everything the wizard pre-fills from. */
export interface CubeEvidence {
  classes: CubeEvidenceClass[]
  edges: CubeEvidenceEdge[]
}

/** Either a column (`columnIri`) or a derived expression (`expr`) — never both. */
export interface CubeMeasureDto {
  name: string
  columnIri: string | null
  expr: string | null
  aggregator: string | null
  additivity: Additivity
}

export interface CubeDimensionDto {
  name: string
  classIri: string
  joinPropertyIri: string
  /** Keep fact rows whose FK is NULL under an "unknown" member, so totals still reconcile. */
  unknownMember: boolean
  /** Level columns, coarsest first. Empty means a flat dimension, which is legitimate. */
  hierarchy: string[]
  /** The explicit acknowledgement that a `HYPOTHESIS` edge may double-count. */
  allowUnverified: boolean
}

export interface CubeCalendarDto {
  fromColumnIri: string
  levels: string[]
}

export interface CubeDefinitionDto {
  factClassIri: string
  measures: CubeMeasureDto[]
  dimensions: CubeDimensionDto[]
  calendar: CubeCalendarDto | null
}

/** A data product a cube created, and which half of the star it is. */
export interface CubeProductRef {
  id: string
  role: 'FACT' | 'DIMENSION'
  name: string
}

export interface CubeDto {
  id: string
  name: string
  description: string | null
  factClassIri: string
  createdAt: string
  products: CubeProductRef[]
  definition: CubeDefinitionDto
  jobIds: string[]
}

export interface CreateCubeRequest {
  name: string
  description?: string
  definition: CubeDefinitionDto
}
