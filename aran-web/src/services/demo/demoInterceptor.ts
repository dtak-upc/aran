import { tokenParsed } from '../keycloak'
import {
  DEMO_DATASET,
  DEMO_DATASETS,
  DEMO_MODEL_BUNDLE,
  DEMO_PREVIEWS,
  DEMO_PROFILES,
  DEMO_PRODUCTS,
  DEMO_PROJECT,
  DEMO_PROJECT_ID,
  DEMO_PROJECTS,
  DEMO_REPOSITORIES,
  DEMO_VIEWER_MODEL_BUNDLE,
  DEMO_VIEWER_PROJECT_ID,
  DEMO_VIEWER_SCHEMA_VERSIONS,
  demoRepositoriesOf,
  DEMO_REPOSITORY_TYPES,
  DEMO_SCHEMA_DIFF,
  DEMO_SCHEMA_VERSIONS,
  DEMO_TENANT_ID,
  GLOBAL_NS,
  HAS_AUTHOR_IRI,
  INT_RESEARCHERS_IRI,
  IPAPER_IRI,
  demoJoinCandidates,
  sourceClassIri,
} from './demoWorld'
import { DEMO_SCHEMA_GRAPH, DEMO_SOURCE_GRAPHS } from './demoGraphs'
import { demoOqlRefusal } from './demoOqlNames'
import type {
  ActivityLine, ActivityPage, CatalogColumn, CubeEvidence, DashboardSummary, LicenseSummary, Me, ModelValidation, PlanScan, ProjectSchema, SchemaVersion,
  ProjectMember, QueryCatalog, ResultColumn, TenantMember, WorksheetSummary,
} from '../types'

/**
 * The demo tenant's entire backend, mocked at the HTTP boundary — and deliberately
 * **read-only**.
 *
 * The `demo` Keycloak user (see `keycloak/import/aran-realm.json`) has no seeded
 * rows in Postgres — every request would 401/404 against a real backend — so
 * `http.ts`'s `request()` calls `resolveDemoRequest` before ever touching `fetch`.
 * Every other user's traffic is untouched.
 *
 * Reads return a rich, internally-consistent scenario (`demoWorld.ts` — the exact
 * one narrated in `demo/seminar/DEMO.md`): three sources integrated into IPaper/
 * Int_researchers, joined on authorship, with a promoted schema and two materialized
 * products. Writes and data-intensive operations — creating or deleting a project,
 * repository, dataset, alignment, or product; bootstrapping, profiling, compiling,
 * promoting, or materializing anything — are rejected with {@link DemoReadOnlyError}
 * rather than faked, so the demo account can never create load or drift into a
 * state a shared tenant would actually have to carry. The deliberate exceptions are
 * query execution, join-discovery/wrapper preview and the Compile stage's check
 * (`/model/validate`): those only compute and display, they persist nothing, and
 * they are the point of the tour.
 */

/**
 * True only in a build that opted into demo mode AND for the demo identity.
 *
 * The identity half alone is not a gate: this module ships in every bundle, so a
 * real customer whose username happens to be `demo` — or whose address happens to be
 * `demo@example.com` — would have had their own data replaced by this fabricated
 * scenario, silently and read-only. `VITE_DEMO` is compiled in at build/serve time
 * (`import.meta.env`), and no checked-in env file sets it: a run opts in explicitly
 * (`npm run dev:demo`, or VITE_DEMO=true on a build), and every other bundle — dev,
 * e2e and production alike — cannot enter demo mode for any identity at all.
 */
export function isDemoUser(): boolean {
  if (import.meta.env.VITE_DEMO !== 'true') return false
  const parsed = tokenParsed()
  return parsed?.preferred_username === 'demo' || parsed?.email === 'demo@example.com'
}

/**
 * Whether "Change password" is offered. Not to the shared demo account: its password is published
 * so anyone can sign in, and the first visitor to change it would lock every other one out.
 */
export function canChangeOwnPassword(): boolean {
  return !isDemoUser()
}

export const DEMO_PASSTHROUGH = Symbol('demo-passthrough')

/** Thrown for any demo-user request this mock treats as a write or a data-intensive
 *  operation. `errorMessage()` (lib/errors.ts) reads `.message` straight off it, so
 *  every view's existing try/catch surfaces this with no special-casing. */
export class DemoReadOnlyError extends Error {
  constructor() {
    super('This is a read-only demo account — creating, editing, and running heavy operations are disabled. Sign in as yourself to try it for real.')
    this.name = 'DemoReadOnlyError'
  }
}

/**
 * A read of something the demo scenario does not hold, answered as the server would — a 404 with
 * the `not-found` kind `http.ts` gives one — rather than passed through to an API the demo identity
 * can never reach. Callers that branch on a missing thing (a worksheet binding checked on arrival
 * is unbound) then behave exactly as they do for real.
 */
export class DemoNotFoundError extends Error {
  readonly status = 404
  readonly kind = 'not-found' as const
  constructor(message: string) {
    super(message)
    this.name = 'DemoNotFoundError'
  }
}

interface RequestLike {
  method?: string
  body?: unknown
}

/** One project's entry in the dashboard summary, as the server derives it from its versions. */
function projectSchemaFrom(projectId: string, versions: SchemaVersion[]): ProjectSchema {
  const active = versions.find((v) => v.status === 'ACTIVE')?.versionNumber ?? null
  const newest = versions.reduce<SchemaVersion | null>((n, v) => (!n || v.versionNumber > n.versionNumber ? v : n), null)
  const waiting = newest?.status === 'DRAFT' && (active === null || newest.versionNumber > active)
  return { projectId, activeSchemaVersion: active, draftSchemaVersion: waiting ? newest.versionNumber : null }
}

function segments(path: string): string[] {
  return path.split('?')[0].split('/').filter(Boolean)
}

/**
 * The only non-GET calls a demo request may make: they compute or preview, never
 * persist. Everything else that isn't a GET is a write or a data-intensive
 * operation (bootstrap, profile, discover-constraints, compile, promote,
 * materialize, or any create/update/delete) and is rejected outright.
 */
