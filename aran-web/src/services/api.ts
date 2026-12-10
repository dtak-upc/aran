import { ensureFreshToken } from './keycloak'
import { isFailure, isTerminal } from '@/lib/jobs'
import type { ApiTokenSummary, CreatedApiToken, TenantMember, ProjectMember, ProjectRole, CreatedTenantMember, RemovedTenantMember, LicenseSummary, Me, Project, DataRepository, RepositoryInput, RepositoryKindSpec, ConnectionTestResult, RelationalEngineInfo, SingerTapInfo, OperatorResult, JobStarted, Dataset, DatasetCreated, DatasetPreview, DatasetProfiles, DatasetRefreshPolicy, DashboardSummary, SourceGraph, SchemaGraph, PromotedVersion, PromotedRun, QueryCatalog, QueryRunResult, OqlRewriteResult, OqlCheck, OqlCheckClass, OqlCheckData, ResultColumn, Job, IntegrationModelBundle, ModelSource, WrapperCheck, ModelMapping, ModelConstraint, MappingKind, MappingStatus, ModelValidation, JoinSuggestionInput, ConstraintImpact, SchemaVersion, SchemaDiff, PromoteImpact, DataProduct, ProductAccessMode, ProductReference, ProductSources, ProductUsage, Worksheet, WorksheetSummary, SaveWorksheetBody, CubeDto, CubeEvidence, CreateCubeRequest, DriftReport, DriftRepairResult, TenantOverview, AdminTokenSummary, ActivityPage, ActivityQuery, StorageReport, SystemStatus, DeploymentSettings } from './types'
import { isDemoUser } from './demo/demoInterceptor'
import {
  ApiError, authorizedFetch, deliver, filenameFrom, networkError, postMultipart, request, rowCountHeader, stoppedDownload,
  type Deadline, type DownloadOptions, type UploadOptions,
} from './http'

/**
 * REST API client for the aran-application backend.
 *
 * The tenant a request acts within is resolved server-side from the caller's
 * `membership` row, not from anything the client sends and not from a token
 * claim — see `IdentityService.soleMembership`. The frontend therefore does NOT send a
 * tenant header; one would be ignored.
 *
 * There is no tenant switcher because a user belongs to exactly one tenant
 * (enforced by `uq_membership_user`). Someone needing two tenants holds two
 * Aran users, as with Google accounts. This is a product decision, not a
 * missing Keycloak feature — do not add a switcher without reading that design
 * note first.
 */

/** How often `jobEvents` polls when the event stream is unavailable. */
export const JOB_POLL_INTERVAL_MS = 1500
/** Consecutive failed polls (≈ one minute) after which `jobEvents` reports the job lost. */
export const JOB_POLL_MAX_FAILURES = 40

/**
 * POST /api/operators/query-engine/invoke for a given operation, returning the
 * raw response envelope. A rejected invocation answers 422 with an
 * OperatorResult body ({success:false, errorCode, errorMessage}) which the
 * request helper parks in `problem`; we rethrow with that operator message as
 * the ApiError message so the UI shows "No active global schema…" etc. rather
 * than a generic 422. Callers pull the payload out of the returned `data`.
 */
async function invokeQueryEngine<T>(
  operation: string,
  parameters: Record<string, string>,
  opts: { deadline: Deadline; signal?: AbortSignal },
): Promise<T> {
  try {
    return await request<T>('/operators/query-engine/invoke', {
      method: 'POST',
      body: { operation, parameters },
      deadline: opts.deadline,
      signal: opts.signal,
      // Every query-engine operation the SPA sends is a read.
      readOnly: true,
    })
  } catch (e) {
    if (e instanceof ApiError && e.problem?.errorMessage) {
      throw e.withMessage(e.problem.errorMessage)
    }
    throw e
  }
}

