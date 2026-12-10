/**
 * Jobs you can find (UI audit Tier A6: J8-F7, J2-F5, J2-F24, J3-F7, J6-F7, register F5).
 *
 * A job row stores a type string and ids. Everything a person needs to find their work — what
 * ran, on what, for how long, why it failed, how to run it again — is derived here, once, for the
 * jobs drawer and for each object's own job card, so the two can never describe the same job two
 * ways. Pure: no store, no fetch (a retry takes its API as a parameter).
 *
 * There is no cancel anywhere in this file, deliberately: nothing can stop a running job (D7),
 * and a button that promised to would be the lie this whole package exists to remove.
 */
import type { QueryState } from '@tanstack/react-query'
import type { Dataset, DatasetAccessMode, Job, JobStarted } from '@/services/types'
import { datasetPath } from '@/lib/objectPaths'

export const isTerminal = (job: Pick<Job, 'status'>): boolean =>
  job.status === 'SUCCEEDED' || job.status === 'FAILED' || job.status === 'CANCELLED'

export const isLive = (job: Pick<Job, 'status'>): boolean =>
  job.status === 'PENDING' || job.status === 'RUNNING'

export const isFailure = (job: Pick<Job, 'status'>): boolean =>
  job.status === 'FAILED' || job.status === 'CANCELLED'

/**
 * A job that ended without applying what it read because a person must decide first: a new
 * version held for review (`held`, J2-F23), or a re-bootstrap whose schema the drift gate withheld
 * (`applied=false`). It SUCCEEDED — nothing failed and there is nothing to retry — so it is
 * neither shown as a failure nor counted as one, and not as a plain success either: it is said in
 * the warning tone, with the way to the decision. Fivetran and Airbyte show a held schema change
 * as "action required", not as a failed sync.
 */
export function awaitsDecision(job: Pick<Job, 'status' | 'result'>): boolean {
  return job.status === 'SUCCEEDED' && (job.result?.held === 'true' || job.result?.applied === 'false')
}

/**
 * The job an object's own card shows, or null: one still running, a failure nobody dismissed, or —
 * only when the caller says its decision still waits — one held for review. Live comes before
 * dismissed, so dismissing a card never hides a run in progress.
 */
export function jobForCard(
  job: Job | null,
  dismissed: Readonly<Record<string, unknown>>,
  opts: { awaitingDecision?: boolean } = {},
): Job | null {
  if (!job) return null
  if (isLive(job)) return job
  if (dismissed[job.id]) return null
  return isFailure(job) || (opts.awaitingDecision && awaitsDecision(job)) ? job : null
}

/** Why a job awaiting a decision waits, in the job's own words; never a blank. */
export function decisionReason(job: Pick<Job, 'result'>): { message: string; summary: string | null } {
  const message = job.result?.message ?? null
  const summary = job.result?.driftSummary ?? null
  if (message) return { message, summary }
  return { message: summary ?? 'A schema change waits for your review before it is applied.', summary: null }
}

export interface JobKind {
  /** What the drawer's "kind" column says. */
  label: string
  /** The operational title a job card shows, in the `aran …` style. */
  command: string
  /** What a dataset's History tab calls it, saying what the job did to the dataset. */
  history?: string
}

const KINDS: Record<string, JobKind> = {
  'dataset:bootstrap': { label: 'Bootstrap', command: 'aran bootstrap', history: 'Bootstrap (schema read)' },
  'operator:bootstrapping:bootstrap': { label: 'Bootstrap', command: 'aran bootstrap', history: 'Bootstrap (schema read)' },
  'dataset:import': { label: 'Import', command: 'aran import', history: 'Import (copy into the lake)' },
  'dataset:refresh': { label: 'Refresh', command: 'aran refresh', history: 'Refresh (copy taken again)' },
  'dataset:version': { label: 'New version', command: 'aran upload version', history: 'New version uploaded' },
  'dataset:version-apply': { label: 'Apply new version', command: 'aran apply version', history: 'New version applied' },
  'product:materialize': { label: 'Materialize', command: 'aran materialize' },
  'model:compile': { label: 'Rebuild', command: 'aran rebuild' },
  'model:incremental-integrate': { label: 'Add source', command: 'aran add source' },
  'model:discover-constraints': { label: 'Discover constraints', command: 'aran discover constraints' },
  'operator:profiling:profile': { label: 'Profile', command: 'aran profile', history: 'Profiling' },
}