const READ_EFFECT_ONLY_PATTERNS = [
  /^\/operators\/query-engine\/invoke$/,
  /^\/operators\/join-discovery\/invoke$/,
  /\/preview-wrapper$/,
  // The Compile stage's check runs the integration and writes nothing (UI Tier C2, J4-P5).
  /^\/projects\/[^/]+\/model\/validate$/,
]

function isBlockedWrite(path: string, method: string): boolean {
  if (method === 'GET') return false
  return !READ_EFFECT_ONLY_PATTERNS.some((re) => re.test(path))
}

// ── Activity ─────────────────────────────────────────────────────────────────

const DEMO_MEMBERS: TenantMember[] = [
  { userId: 'demo', email: 'demo@example.com', displayName: 'Demo User', role: 'OWNER', joinedAt: '2026-07-01T09:00:00Z', lastSeenAt: null },
  { userId: 'u-marta', email: 'marta@example.com', displayName: 'Marta Ruiz', role: 'MEMBER', joinedAt: '2026-07-01T09:05:00Z', lastSeenAt: null },
]

/**
 * Only actions `AuditService` really writes (`lib/auditActions.test.ts` reads that file), newest
 * first — an invented line such as "Compiled integration" claimed a record the product never makes
 * (J7-F1). The demo user is an owner, so this is the whole organization's log (scope TENANT).
 */
const DEMO_ACTIVITY: ActivityLine[] = [
  {
    id: 'demo-a4', ts: '2026-07-10T16:02:00Z', actorId: 'demo', actorName: 'Demo User', action: 'schema.promoted',
    targetType: 'schema_version', targetId: 'demo-v2', targetLabel: 'v2', subjectUserId: null, subjectName: null,
    projectId: DEMO_PROJECT_ID, projectName: DEMO_PROJECT.name, detail: { version: '2', projectId: DEMO_PROJECT_ID },
  },
  {
    id: 'demo-a3', ts: '2026-07-02T09:05:00Z', actorId: 'demo', actorName: 'Demo User', action: 'project.member.added',
    targetType: 'project', targetId: DEMO_PROJECT_ID, targetLabel: DEMO_PROJECT.name, subjectUserId: 'u-marta',
    subjectName: 'Marta Ruiz', projectId: DEMO_PROJECT_ID, projectName: DEMO_PROJECT.name, detail: { addedUserId: 'u-marta' },
  },
  {
    id: 'demo-a2', ts: '2026-07-01T09:10:00Z', actorId: 'demo', actorName: 'Demo User', action: 'project.created',
    targetType: 'project', targetId: DEMO_PROJECT_ID, targetLabel: DEMO_PROJECT.name, subjectUserId: null,
    subjectName: null, projectId: DEMO_PROJECT_ID, projectName: DEMO_PROJECT.name, detail: { name: DEMO_PROJECT.name },
  },
  {
    id: 'demo-a1', ts: '2026-07-01T09:05:00Z', actorId: 'demo', actorName: 'Demo User', action: 'tenant.member.added',
    targetType: 'tenant', targetId: DEMO_TENANT_ID, targetLabel: null, subjectUserId: 'u-marta', subjectName: 'Marta Ruiz',
    projectId: null, projectName: null, detail: { addedUserId: 'u-marta', role: 'MEMBER' },
  },
]

/** `GET /api/activity` for the demo tenant: the kind, person, project and date filters, and the page size. */
function demoActivity(path: string): ActivityPage {
  const query = new URLSearchParams(path.includes('?') ? path.slice(path.indexOf('?') + 1) : '')
  const actions = query.getAll('action')
  const from = query.get('from')
  const to = query.get('to')
  const limit = Number(query.get('limit')) || 50
  const events = DEMO_ACTIVITY
    .filter((e) => actions.length === 0 || actions.includes(e.action))
    .filter((e) => !query.get('actorId') || e.actorId === query.get('actorId'))
    .filter((e) => !query.get('projectId') || e.projectId === query.get('projectId'))
    .filter((e) => !from || e.ts >= from)
    .filter((e) => !to || e.ts < to)
  return { events: events.slice(0, limit), hasMore: events.length > limit, next: null, scope: 'TENANT' }
}

const isDemoProject = (id: string | undefined): id is string => DEMO_PROJECTS.some((p) => p.id === id)

/** The first project's sources: what its products read. */
const RESEARCH_DATASETS = Object.values(DEMO_DATASETS)
  .filter((d) => DEMO_REPOSITORIES.some((r) => r.id === d.repositoryId && r.projectId === DEMO_PROJECT_ID))

/** Resolves one demo-tenant request, or returns {@link DEMO_PASSTHROUGH} for a read this
 *  mock does not model — which then falls through to the real (and, for `demo`, always
 *  unreachable) API. Throws {@link DemoReadOnlyError} for a blocked write. */