/** `path` with `params` as its query string — and no bare `?` when there are none. */
function withQuery(path: string, params: URLSearchParams): string {
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

/** A query-engine run's parameters with the page's `offset`; the first page sends none. */
function withOffset(params: Record<string, string>, offset: number | undefined): Record<string, string> {
  if (typeof offset === 'number' && Number.isFinite(offset) && offset > 0) params.offset = String(offset)
  return params
}

/** The query string for `/activity` and `/activity/export`: repeated `action`, the rest as given. */
function activityParams(query: ActivityQuery & { before?: string | null; limit?: number }): URLSearchParams {
  const params = new URLSearchParams()
  for (const action of query.actions ?? []) params.append('action', action)
  if (query.actorId) params.set('actorId', query.actorId)
  if (query.projectId) params.set('projectId', query.projectId)
  if (query.from) params.set('from', query.from)
  if (query.to) params.set('to', query.to)
  if (query.before) params.set('before', query.before)
  if (query.limit) params.set('limit', String(query.limit))
  return params
}

export const api = {
  /** GET /api/me — current user + the tenants they can act within. */
  me(): Promise<Me> {
    return request<Me>('/me')
  },

  /** GET /api/projects — projects visible to the user in the JWT's tenant. */
  listProjects(): Promise<Project[]> {
    return request<Project[]>('/projects')
  },

  /** POST /api/projects — create a project; caller becomes creator + first member. */
  createProject(name: string, description: string, color?: string, privacy?: string): Promise<Project> {
    return request<Project>('/projects', {
      method: 'POST',
      body: { name, description, color, privacy },
    })
  },

  /** GET /api/projects/{id}/members — the project's members and their roles. */
  listProjectMembers(projectId: string): Promise<ProjectMember[]> {
    return request<ProjectMember[]>(`/projects/${projectId}/members`)
  },

  /**
   * POST /api/projects/{id}/members — a project admin or an organization owner; the user must
   * belong to the organization. Without a role the server makes them a viewer.
   */
  addProjectMember(projectId: string, userId: string, role?: ProjectRole): Promise<ProjectMember> {
    return request<ProjectMember>(`/projects/${projectId}/members`, {
      method: 'POST', body: role ? { userId, role } : { userId }, changes: 'members',
    })
  },

  /** PATCH /api/projects/{id}/members/{userId} — a project admin or an organization owner. */
  setProjectMemberRole(projectId: string, userId: string, role: ProjectRole): Promise<ProjectMember> {
    return request<ProjectMember>(`/projects/${projectId}/members/${userId}`, {
      method: 'PATCH', body: { role }, changes: 'members',
    })
  },

  /**
   * DELETE /api/projects/{id}/members/{userId} — a project admin or an organization owner; the
   * project's last admin cannot be removed (409).
   */
  removeProjectMember(projectId: string, userId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/members/${userId}`, { method: 'DELETE', changes: 'members' })
  },

  /** GET /api/tenants/{id}/license — entitlements + current usage. */
  getLicense(tenantId: string): Promise<LicenseSummary> {
    return request<LicenseSummary>(`/tenants/${tenantId}/license`)
  },

  /**
   * GET /api/relational-engines — which database engines this build can federate or extract
   * from, and which ports to prefill. Static for a given build.
   */
  listRelationalEngines(): Promise<RelationalEngineInfo[]> {
    return request<RelationalEngineInfo[]>('/relational-engines')
  },

  /**
   * GET /api/repository-types — every repository kind with its capabilities, maturity and the
   * settings it takes (J2-F18). A constant of the build plus one per-instance fact (whether any
   * Singer tap is configured), so a page reads it once.
   */
  listRepositoryTypes(): Promise<RepositoryKindSpec[]> {
    return request<RepositoryKindSpec[]>('/repository-types')
  },

  /** GET /api/projects/{projectId}/repositories — list registered repositories. */
  listRepositories(projectId: string): Promise<DataRepository[]> {
    return request<DataRepository[]>(`/projects/${projectId}/repositories`)
  },

  /**
   * GET /api/repositories — every repository of every project the caller can see, in one read
   * (UI audit J8-F2; the per-project route's shape, `projectId` included, each with its last
   * recorded check). The workspace lists read this instead of one request per project.
   */
  listVisibleRepositories(): Promise<DataRepository[]> {
    return request<DataRepository[]>('/repositories')
  },

  /**
   * GET /api/datasets — every dataset of every repository the caller can see, in one read (J8-F2;
   * the per-repository route's shape, joined to its repository by `repositoryId`).
   */
  listVisibleDatasets(): Promise<Dataset[]> {
    return request<Dataset[]>('/datasets')
  },

  /** POST /api/projects/{projectId}/repositories — register a repository. */
  createRepository(projectId: string, repo: RepositoryInput): Promise<DataRepository> {
    return request<DataRepository>(`/projects/${projectId}/repositories`, {
      method: 'POST',
      changes: 'sources',
      body: repo,
    })
  },

  /** PUT /api/projects/{projectId}/repositories/{repositoryId} — update an existing repository. */
  updateRepository(projectId: string, repoId: string, repo: RepositoryInput): Promise<DataRepository> {
    return request<DataRepository>(`/projects/${projectId}/repositories/${repoId}`, {
      method: 'PUT',
      changes: 'sources',
      body: repo,
    })
  },

  /** DELETE /api/projects/{projectId}/repositories/{repositoryId} — remove a repository. */
  deleteRepository(projectId: string, repoId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/repositories/${repoId}`, {
      method: 'DELETE',
      changes: 'sources',
    })
  },

  /**
   * POST /api/projects/{projectId}/repositories/test-connection — test settings that are not
   * saved yet (the register dialog). A masked credential is refused, never dialed: a SAVED
   * repository is tested with `testStoredConnection`. The long deadline rather than the default: a
   * first test of an engine downloads its JDBC driver (J2-F19).
   */
  testConnection(projectId: string, repo: RepositoryInput): Promise<ConnectionTestResult> {
    return request<ConnectionTestResult>(`/projects/${projectId}/repositories/test-connection`, {
      method: 'POST',
      body: repo,
      deadline: 'long',
      readOnly: true,
    })
  },

  /**
   * POST /api/projects/{projectId}/repositories/{repoId}/test-connection — test the STORED
   * repository with its stored credentials (UI audit J2-F1). Without `edits`: the repository as
   * saved, recorded server-side as its last check. With `edits` (the edit dialog's form, masked
   * fields and all): those settings, each masked credential taken from storage — never sent as
   * a password. A kept credential aimed at a new host is refused (400), as a save would be.
   */
  testStoredConnection(projectId: string, repoId: string, edits?: RepositoryInput): Promise<ConnectionTestResult> {
    return request<ConnectionTestResult>(`/projects/${projectId}/repositories/${repoId}/test-connection`, {
      method: 'POST',
      body: edits,
      deadline: 'long',
      readOnly: true,
    })
  },

  /** GET /api/projects/{projectId}/repositories/{repositoryId}/datasets — list registered datasets. */
  listDatasets(projectId: string, repoId: string): Promise<Dataset[]> {
    return request<Dataset[]>(`/projects/${projectId}/repositories/${repoId}/datasets`)
  },

  /**
   * POST /api/projects/{projectId}/repositories/{repositoryId}/datasets — register a dataset with
   * no file. A table a federated repository reads live comes back `PENDING` with the id of its
   * bootstrap job, as an upload does; anything else has `bootstrapJobId: null`.
   */
  createDataset(projectId: string, repoId: string, dataset: { name: string; description: string; displayLabel?: string | null }): Promise<DatasetCreated> {
    return request<DatasetCreated>(`/projects/${projectId}/repositories/${repoId}/datasets`, {
      method: 'POST',
      changes: 'sources',
      body: dataset,
      deadline: 'long',
    })
  },

  /**
   * POST /api/projects/{projectId}/repositories/{repositoryId}/datasets — register a dataset with file.
   *
   * The dataset comes back `PENDING`: bootstrapping runs as a job, and
   * `bootstrapJobId` is how to watch it (`jobEvents`) rather than guess.
   */
  async createDatasetWithFile(
    projectId: string,
    repoId: string,
    dataset: { name: string; description: string; displayLabel?: string | null },
    file: File,
    opts: UploadOptions = {},
  ): Promise<DatasetCreated> {
    const formData = new FormData()
    formData.append('dataset', JSON.stringify(dataset))
    formData.append('file', file)
    return postMultipart<DatasetCreated>(`/api/projects/${projectId}/repositories/${repoId}/datasets`, formData, opts)
  },

  /**
   * POST …/datasets/{datasetId}/versions — upload a new version of an uploaded dataset (J2-F23).
   *
   * Answers with the job that checks the new file's schema BEFORE attaching it: when nothing
   * mapped breaks it applies like an upload; when something would, the version is held for
   * review and the job SUCCEEDS with `held: 'true'` in its result (`awaitsDecision`) — the dataset
   * keeps serving its current copy and reads DRIFTED. Refused (409 `DATASET_BUSY`, …) for a dataset
   * read live, one refreshed from an upstream, one still bootstrapping, or one another new
   * version is being checked, applied or discarded on, before a byte is uploaded.
   */
  uploadDatasetVersion(projectId: string, repoId: string, datasetId: string, file: File, opts: UploadOptions = {}): Promise<JobStarted> {
    const formData = new FormData()
    formData.append('file', file)
    return postMultipart<JobStarted>(
      `/api/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/versions`, formData, opts)
  },

  /**
   * POST …/versions/pending/apply — apply the version held for review, with the drift gate
   * overridden: the person has seen what it breaks (and repaired the renames, or chose not to).
   * Answers with the job attaching and bootstrapping it.
   */
  applyPendingVersion(projectId: string, repoId: string, datasetId: string): Promise<JobStarted> {
    return request<JobStarted>(
      `/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/versions/pending/apply`,
      { method: 'POST', changes: 'sources' })
  },

  /** DELETE …/versions/pending — discard the held version; the dataset keeps the one it serves. */
  discardPendingVersion(projectId: string, repoId: string, datasetId: string): Promise<void> {
    return request<void>(
      `/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/versions/pending`,
      { method: 'DELETE', changes: 'sources' })
  },

  /**
   * PUT /api/projects/{projectId}/repositories/{repositoryId}/datasets/{datasetId} — update a
   * dataset's description and display label. A full replacement: an absent label clears it.
   * `name` must be the stored identifier — a different one is refused (409, UI-OD8).
   */
  updateDataset(projectId: string, repoId: string, datasetId: string, dataset: { name: string; description: string; displayLabel: string | null }): Promise<Dataset> {
    return request<Dataset>(`/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}`, {
      method: 'PUT',
      changes: 'sources',
      body: dataset,
    })
  },

  /** DELETE /api/projects/{projectId}/repositories/{repositoryId}/datasets/{datasetId} — delete a dataset. */
  deleteDataset(projectId: string, repoId: string, datasetId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}`, {
      method: 'DELETE',
      changes: 'sources',
    })
  },

  /**
   * GET /api/dashboard/summary — the tenant's counts, its onboarding progress and what needs
   * attention (the home page). Recent activity is the Activity page's own read, `GET /api/activity`.
   */
  getDashboardSummary(): Promise<DashboardSummary> {
    // Walks every project, repository and dataset the caller can see (J1-F21).
    return request<DashboardSummary>('/dashboard/summary', { deadline: 'catalog' })
  },

  /** GET /api/projects/{projectId}/repositories/{repositoryId}/scan — scan available tables/files from the source. */
  scanDatasets(projectId: string, repoId: string): Promise<string[]> {
    return request<string[]>(`/projects/${projectId}/repositories/${repoId}/scan`, { deadline: 'long' })
  },

  /**
   * POST /api/projects/{projectId}/repositories/{repoId}/datasets/import — import a
   * PostgreSQL table as a durable parquet snapshot in the lake, then bootstrap it.
   *
   * A snapshot copy, distinct from live federation. Comes back `PENDING`; watch
   * `bootstrapJobId` (`jobEvents`) — it covers both the lake import and the bootstrap.
   */
  importDatasetFromTable(projectId: string, repoId: string, tableName: string): Promise<DatasetCreated> {
    return request<DatasetCreated>(`/projects/${projectId}/repositories/${repoId}/datasets/import`, {
      method: 'POST',
      changes: 'sources',
      body: { tableName },
      deadline: 'long',
    })
  },

  /**
   * GET /api/singer-taps — the Singer taps this deployment allows.
   *
   * An empty array means the feature is off, which is the default: the form must say so rather
   * than render an empty dropdown. Carries key NAMES only, never a command or a value.
   */
  listSingerTaps(): Promise<SingerTapInfo[]> {
    return request<SingerTapInfo[]>('/singer-taps')
  },

  /**
   * POST /api/projects/{projectId}/repositories/{repoId}/datasets/import-stream — run one of a
   * tap's streams and land its records in the lake, then bootstrap them.
   *
   * Comes back `PENDING`; watch `bootstrapJobId` (`jobEvents`) — it covers the tap run, the
   * upload and the bootstrap.
   */
  importDatasetFromStream(projectId: string, repoId: string, stream: string): Promise<DatasetCreated> {
    return request<DatasetCreated>(`/projects/${projectId}/repositories/${repoId}/datasets/import-stream`, {
      method: 'POST',
      changes: 'sources',
      body: { stream },
      deadline: 'long',
    })
  },

  /**
   * POST .../datasets/import-iceberg — copy one table of an Iceberg REST catalog into the lake
   * as a parquet snapshot, then bootstrap it (Gap 2). The federated alternative goes through the
   * plain dataset registration with the table identifier as the dataset name.
   */
  importDatasetFromIcebergTable(projectId: string, repoId: string, tableIdentifier: string): Promise<DatasetCreated> {
    return request<DatasetCreated>(`/projects/${projectId}/repositories/${repoId}/datasets/import-iceberg`, {
      method: 'POST',
      changes: 'sources',
      body: { tableIdentifier },
      deadline: 'long',
    })
  },

  /**
   * GET .../datasets/refresh-policies — every refresh policy under a repository.
   *
   * Datasets with no upstream are simply absent from the list; the caller decides what to render
   * for them. One request per repository rather than per dataset, because the datasets view lists
   * them together.
   */
  listRefreshPolicies(projectId: string, repoId: string): Promise<DatasetRefreshPolicy[]> {
    return request<DatasetRefreshPolicy[]>(
      `/projects/${projectId}/repositories/${repoId}/datasets/refresh-policies`)
  },

  /** PUT .../datasets/{datasetId}/refresh-policy — MANUAL, or EVERY with an interval. */
  setRefreshPolicy(
    projectId: string,
    repoId: string,
    datasetId: string,
    policy: 'MANUAL' | 'EVERY',
    intervalSeconds?: number,
  ): Promise<DatasetRefreshPolicy> {
    return request<DatasetRefreshPolicy>(
      `/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/refresh-policy`,
      { method: 'PUT', body: { policy, intervalSeconds: intervalSeconds ?? null } })
  },

  /**
   * POST .../datasets/{datasetId}/refresh — re-copy the dataset from its upstream now.
   *
   * Returns the job doing the work: the copy and the bootstrap that follows it take a while, and
   * the dataset keeps serving its previous snapshot until the new one lands.
   */
  refreshDataset(projectId: string, repoId: string, datasetId: string): Promise<JobStarted> {
    return request<JobStarted>(
      `/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/refresh`,
      { method: 'POST' })
  },

  /** GET /api/projects/{projectId}/repositories/{repoId}/datasets/{datasetId}/preview — retrieve the original snapshot preview of a registered dataset */
  previewDatasetById(projectId: string, repoId: string, datasetId: string): Promise<DatasetPreview> {
    return request<DatasetPreview>(`/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/preview`, { deadline: 'long' })
  },

  /**
   * GET …/datasets/{datasetId}/profiles — the column profiles already stored for a dataset, one
   * group per generation (J3-F1). Reads the registry only; running profiling is `runOperatorJob`.
   */
  listDatasetProfiles(projectId: string, repoId: string, datasetId: string): Promise<DatasetProfiles> {
    return request<DatasetProfiles>(`/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/profiles`)
  },

  /** POST /api/projects/{projectId}/repositories/{repoId}/datasets/{datasetId}/preview-wrapper — preview and validate wrapper SQL query */
  previewWrapper(projectId: string, repoId: string, datasetId: string, wrapper: string): Promise<DatasetPreview> {
    return request<DatasetPreview>(`/projects/${projectId}/repositories/${repoId}/datasets/${datasetId}/preview-wrapper`, {
      method: 'POST',
      body: { wrapper },
      deadline: 'long',
      readOnly: true,
    })
  },

  /**
   * POST /api/operators/{operatorId}/submit — run the same invocation as a job.
   *
   * Returns as soon as the job row exists (202); the work continues server-side.
   * Watch it with `jobEvents`, or poll `getJob`.
   */
  submitOperator(
    operatorId: string,
    payload: { operation: string; parameters: Record<string, string> },
  ): Promise<JobStarted> {
    return request<JobStarted>(`/operators/${operatorId}/submit`, {
      method: 'POST',
      body: payload,
    })
  },

  /** GET /api/jobs/{jobId} — the job's current state, whole. */
  getJob(jobId: string): Promise<Job> {
    return request<Job>(`/jobs/${jobId}`)
  },

  /**
   * GET /api/jobs — the newest jobs the caller may see (their projects' and unscoped ones),
   * newest first, each with its named `subject`. What the jobs drawer lists, and how a page
   * re-attaches to a job it started before a navigation or a reload (UI audit J8-F7). The server
   * caps `limit` at 100.
   */
  listJobs(options: { projectId?: string; limit?: number } = {}): Promise<Job[]> {
    const query = new URLSearchParams()
    if (options.projectId) query.set('projectId', options.projectId)
    if (options.limit) query.set('limit', String(options.limit))
    return request<Job[]>(withQuery('/jobs', query))
  },

  /**
   * Watch a job until it reaches a terminal state. Returns an unsubscribe function.
   *
   * Prefers SSE. `EventSource` cannot send an Authorization header, so the token
   * rides as a query parameter on this one route (the backend's
   * `SseAccessTokenFilter` turns it back into the header before the JWT filter
   * sees it). If the stream cannot be established — proxy that buffers SSE,
   * connection dropped — this falls back to polling `getJob`, which is not a
   * degradation: the job row is the source of truth and the events are only a
   * push of what it already says.
   *
   * The polling fallback gives up after {@link JOB_POLL_MAX_FAILURES} consecutive failed reads —
   * about a minute of a job that cannot be read at all (deleted, forbidden, backend gone) — and
   * says so through `onLost`, instead of polling forever while its caller waits (J3-F7). A slow
   * job whose reads succeed is followed for as long as it runs: there is no client deadline on
   * the work, only on losing sight of it.
   */
  jobEvents(jobId: string, onUpdate: (job: Job) => void, onLost?: (reason: string) => void): () => void {
    // No job-creating call ever returns a jobId for the demo user (see
    // demoInterceptor.ts's isBlockedWrite) — bootstrap, compile, incremental-integrate
    // and materialize are all rejected before a job exists, so this is never reached
    // for them. Left un-special-cased on purpose: there is nothing to intercept.
    let cancelled = false
    let source: EventSource | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null

    const stop = () => {
      cancelled = true
      source?.close()
      source = null
      if (pollTimer) clearInterval(pollTimer)
      pollTimer = null
    }

    const startPolling = () => {
      if (cancelled || pollTimer) return
      let failures = 0
      pollTimer = setInterval(() => {
        void api
          .getJob(jobId)
          .then((job) => {
            if (cancelled) return
            failures = 0
            onUpdate(job)
            if (isTerminal(job)) stop()
          })
          .catch((err: unknown) => {
            // Transient failures are retried on the next tick; a job that stays unreadable is
            // reported rather than polled forever.
            failures += 1
            if (cancelled || failures < JOB_POLL_MAX_FAILURES) return
            stop()
            const why = err instanceof Error && err.message ? err.message : 'no answer'
            onLost?.(`Lost track of job ${jobId} (${why}). It may still be running — see Jobs.`)
          })
      }, JOB_POLL_INTERVAL_MS)
    }

    void (async () => {
      let token: string | undefined
      try {
        token = await ensureFreshToken()
      } catch {
        // The session ended; polling keeps asking (and failing quietly) until the user signs in.
        startPolling()
        return
      }
      if (cancelled) return

      source = new EventSource(
        `/api/jobs/${jobId}/events?access_token=${encodeURIComponent(token ?? '')}`,
      )

      source.addEventListener('job', (event) => {
        if (cancelled) return
        const job = JSON.parse((event as MessageEvent).data) as Job
        onUpdate(job)
        if (isTerminal(job)) stop()
      })

      source.onerror = () => {
        if (cancelled) return
        source?.close()
        source = null
        startPolling()
      }
    })()

    return stop
  },

  /**
   * Run an operator invocation as a job and resolve with its outcome, shaped like
   * `invokeOperator`'s so a caller can swap one for the other.
   *
   * For operations whose duration depends on the data — profiling a dataset, discovering
   * joins between two. Through `/invoke` they rode the old 5 s client abort (FRONTEND-2):
   * a 6 s profiling run finished and persisted server-side while the UI reported "API request
   * timed out". A job has no client-side deadline; the job row is the outcome, and it reaches
   * a terminal state even across a backend restart (`OrphanedJobSweep`).
   *
   * The demo account never creates a job (the interceptor rejects every submit) and answers
   * its read-only operations synchronously instead, so it keeps the `/invoke` route.
   *
   * `onSubmitted` hands the caller the job id as soon as the job exists, so a page can show the
   * job's own stages in a JobCard and find it again after a navigation (J3-F7) — the promise
   * alone said nothing until the end.
   */
  runOperatorJob(
    operatorId: string,
    payload: { operation: string; parameters: Record<string, string> },
    options: { onSubmitted?: (jobId: string) => void } = {},
  ): Promise<OperatorResult> {
    if (isDemoUser()) return api.invokeOperator(operatorId, payload)
    return api.submitOperator(operatorId, payload).then(
      ({ jobId }) =>
        new Promise<OperatorResult>((resolve) => {
          options.onSubmitted?.(jobId)
          api.jobEvents(jobId, (job) => {
            if (job.status === 'SUCCEEDED') {
              resolve({ success: true, data: job.result ?? {} })
            } else if (isFailure(job)) {
              resolve({
                success: false,
                errorCode: job.errorCode ?? undefined,
                errorMessage: job.errorMessage ?? `the ${operatorId} job was ${job.status.toLowerCase()}`,
              })
            }
          }, (reason) => resolve({ success: false, errorCode: 'JOB_LOST', errorMessage: reason }))
        }),
    )
  },

  /** POST /api/operators/{operatorId}/invoke — invoke a registered operator.
   *  Returns the OperatorResult body for both success (200) and failure (422) so
   *  callers can branch on res.success without catching exceptions. */
  async invokeOperator(operatorId: string, payload: { operation: string; parameters: Record<string, string> }): Promise<OperatorResult> {
    try {
      return await request<OperatorResult>(`/operators/${operatorId}/invoke`, {
        method: 'POST',
        body: payload,
        deadline: 'long',
      })
    } catch (e) {
      // A rejected invocation answers 422 with an OperatorResult body, which the
      // request helper parked in `problem`. Hand it back as the result it already is —
      // its `data` included: for INVALID_OQL that is W-B2's stage, position, token and
      // alternatives, which a rebuilt result without it silently dropped.
      if (e instanceof ApiError && e.problem) {
        return {
          success: false,
          errorCode: e.problem.errorCode,
          errorMessage: e.problem.errorMessage ?? e.problem.detail,
          ...(e.problem.data ? { data: e.problem.data } : {}),
        }
      }
      throw e
    }
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "catalog"} — the derived GAV
   * mapping catalog for the project's live schema (integrated classes → source views →
   * column maps, plus join/object properties). `empty` is true when the project has promoted
   * nothing. Every query-engine operation names its project: each has a live schema of its own.
   */
  async queryEngineCatalog(projectId: string): Promise<QueryCatalog> {
    const res = await invokeQueryEngine<{ data?: { catalog?: string } }>('catalog', { projectId }, { deadline: 'catalog' })
    const raw = res?.data?.catalog
    if (!raw) {
      return { empty: true, schemaVersionId: null, versionNumber: null, classes: [], joinProperties: [], objectProperties: [] }
    }
    return JSON.parse(raw) as QueryCatalog
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "cube-evidence"} — the ACTIVE catalog's
   * join edges with their trust tiers, for the tier chip on accepted joins (audit J4-F17). The
   * operation is read-only and not gated by `aran.cubes.enabled` (the cubes routes are); an
   * empty active schema answers `{ classes: [], edges: [] }`.
   */
  async queryEngineEvidence(projectId: string): Promise<CubeEvidence> {
    const res = await invokeQueryEngine<{ data?: { evidence?: string } }>('cube-evidence', { projectId }, { deadline: 'catalog' })
    const raw = res?.data?.evidence
    return raw ? (JSON.parse(raw) as CubeEvidence) : { classes: [], edges: [] }
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "constraint-impact"} — what enforcing
   * `expression` on `classIri` would do to the class as the ACTIVE schema serves it now (J4-F4):
   * rows that break it (`failing`), rows it cannot decide because of a NULL (`undecided`) — both
   * go to the quarantine view — and the rows that stay (`kept`). Counted over the data, so it gets
   * a run's deadline.
   */
  async constraintImpact(projectId: string, classIri: string, expression: string, constraintId?: string): Promise<ConstraintImpact> {
    // The stored rule's id, when there is one: the count leaves exactly that rule out of the
    // enforced rules it applies first, whatever its spelling (C2 review).
    const res = await invokeQueryEngine<{ data?: Record<string, string> }>(
      'constraint-impact', { projectId, classIri, expression, ...(constraintId ? { constraintId } : {}) },
      { deadline: 'long' })
    const d = res?.data ?? {}
    if (d.status !== 'ok') {
      return { status: 'not-active', reason: d.reason ?? 'The class is not in the active schema.' }
    }
    const n = (v: string | undefined) => Number(v ?? 0)
    return {
      status: 'ok', total: n(d.total), failing: n(d.failing), undecided: n(d.undecided), kept: n(d.kept),
      schemaVersionId: d.schemaVersionId ?? null,
    }
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "explain"} — the GAV unfolding as
   * DuckDB DDL: the src_*, w_*_* and int_* view definitions the engine materialises. This is
   * exactly what `runQuery` executes against.
   */
  async explainQuery(projectId: string): Promise<string[]> {
    const res = await invokeQueryEngine<{ data?: { ddl?: string } }>('explain', { projectId }, { deadline: 'catalog' })
    const raw = res?.data?.ddl
    return raw ? (JSON.parse(raw) as string[]) : []
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "run"} — execute a read-only SQL
   * statement over the materialised int_ views and return the rows. Throws ApiError(422) with
   * the operator's errorMessage when the schema is missing or the SQL is rejected.
   *
   * Carries the same `signal`/`offset`/timeout contract as `runOql`: the workbench drives both
   * from one pager and one cancel button, and a raw-SQL run is no cheaper than an OQL one.
   */
  async runQuery(
    projectId: string,
    sql: string,
    opts?: { signal?: AbortSignal; offset?: number },
  ): Promise<QueryRunResult> {
    const res = await invokeQueryEngine<{ data?: { result?: string } }>(
      'run', withOffset({ projectId, sql }, opts?.offset), { deadline: 'long', signal: opts?.signal },
    )
    const raw = res?.data?.result
    if (!raw) throw new ApiError(500, null, 'query-engine returned no result payload')
    return JSON.parse(raw) as QueryRunResult
  },

  // ── API tokens ───────────────────────────────────────────────────────────

  /** GET /api/tokens — the caller's own tokens, live and dead. */
  listApiTokens(): Promise<ApiTokenSummary[]> {
    return request<ApiTokenSummary[]>('/tokens')
  },

  /**
   * POST /api/tokens — mint a token.
   *
   * The response carries the secret. It is the only time it exists anywhere: the server stores a
   * hash, so a token that is not copied now must be replaced, not recovered.
   */
  createApiToken(body: { name: string; scope: 'READ' | 'FULL'; expiryDays: number | null }): Promise<CreatedApiToken> {
    return request<CreatedApiToken>('/tokens', { method: 'POST', body })
  },

  // ── Tenant administration (read-only) ──────────────────────────────────────

  /** @param days window every rate is measured over; the server clamps to [1, 365]. */
  tenantOverview(days = 30): Promise<TenantOverview> {
    return request<TenantOverview>(`/tenant/admin/overview?days=${days}`)
  },

  adminTokens(): Promise<AdminTokenSummary[]> {
    return request<AdminTokenSummary[]>('/tenant/admin/tokens')
  },

  /** DELETE /api/tenant/admin/tokens/{id} — an owner revokes one member's token; audited, idempotent. */
  revokeTenantToken(tokenId: string): Promise<void> {
    return request<void>(`/tenant/admin/tokens/${tokenId}`, { method: 'DELETE' })
  },

  /** Live storage for the caller's tenant. Slower than the other admin reads — it calls the lake. */
  adminStorage(): Promise<StorageReport> {
    return request<StorageReport>('/tenant/admin/storage', { deadline: 'catalog' })
  },

  /**
   * GET /api/tenant/admin/deployment — what this deployment turns on, each value with the property
   * that sets it (UI audit J7-F15). Owner-only; configuration, so an ordinary read's deadline.
   */
  adminDeployment(): Promise<DeploymentSettings> {
    return request<DeploymentSettings>('/tenant/admin/deployment')
  },

  /** Version and component health. Probes four external services, so allow for their timeouts. */
  adminSystem(): Promise<SystemStatus> {
    return request<SystemStatus>('/tenant/admin/system', { deadline: 'catalog' })
  },

  /**
   * GET /api/activity — the audit log, filtered and paged backwards (UI audit J7-F9, J1-F11): an
   * owner reads the whole tenant's, a member the lines of their projects (UI-OD11). `before` is a
   * previous page's `next`.
   */
  listActivity(query: ActivityQuery & { before?: string | null; limit?: number } = {}): Promise<ActivityPage> {
    return request<ActivityPage>(withQuery('/activity', activityParams(query)))
  },

  /**
   * GET /api/activity/export — the same filters as a CSV file: the newest 10 000 lines under them.
   * An owner's, and the licence's audit-export feature (402 without it). Resolves with how many
   * lines the file holds and whether older ones were left out, so the page never lets a capped file
   * pass for the whole log. No deadline: it is a bulk read the user asked for, like `exportOql`.
   *
   * The transfer is `exportOql`'s (UI Tier D5): `onProgress` says `preparing` until the server
   * answers, then the bytes against its `Content-Length` as they arrive; `signal` stops the wait
   * (kind `cancelled`). The file is the browser's own download, handed over once its last byte is
   * in — the cap keeps it small.
   */
  async exportActivity(query: ActivityQuery = {}, opts: DownloadOptions = {}): Promise<{ rows: number | null; truncated: boolean }> {
    const { response, correlationId } = await authorizedFetch(
      withQuery('/api/activity/export', activityParams(query)),
      { signal: opts.signal, beforeSend: () => opts.onProgress?.({ phase: 'preparing', loaded: 0, total: null }) },
      // A read: nothing runs on at the server worth saying, and nothing was downloaded.
      (correlationId) => new ApiError(0, null, 'Stopped waiting for the export — nothing was downloaded.', { kind: 'cancelled', correlationId }),
    )
    const rows = rowCountHeader(response)
    const truncated = response.headers.get('X-Aran-Export-Truncated') === 'true'
    await deliver(response, { filename: filenameFrom(response) ?? 'aran-activity.csv', correlationId, rows, ...opts })
    return { rows, truncated }
  },

  // ── Tenant members (OWNER only) ─────────────────────────────────────────
  //
  // Every route acts on the caller's own tenant; none takes a tenant id, because there is
  // no case where an owner administers a tenant other than theirs. Authorisation is the
  // OWNER role on the caller's membership, enforced server-side in TenantMemberService.

  listTenantMembers(): Promise<TenantMember[]> {
    return request<TenantMember[]>('/tenant/members')
  },

  /** The temporary password in the response is the only time it exists. */
  createTenantMember(body: { email: string; displayName: string; role: 'OWNER' | 'MEMBER' }): Promise<CreatedTenantMember> {
    return request<CreatedTenantMember>('/tenant/members', { method: 'POST', body })
  },

  changeTenantMemberRole(userId: string, role: 'OWNER' | 'MEMBER'): Promise<TenantMember> {
    return request<TenantMember>(`/tenant/members/${userId}/role`, { method: 'PUT', body: { role } })
  },

  /** Admin-side half of "I forgot my password". Returns a new temporary one, once. */
  resetTenantMemberPassword(userId: string): Promise<CreatedTenantMember> {
    return request<CreatedTenantMember>(`/tenant/members/${userId}/password`, { method: 'POST' })
  },

  /**
   * Removing the membership is what ends access — immediately. The server also revokes the
   * member's API tokens and drops their project access (UI-OD9), first handing any project only
   * they belonged to to the caller; disabling their login is hygiene it does afterwards. Re-adding
   * the same email reinstates the account with a new temporary password.
   */
  removeTenantMember(userId: string): Promise<RemovedTenantMember> {
    return request<RemovedTenantMember>(`/tenant/members/${userId}`, { method: 'DELETE' })
  },

  /** DELETE /api/tokens/{id} — irreversible. */
  revokeApiToken(id: string): Promise<void> {
    return request<void>(`/tokens/${id}`, { method: 'DELETE' })
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "rewrite-oql"} — parse an OQL query over
   * the global schema G, optimize via Calcite, and return the logical plan, optimized plan, and SQL.
   */
  async rewriteOql(projectId: string, oql: string, opts?: { signal?: AbortSignal }): Promise<OqlRewriteResult> {
    const res = await invokeQueryEngine<{ data?: {
      sql?: string; logicalPlan?: string; optimizedPlan?: string; planShape?: string; planShapeText?: string
      planning?: string; placement?: string; columns?: string
    } }>(
      'rewrite-oql', { projectId, oql }, { deadline: 'long', signal: opts?.signal },
    )
    // `planning`, `placement` and `columns` used to be dropped here, so Explain could never say
    // "planning cut short" or why a source was read live (J8-F9, J5-F12). Passed through as the
    // strings they arrive as; the plan view parses them defensively.
    return {
      sql: res?.data?.sql ?? '',
      logicalPlan: res?.data?.logicalPlan ?? '',
      optimizedPlan: res?.data?.optimizedPlan ?? '',
      planShape: res?.data?.planShape,
      planShapeText: res?.data?.planShapeText,
      planning: res?.data?.planning,
      placement: res?.data?.placement,
      columns: res?.data?.columns,
    }
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "check-oql"} (W-B1) — parse and lower
   * only: never optimized, never executed, so a check can say the names and shape hold, never that
   * the query will run. The workbench sends one as the user pauses typing, which is why it must
   * stay off the planner (planning cost grows with join depth, P1) and why it is not metered. A refusal throws the ApiError
   * a Run would, with W-B2's detail (stage, position, token, alternatives) in `problem.data`.
   */
  async checkOql(projectId: string, oql: string, opts?: { signal?: AbortSignal }): Promise<OqlCheck> {
    const res = await invokeQueryEngine<{ data?: Partial<OqlCheckData> }>(
      'check-oql', { projectId, oql }, { deadline: 'catalog', signal: opts?.signal },
    )
    const list = <T,>(raw: string | undefined): T[] => {
      if (!raw) return []
      try {
        const parsed: unknown = JSON.parse(raw)
        return Array.isArray(parsed) ? (parsed as T[]) : []
      } catch {
        return []
      }
    }
    return {
      columns: list<ResultColumn>(res?.data?.columns),
      classes: list<OqlCheckClass>(res?.data?.classes),
      datasetIds: list<string>(res?.data?.datasetIds),
    }
  },

  /**
   * POST /api/operators/query-engine/invoke {operation: "run-oql"} — execute an OQL query,
   * returning the rows plus the generated SQL.
   */
  async runOql(
    projectId: string,
    oql: string,
    opts?: { signal?: AbortSignal; offset?: number },
  ): Promise<{ result: QueryRunResult; sql: string }> {
    const res = await invokeQueryEngine<{ data?: { result?: string; sql?: string } }>(
      'run-oql', withOffset({ projectId, oql }, opts?.offset), { deadline: 'long', signal: opts?.signal },
    )
    const raw = res?.data?.result
    if (!raw) throw new ApiError(500, null, 'query-engine returned no result payload')
    return { result: JSON.parse(raw) as QueryRunResult, sql: res?.data?.sql ?? '' }
  },

  /**
   * POST /api/query/export — run `oql` over the project's live schema with NO row cap and download
   * the whole result.
   *
   * Deliberately not an operator invoke: that endpoint answers with a JSON envelope carrying a
   * string map, which is the wrong shape for a file that may be hundreds of megabytes. This one
   * streams: the server runs the query to a file, then answers with its `Content-Length` and
   * `X-Aran-Row-Count`, and the body is read chunk by chunk — so `onProgress` says `preparing`
   * while the query runs, then bytes against that length — and is either streamed into the file
   * the person chose (`saveTo`, from `chooseSaveFile`: nothing is held) or handed to the browser
   * as a download once the last byte is in.
   *
   * No deadline is imposed. An export is a bulk operation the user asked for explicitly, and
   * any tier in `DEADLINES` would abort a legitimately long one. `signal` is how a person stops
   * *waiting* (D7): the query is not cancelled on the server, and an error of kind `cancelled`
   * says so (`mayStillBeRunning` while the query had not answered yet).
   */
  async exportOql(
    projectId: string, oql: string, format: 'csv' | 'parquet' = 'csv', opts: DownloadOptions = {},
  ): Promise<number | null> {
    const { response, correlationId } = await authorizedFetch(
      '/api/query/export',
      {
        method: 'POST',
        json: { projectId, oql, format: format.toUpperCase() },
        signal: opts.signal,
        beforeSend: () => opts.onProgress?.({ phase: 'preparing', loaded: 0, total: null }),
      },
      // A picked file already exists (the picker made it): the caller says what is left of it.
      (correlationId) => new ApiError(0, null,
        opts.saveTo
          ? 'Stopped waiting for the export. The query may still be running on the server.'
          : 'Stopped waiting for the export. The query may still be running on the server; nothing was downloaded.',
        { kind: 'cancelled', correlationId, mayStillBeRunning: true }),
    )

    const rowCount = rowCountHeader(response)
    await deliver(response, {
      filename: filenameFrom(response) ?? `aran-export.${format}`,
      correlationId, rows: rowCount, ...opts,
    })
    return rowCount
  },

  /**
   * POST /api/operators/bootstrapping/submit — re-bootstrap a dataset's source schema as a job.
   *
   * Returns the job id, not the outcome: extracting a schema takes as long as it
   * takes, and the caller watches it with `jobEvents` instead of holding a request
   * open or guessing with a timer.
   */
  bootstrapDataset(datasetId: string): Promise<JobStarted> {
    return api.submitOperator('bootstrapping', {
      operation: 'bootstrap',
      parameters: { datasetId },
    })
  },

  /**
   * GET .../datasets/{id}/drift — what re-bootstrapping would change, writing nothing.
   *
   * Costs a snapshot download and an introspection, so it is called on demand (before a
   * re-bootstrap) rather than on every render of the dataset list.
   */
  checkDatasetDrift(projectId: string, repositoryId: string, datasetId: string): Promise<DriftReport> {
    return request<DriftReport>(
      `/projects/${projectId}/repositories/${repositoryId}/datasets/${datasetId}/drift`,
      { deadline: 'long' },
    )
  },

  /**
   * POST .../datasets/{id}/drift/repair — repoint mappings at renamed IRIs.
   *
   * The renames are passed explicitly rather than re-derived server-side, because they are a
   * decision: the diff proposes, the user confirms. Nothing is ever repaired automatically.
   */
  repairDatasetDrift(
    projectId: string, repositoryId: string, datasetId: string,
    renames: { fromIri: string; toIri: string }[],
  ): Promise<DriftRepairResult> {
    return request<DriftRepairResult>(
      `/projects/${projectId}/repositories/${repositoryId}/datasets/${datasetId}/drift/repair`,
      { method: 'POST', body: { renames }, deadline: 'long', changes: 'sources' },
    )
  },

  /**
   * POST /api/operators/bootstrapping/submit with force — apply a schema the drift gate withheld.
   *
   * Separate from `bootstrapDataset` so that forcing is never the accidental default: the plain
   * call leaves the gate in place, and only a user who has read the report reaches this one.
   */
  forceBootstrapDataset(datasetId: string): Promise<JobStarted> {
    return api.submitOperator('bootstrapping', {
      operation: 'bootstrap',
      parameters: { datasetId, force: 'true' },
    })
  },

  /**
   * GET /api/graph/source/{datasetId} — retrieve the D3-ready source schema graph.
   * Returns { nodes: [{id, label, iri, type}], edges: [{source, target, label}], tripleCount, empty }.
   */
  fetchSourceGraph(datasetId: string): Promise<SourceGraph> {
    return request<SourceGraph>(`/graph/source/${datasetId}`, { deadline: 'catalog' })
  },

  /** POST /api/graph/promote/{draftVersionId} — promote a draft schema version to its project's
   *  live schema. Optional `notes` are persisted onto the promoted GraphVersion (M7). A draft an
   *  integration run produced is promoted as that run server-side (J4-F2). Refused 409
   *  (`errorCode` on the problem) when it was superseded. */
  promoteDraft(draftVersionId: string, notes?: string): Promise<PromotedVersion> {
    return request<PromotedVersion>(`/graph/promote/${draftVersionId}`, {
      method: 'POST',
      changes: 'schema',
      body: notes !== undefined ? { notes } : undefined,
      deadline: 'long',
    })
  },

  /** GET /api/graph/schema/{versionId} — retrieve the D3-ready schema version graph. */
  fetchSchemaGraph(versionId: string): Promise<SchemaGraph> {
    return request<SchemaGraph>(`/graph/schema/${versionId}`, { deadline: 'catalog' })
  },

  // ── Integration model (V16) ────────────────────────────────────────────────
  // A project's durable, N-ary alignment store. The alignments view reads and
  // writes the model through these; it keeps no server truth in React state.

  /** GET /api/projects/{projectId}/model — the whole model (sources, mappings, constraints). */
  getModel(projectId: string): Promise<IntegrationModelBundle> {
    return request<IntegrationModelBundle>(`/projects/${projectId}/model`)
  },

  /** POST /api/projects/{projectId}/model/sources — enrol a dataset (seeds its class wrappers). */
  addModelSource(projectId: string, datasetId: string, { announce = true }: { announce?: boolean } = {}): Promise<ModelSource[]> {
    // `sources`: whether queries read the dataset yet, on its list row, follows its enrolment. A
    // run over many datasets announces once at its end instead (`useIntegrationModel.addSources`).
    return request<ModelSource[]>(`/projects/${projectId}/model/sources`, {
      method: 'POST',
      body: { datasetId },
      deadline: 'long',
      changes: announce ? 'sources' : undefined,
    })
  },

  /** DELETE /api/projects/{projectId}/model/sources/{datasetId} — un-enrol a dataset. */
  removeModelSource(projectId: string, datasetId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/model/sources/${datasetId}`, {
      method: 'DELETE',
      changes: 'sources',
    })
  },

  /** PUT /api/projects/{projectId}/model/sources/{datasetId}/wrappers — override a class wrapper (M6). */
  setModelWrapper(projectId: string, datasetId: string, classIri: string, sql: string | null): Promise<void> {
    // The wrapper is verified against the snapshot (or the live remote) before this answers.
    return request<void>(`/projects/${projectId}/model/sources/${datasetId}/wrappers`, {
      method: 'PUT',
      body: { classIri, sql },
      deadline: 'long',
    })
  },

  /**
   * POST …/model/sources/{datasetId}/wrappers/check — Save's checks without the save (UI Tier C1,
   * J4-F13): what Save would refuse, in its words, and the verdict it would store. Writes nothing,
   * so it is `readOnly` for the change announcements; it verifies like a save does.
   */
  checkModelWrapper(projectId: string, datasetId: string, classIri: string, sql: string): Promise<WrapperCheck> {
    return request<WrapperCheck>(`/projects/${projectId}/model/sources/${datasetId}/wrappers/check`, {
      method: 'POST',
      body: { classIri, sql },
      deadline: 'long',
      readOnly: true,
    })
  },

  /** POST /api/projects/{projectId}/model/mappings — add a mapping; created as ACCEPTED. */
  addMapping(projectId: string, body: { kind: MappingKind; sourceIri: string; targetIri: string; label?: string; comment?: string }): Promise<ModelMapping> {
    return request<ModelMapping>(`/projects/${projectId}/model/mappings`, {
      method: 'POST',
      body,
    })
  },

  /**
   * PATCH /api/projects/{projectId}/model/mappings/{mappingId} — decide a mapping (ACCEPTED|REJECTED).
   * `label` is the name it is accepted under (a join's relationship and direction, J3-F14) and
   * `comment` the reason for the decision, kept on the row (J3-F15); both are optional.
   */
  patchMapping(projectId: string, mappingId: string, status: MappingStatus,
    review: { label?: string; comment?: string } = {}): Promise<void> {
    return request<void>(`/projects/${projectId}/model/mappings/${mappingId}`, {
      method: 'PATCH',
      body: { status, ...review },
    })
  },

  /**
   * POST /api/projects/{projectId}/model/suggestions/joins — keep a discovery run's candidates as
   * SUGGESTED joins (J4-F26). Answers the row standing for each pair — kept now, or already there
   * (a pair decided before, in either direction, is not proposed again).
   */
  keepJoinSuggestions(projectId: string, candidates: JoinSuggestionInput[]): Promise<ModelMapping[]> {
    return request<ModelMapping[]>(`/projects/${projectId}/model/suggestions/joins`, {
      method: 'POST',
      body: { candidates },
    })
  },

  /**
   * POST /api/projects/{projectId}/model/validate — what a rebuild would produce now: integrated
   * classes and their OQL names, deferred alignments with reasons (J4-P5, J4-F8). Writes nothing;
   * reads every enrolled source's schema, hence the catalog deadline.
   */
  validateModel(projectId: string): Promise<ModelValidation> {
    return request<ModelValidation>(`/projects/${projectId}/model/validate`, {
      method: 'POST',
      deadline: 'catalog',
      readOnly: true,
    })
  },

  /** DELETE /api/projects/{projectId}/model/mappings/{mappingId} — remove a mapping. */
  deleteMapping(projectId: string, mappingId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/model/mappings/${mappingId}`, {
      method: 'DELETE',
    })
  },

  /** POST /api/projects/{projectId}/model/suggest — persist SUGGESTED datatype mappings for a pair. */
  suggestMappings(projectId: string, leftDatasetId: string, rightDatasetId: string): Promise<ModelMapping[]> {
    return request<ModelMapping[]>(`/projects/${projectId}/model/suggest`, {
      method: 'POST',
      body: { leftDatasetId, rightDatasetId },
      deadline: 'long',
    })
  },

  /** POST /api/projects/{projectId}/model/compile — full REBUILD of all sources into a DRAFT
   *  schema; returns the job. Named `compile` server-side for compatibility; it is the rebuild. */
  compileModel(projectId: string): Promise<JobStarted> {
    return request<JobStarted>(`/projects/${projectId}/model/compile`, {
      method: 'POST',
    })
  },

  /** POST /api/projects/{projectId}/model/incremental-integrate — add ONE source on top of the
   *  promoted baseline without re-reading the others. Requires a baseline and no pending rebuild. */
  incrementalIntegrate(projectId: string, datasetId: string): Promise<JobStarted> {
    return request<JobStarted>(`/projects/${projectId}/model/incremental-integrate`, {
      method: 'POST',
      body: { datasetId },
    })
  },

  /** POST /api/projects/{projectId}/model/runs/{runId}/promote — model-aware promotion.
   *
   *  The alignments page's promote: it names the run, so a stale page cannot promote the wrong
   *  draft. (The generic `promoteDraft` used to leave the run in DRAFT and the model without a
   *  baseline; since J4-F2 it delegates here server-side.) Same 409 refusals as `promoteDraft`. */
  promoteModelRun(projectId: string, runId: string): Promise<PromotedRun> {
    return request<PromotedRun>(`/projects/${projectId}/model/runs/${runId}/promote`, {
      method: 'POST',
      changes: 'schema',
      deadline: 'long',
    })
  },

  /** POST /api/projects/{projectId}/model/constraints — add a class constraint (M6). */
  addConstraint(projectId: string, body: { classIri: string; expression: string }): Promise<ModelConstraint> {
    return request<ModelConstraint>(`/projects/${projectId}/model/constraints`, {
      method: 'POST',
      body,
      deadline: 'long',
    })
  },

  /** PATCH /api/projects/{projectId}/model/constraints/{constraintId} — toggle enforcement (M6).
   *  Enforcing runs the rule over every row of its class on the server (a query on the source for
   *  a live class), so it waits the long deadline; un-ticking is checked by nothing. */
  patchConstraint(projectId: string, constraintId: string, enforced: boolean): Promise<void> {
    return request<void>(`/projects/${projectId}/model/constraints/${constraintId}`, {
      method: 'PATCH',
      body: { enforced },
      ...(enforced ? { deadline: 'long' as const } : {}),
    })
  },

  /** DELETE /api/projects/{projectId}/model/constraints/{constraintId} — remove a constraint (M6). */
  deleteConstraint(projectId: string, constraintId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/model/constraints/${constraintId}`, {
      method: 'DELETE',
    })
  },

  /**
   * POST /api/projects/{projectId}/model/constraints/discover — run LIMA denial-constraint
   * discovery for one enrolled class (Phase 3B). Long-running like `compileModel`, so it only
   * submits and returns the job id to watch; survivors are persisted server-side as unenforced,
   * DISCOVERED-origin constraints. There is no separate accept call — a candidate is reviewed
   * and enforced through the existing `patchConstraint` above.
   */
  discoverConstraints(projectId: string, body: { datasetId: string; classIri: string }): Promise<JobStarted> {
    return request<JobStarted>(`/projects/${projectId}/model/constraints/discover`, {
      method: 'POST',
      body,
    })
  },

  // ── Schema versions (M7) ────────────────────────────────────────────────────

  /** GET /api/schema/versions?projectId= — the project's version history, newest number first. */
  listSchemaVersions(projectId: string): Promise<SchemaVersion[]> {
    return request<SchemaVersion[]>(`/schema/versions?projectId=${encodeURIComponent(projectId)}`)
  },

  /** GET /api/schema/versions/{a}/diff/{b} — class/property-level diff, a → b direction. */
  diffSchemaVersions(a: string, b: string): Promise<SchemaDiff> {
    return request<SchemaDiff>(`/schema/versions/${a}/diff/${b}`, { deadline: 'catalog' })
  },

  /** GET /api/schema/versions/{id}/promote-impact — what a promote of the version takes with it:
   *  the project's products that stop working or read a class it changes, the materialized ones
   *  that turn stale, the enforced rules on a class it removes, and whether the promote would be
   *  accepted. Asks the engine what each product reads, so it takes a catalog's deadline. */
  getPromoteImpact(id: string): Promise<PromoteImpact> {
    return request<PromoteImpact>(`/schema/versions/${id}/promote-impact`, { deadline: 'catalog' })
  },

  /** POST /api/schema/versions/{id}/rollback — restore a HISTORICAL version as a new ACTIVE one. */
  rollbackSchemaVersion(id: string): Promise<SchemaVersion> {
    return request<SchemaVersion>(`/schema/versions/${id}/rollback`, {
      method: 'POST',
      changes: 'schema',
      deadline: 'long',
    })
  },

  // ── Saved worksheets (W-B9) ─────────────────────────────────────────────────

  /** GET /api/projects/{projectId}/worksheets — the project's worksheets, newest save first, no tabs. */
  listWorksheets(projectId: string): Promise<WorksheetSummary[]> {
    return request<WorksheetSummary[]>(`/projects/${projectId}/worksheets`)
  },

  /** GET /api/projects/{projectId}/worksheets/{id} — one worksheet with its tabs. */
  getWorksheet(projectId: string, worksheetId: string): Promise<Worksheet> {
    return request<Worksheet>(`/projects/${projectId}/worksheets/${worksheetId}`)
  },

  /** POST /api/projects/{projectId}/worksheets — save a new worksheet, owned by the caller. */
  createWorksheet(projectId: string, body: SaveWorksheetBody): Promise<Worksheet> {
    return request<Worksheet>(`/projects/${projectId}/worksheets`, { method: 'POST', body })
  },

  /**
   * PUT /api/projects/{projectId}/worksheets/{id} — save over a worksheet the caller owns, naming
   * the version they edited (`If-Match`). A save made elsewhere since is a 409 with errorCode
   * `VERSION_CONFLICT` (kind `conflict`): the caller offers "Load theirs / Save mine as a copy".
   */
  saveWorksheet(projectId: string, worksheetId: string, version: number, body: SaveWorksheetBody): Promise<Worksheet> {
    return request<Worksheet>(`/projects/${projectId}/worksheets/${worksheetId}`, {
      method: 'PUT',
      body,
      headers: { 'If-Match': `"${version}"` },
    })
  },

  /** DELETE /api/projects/{projectId}/worksheets/{id} — the owner's; refused if saved elsewhere since `version`. */
  deleteWorksheet(projectId: string, worksheetId: string, version: number): Promise<void> {
    return request<void>(`/projects/${projectId}/worksheets/${worksheetId}`, {
      method: 'DELETE',
      headers: { 'If-Match': `"${version}"` },
    })
  },

  // ── Data products (M8) ──────────────────────────────────────────────────────

  /** GET /api/projects/{projectId}/products — a project's products, newest first. */
  listProducts(projectId: string): Promise<DataProduct[]> {
    return request<DataProduct[]>(`/projects/${projectId}/products`)
  },

  /** POST /api/projects/{projectId}/products — create; validates the OQL and pins the ACTIVE
   *  schema version. `accessMode` defaults MATERIALIZED server-side when omitted. The origin
   *  (W-B10) is the saved worksheet and tab the query came from — recorded once, never updated. */
  createProduct(
    projectId: string,
    body: {
      name: string; description?: string; oql: string; accessMode?: ProductAccessMode
      originWorksheetId?: string; originTabId?: string
    },
  ): Promise<DataProduct> {
    // Plans the OQL before it answers (J6-F6).
    return request<DataProduct>(`/projects/${projectId}/products`, {
      method: 'POST',
      changes: 'products',
      body,
      deadline: 'long',
    })
  },

  /** POST /api/projects/{projectId}/products/{productId}/materialize — run the OQL to a parquet snapshot, as a job. */
  materializeProduct(projectId: string, productId: string): Promise<JobStarted> {
    return request<JobStarted>(`/projects/${projectId}/products/${productId}/materialize`, {
      method: 'POST',
    })
  },

  /**
   * GET …/products/{productId}/sources — the datasets its plan reads under the ACTIVE schema, with
   * each one's access and copy age (UI Tier C1, J6-F2). Plans the OQL (never runs it), so it takes
   * a planning deadline.
   */
  getProductSources(projectId: string, productId: string): Promise<ProductSources> {
    return request<ProductSources>(`/projects/${projectId}/products/${productId}/sources`, { deadline: 'long' })
  },

  /** GET …/products/{productId}/usage — its metered reads and builds by kind and person (J6-F9). */
  getProductUsage(projectId: string, productId: string, days = 30): Promise<ProductUsage> {
    return request<ProductUsage>(`/projects/${projectId}/products/${productId}/usage?days=${days}`)
  },

  /**
   * GET /api/products/references — what every product of the caller's projects reads (the classes
   * and datasets its OQL names), for "Used by" on dataset and class pages (UI Tier C1). Lowers each
   * product's OQL against the ACTIVE catalog — never plans or runs it — so it takes the catalog's
   * deadline.
   */
  listProductReferences(): Promise<ProductReference[]> {
    return request<ProductReference[]>('/products/references', { deadline: 'catalog' })
  },

  /** GET /api/projects/{projectId}/products/{productId}/preview — first rows of the materialized snapshot. */
  previewProduct(projectId: string, productId: string, limit = 100): Promise<QueryRunResult> {
    return request<QueryRunResult>(
      `/projects/${projectId}/products/${productId}/preview?limit=${limit}`,
      { deadline: 'long' },
    )
  },

  /**
   * GET /api/iceberg/files/{productId}/{snapshotId}/data/data.parquet — every row of a
   * MATERIALIZED product, as the snapshot it serves (J6-F4). Aran's own gated file route: the one
   * the Iceberg surface hands external engines, egress-limited and metered, so no lake URL ever
   * reaches the browser. No timeout, like `exportOql`: a whole product is a bulk read the user asked
   * for. A 404 means the snapshot is no longer the product's current one (refreshed meanwhile) or
   * has no recorded columns (built before V29). `onProgress`/`signal` as `exportOql`'s: the file's
   * `Content-Length` is known up front, so the bar has a total.
   */
  async downloadProductSnapshot(productId: string, snapshotId: string, filename: string, opts: DownloadOptions = {}): Promise<void> {
    // The route is egress-metered, so a tenant over its monthly egress is refused here first: the
    // shared reading gives the licence sentence and the correlation id, as every other path does.
    const { response, correlationId } = await authorizedFetch(
      `/api/iceberg/files/${encodeURIComponent(productId)}/${encodeURIComponent(snapshotId)}/data/data.parquet`,
      { signal: opts.signal },
      (correlationId) => stoppedDownload(correlationId),
    )
    await deliver(response, { filename, correlationId, rows: null, ...opts })
  },

  /** DELETE /api/projects/{projectId}/products/{productId} — remove a product. */
  deleteProduct(projectId: string, productId: string): Promise<void> {
    return request<void>(`/projects/${projectId}/products/${productId}`, {
      method: 'DELETE',
      changes: 'products',
    })
  },

  // ── Cubes (OLAP shaping) ────────────────────────────────────────────────────

  /** GET /api/projects/{projectId}/cubes — a project's cubes, newest first. */
  listCubes(projectId: string): Promise<CubeDto[]> {
    return request<CubeDto[]>(`/projects/${projectId}/cubes`)
  },

  /** GET /api/projects/{projectId}/cubes/evidence — the classes, columns and tiered join
   *  edges the shape-as-cube wizard pre-fills every step from. Plans the whole catalog
   *  server-side, so it gets the long deadline. */
  getCubeEvidence(projectId: string): Promise<CubeEvidence> {
    return request<CubeEvidence>(`/projects/${projectId}/cubes/evidence`, { deadline: 'long' })
  },

  /** POST /api/projects/{projectId}/cubes — write the cube annotations and its products in
   *  one act. Long deadline, for the same reason a materialization is not a round trip. */
  createCube(projectId: string, body: CreateCubeRequest): Promise<CubeDto> {
    return request<CubeDto>(`/projects/${projectId}/cubes`, {
      method: 'POST',
      changes: 'products',
      body,
      deadline: 'long',
    })
  },

  /**
   * GET /api/projects/{projectId}/cubes/{cubeId}/yaml — the cube.yaml, as text.
   *
   * Fetched directly rather than through `request()`, which JSON-parses every body: this
   * endpoint answers text/plain and the YAML *is* the payload. Same minimal shape as
   * `exportOql` above, minus the download plumbing — the caller renders it.
   */
  async getCubeYaml(projectId: string, cubeId: string): Promise<string> {
    // It takes no signal, so any throw is the network's.
    const { response } = await authorizedFetch(`/api/projects/${projectId}/cubes/${cubeId}/yaml`, {}, networkError)
    return response.text()
  },

  /** DELETE /api/projects/{projectId}/cubes/{cubeId} — remove a cube. */
  deleteCube(projectId: string, cubeId: string): Promise<void> {
    // Deletes the cube's star products with it.
    return request<void>(`/projects/${projectId}/cubes/${cubeId}`, {
      method: 'DELETE',
      changes: 'products',
      deadline: 'long',
    })
  },
}


// The transport's public names, so every importer keeps importing them from here.
export { ApiError, DEADLINES, LATE_WRITE_REREAD_MS, kindForStatus } from './http'
export type { ApiErrorKind, Deadline, DownloadOptions, UploadOptions } from './http'