export function jobKind(jobType: string): JobKind {
  const known = KINDS[jobType]
  if (known) return known
  const parts = jobType.split(':')
  if (parts[0] === 'operator' && parts.length >= 3) {
    if (parts[1] === 'join-discovery') return { label: 'Discover joins', command: 'aran discover joins' }
    return { label: `${parts[1]} · ${parts.slice(2).join(':')}`, command: `aran ${parts[1]} ${parts.slice(2).join(':')}` }
  }
  return { label: jobType, command: `aran ${jobType}` }
}

/** A job's line in a dataset's History tab; a type the tab has no phrase for shows as stored. */
export function historyLabel(jobType: string): string {
  return jobKind(jobType).history ?? jobType
}

type DotVariant = 'ok' | 'warn' | 'err' | 'idle' | 'accent'

/** The colour of a job's status dot, by status. */
const JOB_STATUS_DOT: Record<Job['status'], DotVariant> = {
  PENDING: 'idle',
  RUNNING: 'accent',
  SUCCEEDED: 'ok',
  FAILED: 'err',
  CANCELLED: 'warn',
}

/**
 * A job's status dot, for the job card and the jobs drawer alike: its status, or — for a job held
 * for review — the warning tone and "held for review", never the failure's. No job yet reads as
 * pending.
 */
export function jobDot(job: Pick<Job, 'status' | 'result'> | null): { variant: DotVariant; label: string } {
  if (job && awaitsDecision(job)) return { variant: 'warn', label: 'held for review' }
  const status = job?.status ?? 'PENDING'
  return { variant: JOB_STATUS_DOT[status], label: status.toLowerCase() }
}

/** The parameters a job keeps that name what it read, when the object itself has no name any more. */
const NAMING_PARAMETERS = ['tableName', 'stream', 'tableIdentifier', 'objectKey']

/**
 * What the job ran on, in words: the name the server resolved, else a table the job read, else
 * the project, else a short id saying the object is gone — never an empty cell.
 */
export function jobObjectLabel(job: Job, projectNames: Record<string, string> = {}): string {
  const subject = job.subject
  if (subject?.name) return subject.name
  for (const key of NAMING_PARAMETERS) {
    const value = job.parameters?.[key]
    if (value) return value
  }
  if (subject?.kind === 'project' || (!subject && job.projectId)) {
    const id = subject?.id ?? job.projectId!
    if (projectNames[id]) return projectNames[id]
  }
  if (subject) return `deleted ${subject.kind} ${subject.id.slice(0, 8)}`
  return '—'
}

const datasetIdOf = (job: Job): string | undefined =>
  job.subject?.kind === 'dataset' ? job.subject.id : job.parameters?.datasetId

/** Where the object a job ran on lives in the app, or null when there is no page for it. */
export function jobHref(job: Job): string | null {
  const datasetId = datasetIdOf(job)
  if (job.jobType.startsWith('model:')) return '/alignments'
  if (datasetId) return datasetPath(datasetId)
  if (job.subject?.kind === 'product' || job.parameters?.productId) return '/products'
  return null
}

/** How long the job has run (or ran): from `startedAt`, which the server recorded. */
export function jobDurationMs(job: Job, now: number = Date.now()): number | null {
  if (!job.startedAt) return null
  const start = Date.parse(job.startedAt)
  const end = job.finishedAt ? Date.parse(job.finishedAt) : now
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  return Math.max(0, end - start)
}

/**
 * What a dataset's live bootstrap, import or refresh is doing, as a button label — "Refreshing…" —
 * or null when none runs. The dataset's own refresh control says it instead of offering a second,
 * concurrent run (J2-F11).
 */