export function resolveDemoRequest(path: string, options: RequestLike): unknown {
  const method = options.method ?? 'GET'
  if (isBlockedWrite(path, method)) {
    throw new DemoReadOnlyError()
  }

  const parts = segments(path)
  const body = (options.body ?? {}) as Record<string, unknown>

  // ── Identity & dashboard ────────────────────────────────────────────────
  if (path === '/me') {
    // Typed against `Me` deliberately: this mock had drifted to `id` (the field is
    // `userId`) with `slug`/`joinedAt` missing from the membership, because
    // `resolveDemoRequest` returns `unknown` and nothing checked it. The annotation
    // is what makes the next drift a compile error instead of a demo-only bug.
    const me: Me = {
      userId: 'demo', subject: 'demo', email: 'demo@example.com',
      displayName: 'Demo User', createdAt: '2026-07-01T09:00:00Z',
      tenants: [{
        tenantId: DEMO_TENANT_ID, slug: 'demo-org', name: 'Demo Organization',
        role: 'OWNER', joinedAt: '2026-07-01T09:00:00Z',
      }],
      // Same answer a default deployment gives (aran.cubes.enabled is off), and the only
      // honest one here: this mock models no cubes, so the wizard would reach a passthrough
      // to an API the demo user cannot call.
      features: { cubes: false },
    }
    return me
  }
  if (path === '/dashboard/summary') {
    // Counts and what needs attention, as the server derives them: the demo's three sources are all
    // bootstrapped and enrolled, two alignments are accepted, and each project's schema versions are
    // read off its own version list (the first has v2 promoted; the second, which the visitor only
    // reads, v1 promoted and v2 compiled). The audit lines are `/activity`'s, as in the real backend.
    const summary: DashboardSummary = {
      projects: 2, repositories: 4, datasets: 4, readyDatasets: 4,
      projectSchemas: [
        projectSchemaFrom(DEMO_PROJECT_ID, DEMO_SCHEMA_VERSIONS),
        projectSchemaFrom(DEMO_VIEWER_PROJECT_ID, DEMO_VIEWER_SCHEMA_VERSIONS),
      ],
      enrolledDatasets: 4, acceptedAlignments: 2, attention: [], attentionTotal: 0,
    }
    return summary
  }
  // The organization's members — the owner, and the member the activity log says the owner added —
  // so the project panel's Members section lists who it can add from instead of failing to read a
  // list the scenario never had (C6), and the Activity page's person filter names them (C5). The
  // licence below counts the same list.
  if (path === '/tenant/members') return DEMO_MEMBERS
  if (parts[0] === 'activity' && parts.length === 1) return demoActivity(path)

  // ── Projects ─────────────────────────────────────────────────────────────
  if (path === '/projects') return DEMO_PROJECTS
  if (path === `/projects/${DEMO_PROJECT_ID}/members`) {
    // `ProjectMemberResponse` is (userId, addedAt, role) — not the email/name row this
    // mock used to return, which is `TenantMember`'s shape from a different endpoint.
    const members: ProjectMember[] = [{ userId: 'demo', addedAt: '2026-07-01T09:00:00Z', role: 'ADMIN' }]
    return members
  }
  if (path === `/projects/${DEMO_VIEWER_PROJECT_ID}/members`) {
    const members: ProjectMember[] = [
      { userId: 'u-marta', addedAt: '2026-07-03T10:00:00Z', role: 'ADMIN' },
      { userId: 'demo', addedAt: '2026-07-03T10:01:00Z', role: 'VIEWER' },
    ]
    return members
  }
  if (path === `/tenants/${DEMO_TENANT_ID}/license`) {
    // seatsUsed/seatsAllowed were invented: `LicenseSummary` counts users and projects
    // separately, and TenantSelectView renders both meters off currentUsers/maxUsers and
    // currentProjects/maxProjects — so the old payload drew `undefined / undefined`
    // meters at NaN% width for every demo visitor.
    const license: LicenseSummary = {
      tenantId: DEMO_TENANT_ID, mode: 'database', plan: 'PRO', status: 'ACTIVE', mutationsAllowed: true,
      maxUsers: 10, currentUsers: DEMO_MEMBERS.length,
      maxProjects: 5, currentProjects: DEMO_PROJECTS.length,
      maxStorageBytes: null, storageBytesEstimate: null,
      maxMonthlyEgressBytes: null, egressBytesInWindow: null, egressWindowDays: 30,
      features: ['AUDIT_LOG_EXPORT'], expiresAt: null,
    }
    return license
  }

  // ── Jobs ──────────────────────────────────────────────────────────────────
  // The demo account never creates a job (every submit is a blocked write), so the top bar's
  // jobs list is honestly empty — answered here rather than passed through to an API this
  // identity cannot reach, which would show every demo visitor "Couldn't load jobs".
  if (parts[0] === 'jobs' && parts.length === 1) return []

  // ── Repositories & datasets (reads only — see isBlockedWrite) ────────────
  // The workspace-wide lists (UI Tier C7, J8-F2): every visible project's sources in one read.
  // The demo has two projects, so they are both projects' lists.
  // The kind schema the connector gallery is drawn from (J2-F18), and no Singer taps — a
  // default build's answers, so the register dialog shows its facts rather than a load error.
  if (path === '/repository-types') return DEMO_REPOSITORY_TYPES
  if (path === '/singer-taps') return []
  if (path === '/repositories') return DEMO_REPOSITORIES
  if (path === '/datasets') return Object.values(DEMO_DATASETS)
  if (parts[0] === 'projects' && isDemoProject(parts[1]) && parts[2] === 'repositories') {
    if (parts.length === 3) return demoRepositoriesOf(parts[1])
    if (parts.length >= 4) {
      const repoId = parts[3]
      if (parts[4] === 'scan') {
        return Object.values(DEMO_DATASETS).filter((d) => d.repositoryId === repoId).map((d) => d.name)
      }
      if (parts[4] === 'datasets') {
        const datasets = Object.values(DEMO_DATASETS).filter((d) => d.repositoryId === repoId)
        if (parts.length === 5) return datasets
        // Every demo dataset is an upload, with no upstream to refresh from, so none has a policy.
        // Unanswered, the read left the simulation and failed on every dataset page.
        if (parts.length === 6 && parts[5] === 'refresh-policies') return []
        if (parts.length >= 6) {
          const datasetId = parts[5]
          if (parts[6] === 'preview') return DEMO_PREVIEWS[datasetId] ?? { headers: [], rows: [] }
          if (parts[6] === 'profiles') return DEMO_PROFILES[datasetId] ?? { datasetId, groups: [] }
          if (parts[6] === 'preview-wrapper') return DEMO_PREVIEWS[datasetId] ?? { headers: [], rows: [] }
        }
      }
    }
  }

  // ── Source & schema graphs ────────────────────────────────────────────────
  if (parts[0] === 'graph' && parts[1] === 'source' && parts.length === 3) {
    return DEMO_SOURCE_GRAPHS[parts[2]] ?? { datasetId: parts[2], graphUri: '', tripleCount: 0, empty: true, nodes: [], edges: [] }
  }
  if (parts[0] === 'graph' && parts[1] === 'schema' && parts.length === 3) {
    return DEMO_SCHEMA_GRAPH
  }

  // ── Integration model (read-only — see isBlockedWrite for the writes) ────
  if (parts[0] === 'projects' && parts[1] === DEMO_PROJECT_ID && parts[2] === 'model' && parts.length === 3) {
    return DEMO_MODEL_BUNDLE
  }
  if (parts[0] === 'projects' && parts[1] === DEMO_VIEWER_PROJECT_ID && parts[2] === 'model' && parts.length === 3) {
    return DEMO_VIEWER_MODEL_BUNDLE
  }
  if (parts[0] === 'projects' && parts[1] === DEMO_PROJECT_ID && parts[2] === 'model' && parts[3] === 'validate') {
    return demoValidation()
  }

  // ── Schema versions ──────────────────────────────────────────────────────
  // The list is one project's (?projectId=).
  if (path.split('?')[0] === '/schema/versions') {
    return new URLSearchParams(path.split('?')[1] ?? '').get('projectId') === DEMO_VIEWER_PROJECT_ID
      ? DEMO_VIEWER_SCHEMA_VERSIONS
      : DEMO_SCHEMA_VERSIONS
  }
  if (parts[0] === 'schema' && parts[1] === 'versions' && parts[3] === 'diff') return DEMO_SCHEMA_DIFF
  // What a promote would take with it: the scenario's drafts remove nothing a product or a rule
  // reads, so the answer lists nothing (the visitor cannot promote in the demo anyway).
  if (parts[0] === 'schema' && parts[1] === 'versions' && parts[3] === 'promote-impact') {
    const all = [...DEMO_SCHEMA_VERSIONS, ...DEMO_VIEWER_SCHEMA_VERSIONS]
    const version = all.find((v) => v.id === parts[2])
    if (!version) throw new DemoNotFoundError(`Schema version not found: ${parts[2]}`)
    const active = all.find((v) => v.projectId === version.projectId && v.status === 'ACTIVE')
    return {
      versionId: version.id, versionNumber: version.versionNumber,
      activeVersionNumber: active?.versionNumber ?? null,
      canPromote: version.status === 'DRAFT', promoteRefusal: version.status === 'DRAFT' ? null : `Schema version v${version.versionNumber} is ${version.status}, not a draft, so there is nothing to promote.`,
      products: [], rules: [],
    }
  }

  // ── Data products ─────────────────────────────────────────────────────────
  // What every product reads (UI Tier C1's "Used by"): both demo products join the papers to
  // their authors, so they read both classes and every source of each.
  if (path === '/products/references') {
    const classIris = [IPAPER_IRI, INT_RESEARCHERS_IRI]
    return DEMO_PRODUCTS.map((p) => ({
      productId: p.id, projectId: p.projectId, name: p.name, accessMode: p.accessMode ?? 'MATERIALIZED',
      status: p.status, resolves: true, message: null, classIris, datasetIds: RESEARCH_DATASETS.map((d) => d.id),
    }))
  }
  // The viewer project has built no product yet.
  if (parts[0] === 'projects' && parts[1] === DEMO_VIEWER_PROJECT_ID && parts[2] === 'products' && parts.length === 3) return []
  if (parts[0] === 'projects' && parts[1] === DEMO_PROJECT_ID && parts[2] === 'products') {
    if (parts.length === 3) return DEMO_PRODUCTS
    if (parts.length >= 4) {
      const productId = parts[3]
      if (parts[4] === 'preview') return demoProductPreview(productId)
      // The datasets a product's plan reads, each an upload of the scenario's July copy.
      if (parts[4] === 'sources') {
        return {
          planned: true, reason: null,
          leaves: RESEARCH_DATASETS.map((d) => ({
            datasetId: d.id, datasetName: d.name, repositoryId: d.repositoryId,
            repositoryName: DEMO_REPOSITORIES.find((r) => r.id === d.repositoryId)?.name ?? null,
            projectId: DEMO_PROJECT_ID, access: 'SNAPSHOT', copyAt: '2026-07-02T09:00:00Z', copyHow: 'ATTACHED',
            refreshEverySeconds: null,
          })),
        }
      }
      // Nobody reads a simulation: an honest empty count, not invented readers.
      if (parts[4] === 'usage') return { days: 30, byKind: [], readers: [] }
    }
  }

  // ── Saved worksheets ──────────────────────────────────────────────────────
  // None saved, in any project, and that is the answer rather than a passthrough (which this
  // identity can never reach): the Worksheets panel lists nothing, and saving one is a write
  // isBlockedWrite refuses. Reading one is a 404 — a `/oql?worksheet=…` link, or a binding this
  // browser kept from another session under its per-browser key, is unbound as the server's
  // answer would have it, instead of failing on the network.
  if (parts[0] === 'projects' && parts[2] === 'worksheets') {
    if (parts.length === 3) {
      const none: WorksheetSummary[] = []
      return none
    }
    if (parts.length === 4) {
      throw new DemoNotFoundError('This worksheet does not exist in the demo — the demo account has no saved worksheets.')
    }
  }

  // ── Cubes ─────────────────────────────────────────────────────────────────
  // The demo scenario has no cubes, and that is the answer rather than a passthrough:
  // an unmodelled read falls through to a real API this identity can never reach, so
  // ProductsView's cubes section would render a network error to every demo visitor.
  // Creating one is a write, already rejected by isBlockedWrite.
  if (parts[0] === 'projects' && isDemoProject(parts[1]) && parts[2] === 'cubes') {
    if (parts.length === 3) return []
    if (parts[3] === 'evidence') {
      const evidence: CubeEvidence = { classes: [], edges: [] }
      return evidence
    }
  }

  // ── Operators: query-engine (any op) and join-discovery's "discover" only ──
  if (parts[0] === 'operators' && parts[2] === 'invoke') {
    return demoOperatorInvoke(parts[1], body as { operation?: string; parameters?: Record<string, string> })
  }

  return DEMO_PASSTHROUGH
}

