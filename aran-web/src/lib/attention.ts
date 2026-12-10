import type { AttentionItem, Job } from '@/services/types'
import { datasetPath } from '@/lib/objectPaths'
import {
  isDatasetJob, isFailure, jobFailureReason, jobHref, jobKind, jobObjectLabel, latestJob,
} from '@/lib/jobs'

/**
 * What the home page lists under "Needs attention" (UI audit J1-F11, J1-P9: "the returning landing
 * lists recents, jobs and attention items, each linked to its fix"): the objects the server says
 * are waiting on a person (`DashboardSummary.attention`) and the jobs that failed, each as a row
 * with the page that fixes it.
 *
 * Derived from state, never remembered. A failed job whose object has been retried successfully is
 * not listed (its latest job is what counts); one a person dismissed on the object's card is not
 * either; one the server already lists as a failed dataset or product is that row, said once.
 */

export type AttentionTone = 'error' | 'warning' | 'info'

export interface AttentionRow {
  key: string
  tone: AttentionTone
  title: string
  /** Why, in the object's or job's own words; null when nothing more is known. */
  detail: string | null
  /** The project, for the row's chip. */
  project: string | null
  /** The project to make the working one when the link is followed. */
  projectId: string | null
  /** Where the fix is; null for a failure with no page of its own (the jobs list is the way). */
  to: string | null
  linkLabel: string
}

/** A failed job older than this is history, not something waiting. */
export const FAILED_JOB_WINDOW_MS = 7 * 24 * 3600_000

const TONE_ORDER: Record<AttentionTone, number> = { error: 0, warning: 1, info: 2 }

/** The object a job is about, as a key — so a later success on the same object retires an earlier failure. */
function jobObjectKey(job: Job): string {
  const id = job.subject?.id ?? job.parameters?.datasetId ?? job.parameters?.productId
  return id ?? `${job.jobType}:${job.projectId ?? ''}`
}

function rowOfItem(item: AttentionItem, jobs: readonly Job[], projectNames: Readonly<Record<string, string>>): AttentionRow {
  // The name the rest of Home shows for the project (with its handle when two share a name);
  // the server's own name only for a project this page's list does not hold.
  const project = (item.projectId ? projectNames[item.projectId] : undefined) ?? item.projectName
  const base = { key: `${item.kind}:${item.subjectId ?? item.subjectName}`, project, projectId: item.projectId }
  switch (item.kind) {
    case 'DATASET_FAILED': {
      const failed = item.subjectId ? latestJob(jobs, (j) => isDatasetJob(j, item.subjectId!)) : null
      return {
        ...base, tone: 'error', title: `Dataset ${item.subjectName} failed`,
        detail: failed && isFailure(failed) ? jobFailureReason(failed) : 'Its last bootstrap, import or refresh failed — open it to retry.',
        to: datasetPath(item.subjectId!), linkLabel: 'Open the dataset',
      }
    }
    case 'PRODUCT_FAILED':
      return {
        ...base, tone: 'error', title: `Product ${item.subjectName} failed to build`,
        detail: item.detail ?? 'Its last materialization failed — open it to refresh.',
        to: `/products?product=${item.subjectId}`, linkLabel: 'Open the product',
      }
    case 'DATASET_DRIFTED':
      return {
        ...base, tone: 'warning', title: `Dataset ${item.subjectName} has changed at its source`,
        detail: 'The new shape would break something already compiled, so it was not applied. The active schema still answers queries.',
        to: datasetPath(item.subjectId!), linkLabel: 'Review the changes',
      }
    case 'PRODUCT_STALE':
      return {
        ...base, tone: 'warning', title: `Product ${item.subjectName} is behind the active schema`,
        detail: 'A newer schema version was promoted after its last build. It still serves its last snapshot until it is refreshed.',
        to: `/products?product=${item.subjectId}`, linkLabel: 'Open the product to refresh it',
      }
    case 'SCHEMA_DRAFT':
      return {
        ...base, tone: 'info', title: `Schema ${item.subjectName} is compiled and waiting to be promoted`,
        detail: 'Promoting makes it the schema every query and product reads. Nothing changes until someone does.',
        // The compile belongs to a project's model; with none, Schema versions is where a draft is promoted.
        to: item.projectId ? '/alignments?stage=compile' : '/versions',
        linkLabel: item.projectId ? `Open Alignments to promote ${item.subjectName}` : 'Open Schema versions',
      }
  }
}

export function attentionRows(input: {
  items: readonly AttentionItem[]
  jobs: readonly Job[]
  /** Failed jobs a person acknowledged on an object's card (kept per browser). */
  dismissed: Readonly<Record<string, true>>
  projectNames: Readonly<Record<string, string>>
  now?: number
}): AttentionRow[] {
  const { items, jobs, dismissed, projectNames, now = Date.now() } = input

  const rows = items.map((item) => rowOfItem(item, jobs, projectNames))
  // A dataset or product the server already lists as failed is that row; its job is its reason.
  const covered = new Set(items.filter((i) => i.subjectId && (i.kind === 'DATASET_FAILED' || i.kind === 'PRODUCT_FAILED')).map((i) => i.subjectId))

  const latestByObject = new Map<string, Job>()
  for (const job of jobs) {
    const known = latestByObject.get(jobObjectKey(job))
    if (!known || job.createdAt > known.createdAt) latestByObject.set(jobObjectKey(job), job)
  }
  for (const job of latestByObject.values()) {
    if (!isFailure(job) || dismissed[job.id]) continue
    const ended = Date.parse(job.finishedAt ?? job.createdAt)
    if (!Number.isNaN(ended) && now - ended > FAILED_JOB_WINDOW_MS) continue
    const objectId = job.subject?.id ?? job.parameters?.datasetId ?? job.parameters?.productId
    if (objectId && covered.has(objectId)) continue
    const projectId = job.projectId ?? job.parameters?.projectId ?? null
    const object = jobObjectLabel(job, projectNames)
    const dataset = job.subject?.kind === 'dataset' ? job.subject.id : job.parameters?.datasetId
    const product = job.subject?.kind === 'product' ? job.subject.id : job.parameters?.productId
    rows.push({
      key: `job:${job.id}`,
      tone: 'error',
      title: `${jobKind(job.jobType).label} failed${object !== '—' ? ` for ${object}` : ''}`,
      detail: jobFailureReason(job),
      project: projectId ? (projectNames[projectId] ?? null) : null,
      projectId,
      // A product's job opens that product, not just the list.
      to: product && !dataset ? `/products?product=${product}` : jobHref(job),
      linkLabel: 'Open it',
    })
  }

  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => TONE_ORDER[a.row.tone] - TONE_ORDER[b.row.tone] || a.index - b.index)
    .map(({ row }) => row)
}