export function datasetBusyLabel(job: Job | null): string | null {
  if (!job || !isLive(job)) return null
  if (job.jobType === 'dataset:refresh') return 'Refreshing…'
  if (job.jobType === 'dataset:import') return 'Importing…'
  if (job.jobType === 'dataset:version') return 'Checking the new version…'
  if (job.jobType === 'dataset:version-apply') return 'Applying the new version…'
  return 'Bootstrapping…'
}

/**
 * A finished new copy that queries do not read yet: a refresh, a new version or an applied one of a
 * dataset read from its copy. Queries read the copy the ACTIVE schema version pins, so the new one
 * is read once a rebuild that includes it is promoted. A new version is always of an upload (the
 * server refuses one for a dataset read live); a refresh says so only when this tab knows the
 * dataset is read from its copy (`accessMode`), since a dataset read live is served differently.
 */
export function readsNewCopyLater(job: Job, accessMode: DatasetAccessMode | undefined): boolean {
  if (job.status !== 'SUCCEEDED' || awaitsDecision(job)) return false
  if (job.jobType === 'dataset:version' || job.jobType === 'dataset:version-apply') return true
  return job.jobType === 'dataset:refresh' && accessMode === 'SNAPSHOT'
}

/** The dataset a job ran on, if it ran on one. */
export const jobDatasetId = (job: Job): string | undefined => datasetIdOf(job)

/** The failure a person reads: the job's own message, never a blank. */
export function jobFailureReason(job: Job): string {
  return job.errorMessage ?? (job.status === 'CANCELLED' ? 'The job was cancelled.' : 'The job failed without a message.')
}

/**
 * A bootstrap, import or refresh that SUCCEEDED but whose profiling step did not run: the dataset
 * is usable, so the job is not a failure, but without this sentence its Profile tab was empty with
 * no reason given. Null for every other job.
 */
export function profilingSkipped(job: Pick<Job, 'status' | 'result'> | null): string | null {
  if (!job || job.status !== 'SUCCEEDED' || job.result?.profiling !== 'failed') return null
  const reason = (job.result.profilingError ?? 'no reason was given').trim().replace(/\.+$/, '')
  return `Profiling did not run: ${reason}. Run it again from the Profile tab.`
}

/** The newest job satisfying `match`, or null. */
export function latestJob(jobs: Iterable<Job>, match: (job: Job) => boolean): Job | null {
  let best: Job | null = null
  for (const job of jobs) {
    if (!match(job)) continue
    if (!best || job.createdAt > best.createdAt) best = job
  }
  return best
}

/** A job that moves a dataset's bootstrap status: bootstrap, import, refresh. */
export function isDatasetJob(job: Job, datasetId: string): boolean {
  if (datasetIdOf(job) !== datasetId) return false
  return job.jobType.startsWith('dataset:') || job.jobType === 'operator:bootstrapping:bootstrap'
}

export function isProfilingJob(job: Job, datasetId: string): boolean {
  return job.jobType === 'operator:profiling:profile' && job.parameters?.datasetId === datasetId
}

export function isProductJob(job: Job, productId: string): boolean {
  return job.jobType === 'product:materialize' && job.parameters?.productId === productId
}

export function isModelJob(job: Job, projectId: string): boolean {
  return (job.jobType === 'model:compile' || job.jobType === 'model:incremental-integrate')
    && (job.projectId === projectId || job.parameters?.projectId === projectId)
}

/**
 * Whether a page following one job (`heldId`, whose latest known state is `held`) should follow
 * `live` instead: nothing is held, or what is held has ended and a different job now runs — a
 * rebuild retried from the jobs drawer while its failed predecessor's card was still up. A held
 * job the store has not seen yet is one this page just started, and is kept.
 */
export function shouldReattach(held: Job | null | undefined, heldId: string | null, live: Job | null): boolean {
  if (!live) return false
  if (!heldId) return true
  if (heldId === live.id) return false
  return !!held && isTerminal(held)
}