function demoProductPreview(productId: string) {
  if (productId === 'prod-demo-1') {
    return {
      // A product's columns are the names its query gave them, never IRIs.
      headers: ['title', 'year', 'name', 'hIndex'],
      headerNames: ['title', 'year', 'name', 'hIndex'],
      rows: [
        ['Open Data Integration at Scale', 2024, 'James Chen', 24],
        ['Ontology-Based Data Integration: A Decade of Progress', 2020, 'James Chen', 24],
        ['Federated Query Processing over Heterogeneous RDF Graphs', 2022, 'Maria Garcia', 18],
        ['Knowledge Base Construction from Web Tables', 2021, 'Mei Liu', 17],
      ],
      rowCount: 4, truncated: false, elapsedMs: 38,
    }
  }
  return {
    headers: ['title', 'name', 'affiliation'],
    headerNames: ['title', 'name', 'affiliation'],
    rows: [
      ['Open Data Integration at Scale', 'Carlos Ruiz', 'UPC'],
      ['Declarative Data Integration with Denial Constraints', 'Maria Garcia', 'UPC'],
    ],
    rowCount: 2, truncated: false, elapsedMs: 31,
  }
}

// ── query-engine / join-discovery operator invocations ─────────────────────

/**
 * Mirrors the demo's `optimizedPlan` string above (`EnumerableProject` over an
 * `EnumerableHashJoin` of two `EnumerableTableScan`s) as a `PlanShape.Node` tree, so the
 * plan view's structured render matches the plain-text plan a demo user can already see.
 */