export interface ResolvedStatus<S extends string> {
  status: S | 'FAILED'
  /** The last job's failure, when there is one to say. */
  reason: string | null
  /** The stage a live job reported; null when it reported none. */
  stage: string | null
  /** A job is working on it right now. */
  live: boolean
}

/**
 * Register F5: a dataset row saying PENDING is only as true as the job behind it. When that job
 * has ended in failure the row is Failed, with the job's reason — whether the row caught up or a
 * restart left it stranded. A row the server already calls FAILED gets the reason too (J2-F5).
 */
export function resolveDatasetStatus(rowStatus: string | undefined, job: Job | null): ResolvedStatus<string> {
  const status = rowStatus ?? 'PENDING'
  if (!job) return { status, reason: null, stage: null, live: false }
  if (status === 'PENDING' && isFailure(job)) {
    return { status: 'FAILED', reason: jobFailureReason(job), stage: null, live: false }
  }
  if (status === 'FAILED' && isLive(job)) {
    // A retry is running: the row is being bootstrapped again, not failed.
    return { status: 'PENDING', reason: null, stage: job.progressStage, live: true }
  }
  if (status === 'FAILED') {
    return { status, reason: isFailure(job) ? jobFailureReason(job) : null, stage: null, live: false }
  }
  if (status === 'PENDING' && isLive(job)) {
    return { status, reason: null, stage: job.progressStage, live: true }
  }
  return { status, reason: null, stage: null, live: isLive(job) }
}

/**
 * J6-F7: MATERIALIZING is only true while a materialize job is live. A failed job makes the
 * product FAILED with its reason; with no live job, nothing is running, so nothing may keep the
 * refresh button disabled.
 */
export function resolveProductStatus(
  status: string,
  job: Job | null,
): { status: string; reason: string | null; live: boolean } {
  const live = !!job && isLive(job)
  if (status === 'MATERIALIZING' && job && isFailure(job)) {
    return { status: 'FAILED', reason: jobFailureReason(job), live: false }
  }
  return { status, reason: job && isFailure(job) ? jobFailureReason(job) : null, live }
}

/**
 * Whether a product's refresh must wait (J6-F7, register residue of UA4's review): a materialize
 * job is live, or the row says MATERIALIZING and nothing this page knows has ended it — the jobs
 * list has not loaded yet, or holds no finished materialization of this product. Nothing on the
 * server stops two concurrent materializations of one product, so enabling the button on a guess
 * starts a second one. Once the list shows the run finished, the button comes back even if the
 * row still reads MATERIALIZING (a stranded row the startup sweep has not failed).
 */
export function materializeBusy(status: string, latest: Job | null, jobsLoaded: boolean): boolean {
  if (latest && isLive(latest)) return true
  if (status !== 'MATERIALIZING') return false
  return !jobsLoaded || !latest
}

export interface JobSections {
  running: Job[]
  failed: Job[]
  recent: Job[]
}

/**
 * The jobs drawer's three lists, each newest first: what is running, what failed (the thing a
 * person opens the drawer to find), and what finished.
 */