const DEMO_PLAN_SHAPE = {
  kind: 'PROJECT',
  detail: 'title, name',
  inputs: [
    {
      kind: 'JOIN',
      detail: 'inner, authorId = researcherId',
      inputs: [
        { kind: 'SCAN', detail: 'int_IPaper, access=MATERIALIZED', inputs: [] },
        { kind: 'SCAN', detail: 'int_Int_researchers, access=MATERIALIZED', inputs: [] },
      ],
    },
  ],
}

/**
 * The demo planner's account (the Plan tab's planning line, audit §4.3 S6): never degraded — the
 * demo produces no placement, degradation or real errors, so no screenshot of those states counts
 * as evidence (§4.6). The budget is the shipped default, `ARAN_PLANNER_PRODUCTION_BUDGET`.
 */
const DEMO_PLANNING = {
  productions: 214, budget: 50_000, elapsedMillis: 18, degradation: 'NONE', tripped: null, productionsByRule: {},
}

/** The plan a demo query would have, built from the same scans "Sources read" lists, so the two agree. */
function demoPlanShapeFor(queryText: string) {
  const scans = demoScansFor(queryText).map((sc) => ({ kind: 'SCAN', detail: `${sc.view}, access=${sc.access}`, inputs: [] }))
  const body = scans.length > 1
    ? { kind: 'JOIN', detail: 'inner, authorId = researcherId', inputs: scans }
    : scans[0]
  return { kind: 'PROJECT', detail: demoQueryResult(queryText).headerNames.join(', '), inputs: [body] }
}

/**
 * What a rebuild of the demo model would produce (UI Tier C2's check, J4-P5): the two integrated
 * classes v2 already serves, from the scenario's own accepted alignments — nothing deferred.
 */
function demoValidation(): ModelValidation {
  const accepted = DEMO_MODEL_BUNDLE.mappings.filter((m) => m.status === 'ACCEPTED')
  return {
    status: 'ok', errorCode: null, message: null,
    integratedClasses: [
      { iri: IPAPER_IRI, name: 'IPaper', sourceClasses: [sourceClassIri(DEMO_DATASET.acm, 'acm_papers'), sourceClassIri(DEMO_DATASET.semantic, 'semantic_papers')] },
      { iri: INT_RESEARCHERS_IRI, name: 'Int_researchers', sourceClasses: [sourceClassIri(DEMO_DATASET.researchers, 'researchers')] },
    ],
    appliedMappingIds: accepted.map((m) => m.id),
    deferred: [],
  }
}