export function jobSections(jobs: Iterable<Job>): JobSections {
  const all = [...jobs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return {
    running: all.filter(isLive),
    failed: all.filter(isFailure),
    recent: all.filter((j) => j.status === 'SUCCEEDED'),
  }
}

/** Failures that ended after `seenAt` — what the top bar's jobs button flags until the drawer is opened. */
export function unseenFailures(jobs: Iterable<Job>, seenAt: number): number {
  let n = 0
  for (const job of jobs) {
    if (!isFailure(job)) continue
    const at = Date.parse(job.finishedAt ?? job.createdAt)
    if (!Number.isNaN(at) && at > seenAt) n += 1
  }
  return n
}

/** The routes a retry can re-invoke — `api`'s own signatures, injected so this stays pure. */
export interface RetryApi {
  bootstrapDataset(datasetId: string): Promise<JobStarted>
  refreshDataset(projectId: string, repoId: string, datasetId: string): Promise<JobStarted>
  materializeProduct(projectId: string, productId: string): Promise<JobStarted>
  compileModel(projectId: string): Promise<JobStarted>
  incrementalIntegrate(projectId: string, datasetId: string): Promise<JobStarted>
  discoverConstraints(projectId: string, body: { datasetId: string; classIri: string }): Promise<JobStarted>
  submitOperator(operatorId: string, payload: { operation: string; parameters: Record<string, string> }): Promise<JobStarted>
  applyPendingVersion(projectId: string, repoId: string, datasetId: string): Promise<JobStarted>
}

export interface RetryAction {
  label: string
  run: () => Promise<JobStarted>
}

/**
 * Run the same operation again, where one exists: the route that started this kind of job, with
 * the ids it was started for. Offered only for a failed or cancelled job, and never guessed — an
 * import whose repository is unknown, or a rebuild without a project, gets no retry at all.
 */
export function retryFor(job: Job, ops: RetryApi): RetryAction | null {
  if (!isFailure(job)) return null
  const p = job.parameters ?? {}
  const projectId = job.projectId ?? p.projectId ?? null
  const datasetId = datasetIdOf(job) ?? null
  switch (job.jobType) {
    case 'dataset:bootstrap':
    case 'operator:bootstrapping:bootstrap':
      if (!datasetId) return null
      return { label: 'Retry bootstrap', run: () => ops.bootstrapDataset(datasetId) }
    case 'dataset:import':
    case 'dataset:refresh': {
      // An import registers its upstream as a refresh policy, so re-reading it IS the retry.
      const repositoryId = job.subject?.repositoryId ?? null
      if (!datasetId || !projectId || !repositoryId) return null
      return {
        label: job.jobType === 'dataset:import' ? 'Retry import' : 'Retry refresh',
        run: () => ops.refreshDataset(projectId, repositoryId, datasetId),
      }
    }
    case 'dataset:version-apply': {
      // The held version is still held after a failed apply (DatasetVersionService), so applying
      // it again is the retry. A held upload (`dataset:version`) has none: it waits on a review.
      const repositoryId = job.subject?.repositoryId ?? null
      if (!datasetId || !projectId || !repositoryId) return null
      return { label: 'Retry apply', run: () => ops.applyPendingVersion(projectId, repositoryId, datasetId) }
    }
    case 'product:materialize':
      if (!projectId || !p.productId) return null
      return { label: 'Retry materialize', run: () => ops.materializeProduct(projectId, p.productId) }
    case 'model:compile':
      if (!projectId) return null
      return { label: 'Retry rebuild', run: () => ops.compileModel(projectId) }
    case 'model:incremental-integrate':
      if (!projectId || !datasetId) return null
      return { label: 'Retry add', run: () => ops.incrementalIntegrate(projectId, datasetId) }
    case 'model:discover-constraints':
      if (!projectId || !datasetId || !p.classIri) return null
      return {
        label: 'Retry discovery',
        run: () => ops.discoverConstraints(projectId, { datasetId, classIri: p.classIri }),
      }
  }
  const parts = job.jobType.split(':')
  if (parts[0] === 'operator' && parts.length >= 3) {
    const operatorId = parts[1]
    const operation = parts.slice(2).join(':')
    return { label: 'Retry', run: () => ops.submitOperator(operatorId, { operation, parameters: { ...p } }) }
  }
  return null
}

/**
 * Whether a held version's dataset still holds it, from the dataset list this tab has read; or
 * undefined when that list cannot say. A list read before the job ended, or marked stale since,
 * still shows the dataset as it was before the version was held: it would call a decision that
 * waits "resolved". The drawer does not observe the list, so an invalidation does not refetch it
 * while another page is open.
 */
export function heldVersionPending(
  list: Pick<QueryState<Dataset[]>, 'data' | 'dataUpdatedAt' | 'isInvalidated'> | undefined,
  datasetId: string,
  finishedAt: string | null,
): boolean | undefined {
  if (!list || list.isInvalidated || finishedAt == null || list.dataUpdatedAt <= Date.parse(finishedAt)) {
    return undefined
  }
  const dataset = list.data?.find((d) => d.id === datasetId)
  return dataset ? dataset.pendingVersion != null : undefined
}