function demoOperatorInvoke(operatorId: string, body: { operation?: string; parameters?: Record<string, string> }): unknown {
  const op = body.operation
  const params = body.parameters ?? {}

  if (operatorId === 'join-discovery' && op === 'discover') {
    const threshold = Number(params.threshold ?? '0')
    const candidates = demoJoinCandidates(
      params.datasetIdA ?? '', params.datasetIdB ?? '',
      params.method === 'ml' ? 'ml' : 'exact',
      Number.isFinite(threshold) ? threshold : 0,
    )
    return { success: true, data: { candidates: JSON.stringify(candidates) } }
  }
  if (operatorId !== 'query-engine') {
    // Only reachable if isBlockedWrite's allowlist and this dispatcher ever disagree —
    // fail closed rather than silently invent a payload for an unmodeled operator.
    throw new DemoReadOnlyError()
  }

  if (op === 'catalog') return { success: true, data: { catalog: JSON.stringify(demoCatalog()) } }
  // The tier chip on accepted joins (J4-F17): the demo declares no keys, so every join reads as
  // the hypothesis it is — the same evidence the demo cubes route already answers.
  if (op === 'cube-evidence') return { success: true, data: { status: 'ok', evidence: JSON.stringify({ classes: [], edges: [] }) } }
  if (op === 'explain') return { success: true, data: { ddl: JSON.stringify(demoDdl()) } }
  // J4-F4's count is over real rows; the demo has none to count, and says so rather than invent one.
  if (op === 'constraint-impact') {
    return { success: true, data: { status: 'not-active', reason: 'The demo does not count rows: on a running stack this says how many rows break the rule and how many it cannot decide because a column is NULL; both are set aside in the quarantine view.' } }
  }
  // A name the scenario does not have is refused as the planner refuses it (J1-F5). The raw SQL
  // tier ('run') is not OQL and is not checked: it is canned like the rest.
  if (op === 'check-oql' || op === 'rewrite-oql' || op === 'run-oql') {
    const refusal = demoOqlRefusal(params.oql ?? '', demoCatalog())
    if (refusal) throw refusal
  }
  if (op === 'check-oql') {
    // W-B1's stub. Past the name check above, which is all it can know, it never refuses: the demo
    // produces no real errors, so a check says "names and shape checked" and describes the
    // columns the pattern-matched result would carry.
    const oql = params.oql ?? ''
    const scans = demoScansFor(oql)
    return {
      success: true,
      data: {
        status: 'ok',
        columns: JSON.stringify(demoColumnsFor(oql)),
        classes: JSON.stringify(scans.map((s) => ({ iri: s.classIri, name: (s.classIri ?? '').slice(GLOBAL_NS.length) }))),
        datasetIds: JSON.stringify(scans.flatMap((s) => DEMO_CLASS_DATASETS[s.classIri ?? ''] ?? [])),
      },
    }
  }
  if (op === 'rewrite-oql') {
    const oql = params.oql ?? ''
    return {
      success: true,
      data: {
        sql: demoSqlFor(oql),
        logicalPlan: 'LogicalProject(...)\n  LogicalJoin(...)\n    LogicalTableScan(int_IPaper)\n    LogicalTableScan(int_Int_researchers)',
        optimizedPlan: 'EnumerableProject(...)\n  EnumerableHashJoin(...)\n    EnumerableTableScan(int_IPaper)\n    EnumerableTableScan(int_Int_researchers)',
        // Real rewrite-oql's operator response is a Map<String,String>, so planShape is a
        // JSON-encoded STRING field there — mirror that encoding rather than a bare object.
        planShape: JSON.stringify(DEMO_PLAN_SHAPE),
        planShapeText: 'PROJECT[title, name]\n  JOIN[inner, authorId = researcherId]\n    SCAN[int_IPaper, access=MATERIALIZED]\n    SCAN[int_Int_researchers, access=MATERIALIZED]',
        // W-B3/W-B7: JSON-encoded strings, as the real rewrite-oql's Map<String,String> sends them.
        columns: JSON.stringify(demoColumnsFor(oql)),
        scans: JSON.stringify(demoScansFor(oql)),
        planning: JSON.stringify(DEMO_PLANNING),
      },
    }
  }
  if (op === 'run' || op === 'run-oql') {
    const queryText = params.sql ?? params.oql ?? ''
    const result = demoQueryResult(queryText, op === 'run' ? 'sql' : 'oql')
    // Typed columns and scans are OQL-only on the real backend: raw `run` has no planner to ask.
    // The plan, its planning account and the scans travel with an OQL run, so the result pane's
    // Plan and Sources read tabs show the demo's own plan after a Run (S6), not "not reported".
    const payload = op === 'run-oql'
      ? {
        ...result,
        columns: demoColumnsFor(queryText),
        scans: demoScansFor(queryText),
        planShape: demoPlanShapeFor(queryText),
        logicalPlan: 'LogicalProject(...)\n  LogicalTableScan(...)',
        optimizedPlan: 'EnumerableProject(...)\n  EnumerableTableScan(...)',
        planning: DEMO_PLANNING,
      }
      : result
    return { success: true, data: { sql: demoSqlFor(queryText), result: JSON.stringify(payload) } }
  }
  // materialize-oql / preview-parquet / validate-constraint are internal-only (never invoked from
  // the frontend); anything else reaching here is a write the query-engine manifest wouldn't call
  // read-only.
  throw new DemoReadOnlyError()
}

const XSD = 'http://www.w3.org/2001/XMLSchema#'

/** Which demo datasets feed each integrated class — the catalog's sources, in order. */
const DEMO_CLASS_DATASETS: Record<string, string[]> = {
  [IPAPER_IRI]: [DEMO_DATASET.acm, DEMO_DATASET.semantic],
  [INT_RESEARCHERS_IRI]: [DEMO_DATASET.researchers],
}

/**
 * One catalog column with W-B4's types. `sqlType` is the class-wide type the real engine widens
 * to: a property only one of IPaper's two sources supplies (venue, citation_count) is NULL-padded
 * in the other, so it widens to VARCHAR exactly as `XsdTypes.widenedType` would.
 */
function col(globalName: string, source: string, xsd: string | null, sqlType: string): CatalogColumn {
  return { global: `${GLOBAL_NS}${globalName}`, globalName, source, xsd: xsd ? `${XSD}${xsd}` : null, sqlType }
}

/** W-B4's per-source facts: every demo source is an uploaded file served from its lake copy. */
function demoSourceFacts(datasetId: string) {
  return { datasetName: DEMO_DATASETS[datasetId]?.name ?? null, access: 'MATERIALIZED' as const, dualAccess: false, copyRefreshedAt: null }
}

/**
 * The relations a demo query reads (W-B7), in the same whole-class `int_` form the demo plan
 * tree draws — so "Sources read" and the plan never disagree inside the demo.
 */
function demoScansFor(queryText: string): PlanScan[] {
  const t = queryText.toUpperCase()
  const scans: PlanScan[] = []
  if (t.includes('IPAPER') || !t.includes('INT_RESEARCHERS')) {
    scans.push({ view: 'int_IPaper', classIri: IPAPER_IRI, datasetId: null, access: 'MATERIALIZED' })
  }
  if (t.includes('INT_RESEARCHERS') || t.includes('HASAUTHOR')) {
    scans.push({ view: 'int_Int_researchers', classIri: INT_RESEARCHERS_IRI, datasetId: null, access: 'MATERIALIZED' })
  }
  return scans
}

/**
 * W-B3's typed columns for the pattern-matched demo result: typed off the first non-null value, and
 * NAMED as the real engine names them — from the row type, the same strings as `headers`, never
 * the local `headerNames`. A demo that named them
 * locally let a pane that matched by name look right here and be wrong against the engine.
 */
function demoColumnsFor(queryText: string): ResultColumn[] {
  const result = demoQueryResult(queryText)
  return result.headers.map((name, i) => {
    const sample = result.rows.map((r) => r[i]).find((v) => v !== null && v !== undefined)
    if (typeof sample === 'number') {
      return Number.isInteger(sample)
        ? { name, typeName: 'BIGINT', jdbcType: -5 }
        : { name, typeName: 'DOUBLE', jdbcType: 8 }
    }
    return { name, typeName: 'VARCHAR', jdbcType: 12 }
  })
}

function demoCatalog(): QueryCatalog {
  return {
    empty: false,
    schemaVersionId: 'v2',
    versionNumber: 2,
    classes: [
      {
        iri: IPAPER_IRI, name: 'IPaper', intView: 'int_IPaper',
        rowCount: 55, enforcedConstraintCount: 2,
        sources: [
          { datasetId: DEMO_DATASET.acm, wrapperSql: DEMO_DATASETS[DEMO_DATASET.acm].wrapperSql ?? '', intView: 'int_IPaper', rowCount: 40,
            ...demoSourceFacts(DEMO_DATASET.acm), columns: [
            col('pid', 'paper_id', 'string', 'VARCHAR'),
            col('title', 'title', 'string', 'VARCHAR'),
            col('year', 'year', 'integer', 'BIGINT'),
            col('venue', 'venue', 'string', 'VARCHAR'),
            col('authorId', 'author_id', 'string', 'VARCHAR'),
          ] },
          { datasetId: DEMO_DATASET.semantic, wrapperSql: DEMO_DATASETS[DEMO_DATASET.semantic].wrapperSql ?? '', intView: 'int_IPaper', rowCount: 15,
            ...demoSourceFacts(DEMO_DATASET.semantic), columns: [
            col('pid', 'doi', 'string', 'VARCHAR'),
            col('title', 'title', 'string', 'VARCHAR'),
            col('year', 'year', 'integer', 'BIGINT'),
            col('citation_count', 'citation_count', 'integer', 'VARCHAR'),
            col('authorId', 'authors', 'string', 'VARCHAR'),
          ] },
        ],
      },
      {
        iri: INT_RESEARCHERS_IRI, name: 'Int_researchers', intView: 'int_Int_researchers',
        rowCount: 20, enforcedConstraintCount: 1,
        sources: [
          { datasetId: DEMO_DATASET.researchers, wrapperSql: DEMO_DATASETS[DEMO_DATASET.researchers].wrapperSql ?? '', intView: 'int_Int_researchers', rowCount: 20,
            ...demoSourceFacts(DEMO_DATASET.researchers), columns: [
            col('researcherId', 'researcher_id', 'string', 'VARCHAR'),
            col('name', 'full_name', 'string', 'VARCHAR'),
            col('affiliation', 'affiliation', 'string', 'VARCHAR'),
            col('country', 'country', 'string', 'VARCHAR'),
            col('hIndex', 'h_index', 'integer', 'BIGINT'),
          ] },
        ],
      },
    ],
    joinProperties: [
      // No demo source declares a key, so the one join is the hypothesis every accepted join is.
      { iri: HAS_AUTHOR_IRI, name: 'hasAuthor', leftClass: 'IPaper', rightClass: 'Int_researchers', leftCol: 'authorId', rightCol: 'researcherId', tier: 'HYPOTHESIS' },
    ],
    objectProperties: [],
  }
}

/** `Names.sqlName`'s rule for a dataset id in a view name (`ds-acm` becomes `ds_acm`). */
const viewName = (id: string): string => id.replace(/[^a-zA-Z0-9_]/g, '_')

/**
 * The wrapper's own text, as the engine builds it: `${SNAPSHOT}` bound to the dataset's `src_`
 * view. Derived from the one place the demo's wrappers live (`DEMO_DATASETS[…].wrapperSql`, which
 * the Wrapper tab shows too), so the Plan view cannot show a wrapper the Wrapper tab does not
 * contain — it once showed renames (`paper_id AS pid`) the wrapper never had (C6 review). The
 * renames belong one layer up, in the member's `u_` view, as in the engine.
 */
function demoWrapperView(datasetId: string, classView: string): string {
  const ds = viewName(datasetId)
  const wrapper = (DEMO_DATASETS[datasetId].wrapperSql ?? '').split('${SNAPSHOT}').join(`src_${ds}`)
  return `CREATE VIEW w_${ds}_${classView} AS ${wrapper};`
}

function demoDdl(): string[] {
  const acm = viewName(DEMO_DATASET.acm)
  const semantic = viewName(DEMO_DATASET.semantic)
  const researchers = viewName(DEMO_DATASET.researchers)
  return [
    `CREATE VIEW src_${acm} AS SELECT * FROM read_csv_auto('snapshot://snap-acm-1');`,
    `CREATE VIEW src_${semantic} AS SELECT * FROM read_json_auto('snapshot://snap-semantic-1');`,
    `CREATE VIEW src_${researchers} AS SELECT * FROM read_json_auto('snapshot://snap-researchers-1');`,
    demoWrapperView(DEMO_DATASET.acm, 'IPaper'),
    demoWrapperView(DEMO_DATASET.semantic, 'IPaper'),
    // Each member projects the class's columns, NULL where its source has none.
    `CREATE VIEW u_${acm}_IPaper AS SELECT paper_id AS pid, title, year, venue, NULL AS citation_count, author_id AS "authorId" FROM w_${acm}_IPaper;`,
    `CREATE VIEW u_${semantic}_IPaper AS SELECT doi AS pid, title, year, NULL AS venue, citation_count, author AS "authorId" FROM w_${semantic}_IPaper;`,
    `CREATE VIEW int_IPaper AS SELECT * FROM u_${acm}_IPaper UNION ALL SELECT * FROM u_${semantic}_IPaper;`,
    demoWrapperView(DEMO_DATASET.researchers, 'Int_researchers'),
    `CREATE VIEW u_${researchers}_Int_researchers AS SELECT researcher_id AS "researcherId", full_name AS name, affiliation, country, h_index AS "hIndex" FROM w_${researchers}_Int_researchers;`,
    `CREATE VIEW int_Int_researchers AS SELECT * FROM u_${researchers}_Int_researchers;`,
  ]
}

function demoSqlFor(queryText: string): string {
  const t = queryText.toUpperCase()
  if (t.includes('HASAUTHOR') || t.includes('INT_RESEARCHERS')) {
    return 'SELECT p."title", p."year", r."name", r."affiliation" FROM int_IPaper p JOIN int_Int_researchers r ON p."authorId" = r."researcherId"'
  }
  return 'SELECT * FROM int_IPaper'
}

/**
 * Pattern-matches the same query text `demo/seminar/DEMO.md` walks through (Q1–Q6, A1–A5, and the
 * SQL-mode aggregates) so typing any of that script's queries in the workbench returns the exact
 * row shape the script describes — the query workbench half of "showcase many different scenarios".
 */
function demoQueryResult(queryText: string, tier: 'oql' | 'sql' = 'oql') {
  const t = queryText.toUpperCase()
  let headers: string[]
  let headerNames: string[]
  let rows: (string | number | null)[][]

  if (t.includes('COUNT') || t.includes('AVG')) {
    // A grouped result follows its SELECT list: a key is named by its property's local name,
    // as the engine names it, never by the property IRI.
    if (t.includes('AFFILIATION')) {
      headers = ['affiliation', 'paper_count']
      headerNames = ['affiliation', 'paper_count']
      rows = [['UPC', 8], ['MIT', 3], ['CMU', 4], ['Oxford', 2]]
    } else if (t.includes('COUNTRY')) {
      headers = ['country', 'avg_h_index', 'researcher_count']
      headerNames = ['country', 'avg_h_index', 'researcher_count']
      rows = [['USA', 22.5, 2], ['UK', 15.0, 2], ['Spain', 12.5, 2], ['Portugal', 6.7, 3]]
    } else if (t.includes('YEAR')) {
      headers = ['year', 'papers']
      headerNames = ['year', 'papers']
      rows = [[2020, 4], [2021, 5], [2022, 6], [2023, 8], [2024, 7]]
    } else {
      headers = ['name', 'paper_count']
      headerNames = ['name', 'paper_count']
      rows = [['Maria Garcia', 7], ['David Kim', 5], ['Emma Wilson', 4]]
    }
  } else if (t.includes('HASAUTHOR') || t.includes('INT_RESEARCHERS')) {
    if (t.includes('UPC')) {
      headers = [`${GLOBAL_NS}title`, `${GLOBAL_NS}year`, `${GLOBAL_NS}name`]
      headerNames = ['title', 'year', 'name']
      rows = [
        ['Federated Query Processing over Heterogeneous RDF Graphs', 2022, 'Maria Garcia'],
        ['Open Data Integration at Scale', 2024, 'Carlos Ruiz'],
        ['Efficient SPARQL Query Optimisation via Cost Models', 2021, 'Maria Garcia'],
        ['Declarative Data Integration with Denial Constraints', 2024, 'Maria Garcia'],
      ]
    } else if (t.includes('2023') || t.includes('2024')) {
      headers = [`${GLOBAL_NS}title`, `${GLOBAL_NS}name`, `${GLOBAL_NS}affiliation`]
      headerNames = ['title', 'name', 'affiliation']
      rows = [
        ['Open Data Integration at Scale', 'Carlos Ruiz', 'UPC'],
        ['Declarative Data Integration with Denial Constraints', 'Maria Garcia', 'UPC'],
      ]
    } else if (t.includes('15')) {
      headers = [`${GLOBAL_NS}title`, `${GLOBAL_NS}year`, `${GLOBAL_NS}name`, `${GLOBAL_NS}hIndex`]
      headerNames = ['title', 'year', 'name', 'hIndex']
      rows = [
        ['Knowledge Base Construction from Web Tables', 2021, 'Mei Liu', 17],
        ['Declarative Data Integration with Denial Constraints', 2024, 'Maria Garcia', 18],
      ]
    } else if (t.includes('PORTUGAL')) {
      headers = [`${GLOBAL_NS}name`, `${GLOBAL_NS}title`, `${GLOBAL_NS}year`]
      headerNames = ['name', 'title', 'year']
      rows = [
        ['Ana Silva', 'Scalable Ontology Alignment Using Neural Embeddings', 2023],
        ['Pedro Martins', 'Conflict Resolution in Heterogeneous Knowledge Bases', 2022],
      ]
    } else {
      headers = [`${GLOBAL_NS}title`, `${GLOBAL_NS}name`, `${GLOBAL_NS}affiliation`]
      headerNames = ['title', 'name', 'affiliation']
      rows = [
        ['Federated Query Processing over Heterogeneous RDF Graphs', 'Maria Garcia', 'UPC'],
        ['Open Data Integration at Scale', 'James Chen', 'MIT'],
      ]
    }
  } else {
    // OQL's star over one class names each column by the property's local name; raw SQL over
    // int_IPaper answers under the view's own column names, the full property IRIs.
    headerNames = ['pid', 'title', 'year', 'authorId', 'venue', 'citation_count']
    headers = tier === 'sql' ? headerNames.map((n) => `${GLOBAL_NS}${n}`) : [...headerNames]
    rows = [
      ['ACM001', 'Federated Query Processing over Heterogeneous RDF Graphs', 2022, 'R001', 'ISWC', null],
      ['ACM002', 'Open Data Integration at Scale', 2024, 'R002', 'VLDB', null],
      ['10.1145/SS001', 'Ontology-Based Data Integration: A Decade of Progress', 2020, 'R002', null, 143],
      ['10.1145/SS002', 'Reasoning over Federated Knowledge Graphs', 2021, 'R001', null, 89],
    ]
  }

  // OQL names every projected column by its local name or its alias, joins included; only raw
  // SQL over the int_ views answers under the views' own column names, the property IRIs.
  if (tier === 'oql') headers = [...headerNames]
  return { headers, headerNames, rows, rowCount: rows.length, truncated: false, elapsedMs: 42 }
}
