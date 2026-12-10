import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Job } from '../services/types'

/**
 * The jobs drawer (UI audit J8-F7): running, failed and recent jobs with kind, object, start,
 * duration, stage or failure reason, and a Retry where one exists — and a failed list said as
 * such, never shown as "no jobs". No jsdom: the pure `JobsDrawerView`.
 */

vi.mock('../services/api', () => ({
  api: { jobEvents: () => () => {}, listJobs: async () => [], bootstrapDataset: async () => ({ jobId: 'n' }) },
}))

const PALE = /\btext-(rose|red|pink|violet|purple)-(50|100|200|300|400)\b/

const NOW = Date.parse('2026-09-25T12:00:00Z')

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1', projectId: 'p1', jobType: 'dataset:bootstrap', status: 'RUNNING',
    parameters: { datasetId: 'd1' }, progressStage: null, progressPercent: null, result: null,
    errorCode: null, errorMessage: null, createdBy: null, createdAt: '2026-09-25T11:50:00Z',
    startedAt: '2026-09-25T11:55:00Z', finishedAt: null,
    subject: { kind: 'dataset', id: 'd1', name: 'researchers.json', repositoryId: 'r1' }, ...overrides,
  }
}

async function render(props: Record<string, unknown>) {
  const { JobsDrawerView } = await import('./JobsDrawer')
  const noop = () => {}
  return renderToStaticMarkup(
    <JobsDrawerView jobs={[]} loadState="ready" loadError={null} now={NOW} projectNames={{ p1: 'Bibliography' }}
      retrying={null} retryErrors={{}} onRefresh={noop} onClose={noop} onOpen={noop} onRetry={noop}
      {...props} />,
  )
}

describe('JobsDrawerView', () => {
  it('lists a running job by kind and object, with its stage, start and running time', async () => {
    const html = await render({ jobs: [job({ progressStage: 'extracting schema' })] })
    expect(html).toContain('jobs-running')
    expect(html).toContain('Bootstrap')
    expect(html).toContain('researchers.json')
    expect(html).toContain('extracting schema')
    expect(html).toContain('started 5 min ago')
    // Exactly "5 min" — formatDuration drops the seconds past a minute; "ran 5 min 0 s" would pass a prefix match.
    expect(html).toContain('<span>ran 5 min</span>')
    expect(html).not.toContain('0 s')
  })

  it('a job started "in the future" of this browser\'s clock reads "just now", never "started in 3 min" (clock skew)', async () => {
    // The server stamped the start three minutes after this tab's clock says it is.
    const html = await render({ jobs: [job({ startedAt: new Date(NOW + 3 * 60_000).toISOString() })] })
    expect(html).toContain('started just now')
    expect(html).not.toContain('started in')
  })

  it('says a succeeded bootstrap whose profiling did not run, with the reason, and not as a failure', async () => {
    const html = await render({ jobs: [job({
      id: 'job-p', status: 'SUCCEEDED', finishedAt: '2026-09-25T11:56:00Z',
      result: { applied: 'true', profiling: 'failed', profilingErrorCode: 'PROFILING_ERROR', profilingError: 'the sidecar answered 503.' },
    })] })
    expect(html).toContain('jobs-profiling-skipped-job-p')
    expect(html).toContain('Profiling did not run: the sidecar answered 503. Run it again from the Profile tab.')
    expect(html).not.toContain('jobs-retry-job-p')
  })

  it('lists a failure with its code, its reason and a Retry of the same operation', async () => {
    const html = await render({ jobs: [job({
      id: 'job-f', status: 'FAILED', errorCode: 'BOOTSTRAP_FAILED',
      errorMessage: 'two arrays of primitives: tags, ids', finishedAt: '2026-09-25T11:56:00Z',
    })] })
    expect(html).toContain('jobs-failed')
    expect(html).toContain('BOOTSTRAP_FAILED')
    expect(html).toContain('two arrays of primitives: tags, ids')
    expect(html).toContain('jobs-retry-job-f')
    expect(html).toContain('Retry bootstrap')
  })

  // The server's sentence is shown as it came: an unanticipated failure's reference is what a
  // person quotes to an administrator, and the code tells a timeout from a fault.
  it('shows a timeout\'s code and an unanticipated failure\'s reference as the server wrote them', async () => {
    const reference = 'The operation failed on the server. Trying again may work; if it keeps failing, give your administrator this reference: 3f0c9a12-77aa.'
    const html = await render({ jobs: [
      job({ id: 'job-t', status: 'FAILED', errorCode: 'JOB_TIMEOUT', errorMessage: 'The job ran longer than 2 hours and was ended.', finishedAt: '2026-09-25T11:56:00Z' }),
      job({ id: 'job-u', status: 'FAILED', errorCode: 'OPERATOR_EXECUTION_FAILURE', errorMessage: reference, finishedAt: '2026-09-25T11:57:00Z' }),
    ] })
    expect(html).toContain('JOB_TIMEOUT')
    expect(html).toContain('OPERATOR_EXECUTION_FAILURE')
    expect(html).toContain('this reference: 3f0c9a12-77aa.')
    expect(html).toContain('select-text')
  })

  it('names a rebuild by its project', async () => {
    const html = await render({ jobs: [job({
      jobType: 'model:compile', status: 'SUCCEEDED', parameters: { projectId: 'p1' }, subject: null,
      finishedAt: '2026-09-25T11:57:00Z',
    })] })
    expect(html).toContain('jobs-recent')
    expect(html).toContain('Rebuild')
    expect(html).toContain('Bibliography')
  })

  it('says a failed list failed — it does not render as "no jobs"', async () => {
    const html = await render({ loadState: 'error', loadError: 'request failed: 503' })
    expect(html).toContain('jobs-drawer-error')
    expect(html).toContain('request failed: 503')
    expect(html).not.toContain('jobs-drawer-empty')
  })

  it('draws failures and a failed list with the skin\u2019s tokens, never pale palette text (WCAG AA)', async () => {
    const html = await render({
      loadState: 'error', loadError: 'request failed: 503',
      jobs: [job({ id: 'job-f', status: 'FAILED', errorCode: 'BOOTSTRAP_FAILED', errorMessage: 'lake down',
        finishedAt: '2026-09-25T11:56:00Z' })],
      retryErrors: { 'job-f': 'Could not start the job again.' },
    })
    expect(html).toContain('bg-destructive text-destructive-foreground')
    // The list's load error, and each failed job's reason, Retry and retry error. The StatusDot
    // label beside a job's name is J8-F11's (package D2), not this one.
    expect(html.slice(html.indexOf('jobs-drawer-error'), html.indexOf('<section'))).not.toMatch(PALE)
    const failure = html.slice(html.indexOf('text-[11px] text-error'))
    expect(failure).toContain('BOOTSTRAP_FAILED')
    expect(failure).not.toMatch(PALE)
  })

  it('says there are no jobs only when the list loaded and was empty', async () => {
    expect(await render({})).toContain('jobs-drawer-empty')
    expect(await render({ loadState: 'loading' })).toContain('Loading jobs')
  })

  it('offers no cancel, and says why', async () => {
    const html = await render({ jobs: [job()] })
    expect(html).toContain('a running job cannot be cancelled')
    expect(html).not.toMatch(/<button[^>]*>[^<]*cancel/i)
  })

  it('lists a version held for review with what finished, in the warning tone — never among the failed (C3 review)', async () => {
    const held = job({
      id: 'job-h', jobType: 'dataset:version', status: 'SUCCEEDED', finishedAt: '2026-09-25T11:56:00Z',
      result: { held: 'true', applied: 'false', message: 'The new version was not applied.' },
    })
    const html = await render({ jobs: [held] })
    expect(html).not.toContain('data-testid="jobs-failed"')
    expect(html).toContain('data-testid="jobs-recent"')
    expect(html).toContain('jobs-held-job-h')
    expect(html).toContain('held for review')
    expect(html).toContain('The new version was not applied.')
    expect(html).not.toContain('text-error')
  })

  // The job's result is frozen when it ends; whether the decision still waits is the dataset's.
  describe('a held version says whether its decision still waits', () => {
    const held = job({
      id: 'job-h', jobType: 'dataset:version', status: 'SUCCEEDED', finishedAt: '2026-09-25T11:56:00Z',
      result: { held: 'true', applied: 'false', message: 'The new version was not applied.' },
    })

    it('says it is resolved once the dataset holds no version', async () => {
      const html = await render({ jobs: [held], pendingOf: () => false })
      expect(html).toContain('jobs-held-resolved-job-h')
      expect(html).toContain('Resolved: the held version was applied or discarded.')
      expect(html).not.toContain('jobs-held-review-job-h')
    })

    it('leads to the review while the dataset still holds it', async () => {
      const html = await render({ jobs: [held], pendingOf: () => true })
      expect(html).toContain('jobs-held-review-job-h')
      expect(html).toContain('Open the dataset to review it')
      expect(html).not.toContain('jobs-held-resolved-job-h')
    })

    it('claims neither when this tab does not know the dataset', async () => {
      const html = await render({ jobs: [held], pendingOf: () => undefined })
      expect(html).not.toContain('jobs-held-resolved-job-h')
      expect(html).not.toContain('jobs-held-review-job-h')
    })
  })

  describe('a new copy of a dataset held as a copy says when queries read it', () => {
    const done = (over: Partial<Job>) => job({ status: 'SUCCEEDED', finishedAt: '2026-09-25T11:56:00Z', result: {}, ...over })
    const NOTE = 'Queries read the new copy once the schema is rebuilt and promoted.'

    it('after a new version or an applied one, with a way to the dataset', async () => {
      for (const jobType of ['dataset:version', 'dataset:version-apply']) {
        const html = await render({ jobs: [done({ id: 'job-v', jobType })] })
        expect(html).toContain('data-testid="jobs-new-copy-job-v"')
        expect(html).toContain(NOTE)
        expect(html).toContain('Open the dataset')
      }
    })

    it('after a refresh only of a dataset read from its copy, never one read live', async () => {
      const refresh = done({ id: 'job-r', jobType: 'dataset:refresh' })
      expect(await render({ jobs: [refresh], accessOf: () => 'SNAPSHOT' })).toContain(NOTE)
      expect(await render({ jobs: [refresh], accessOf: () => 'LIVE_WITH_COPY' })).not.toContain(NOTE)
      // Not known from this tab's lists: no claim.
      expect(await render({ jobs: [refresh] })).not.toContain(NOTE)
    })

    it('not for a version held for review, a failure, a run in progress or another kind of job', async () => {
      const held = done({ jobType: 'dataset:version', result: { held: 'true', applied: 'false' } })
      expect(await render({ jobs: [held] })).not.toContain(NOTE)
      expect(await render({ jobs: [job({ jobType: 'dataset:version', status: 'FAILED' })] })).not.toContain(NOTE)
      expect(await render({ jobs: [job({ jobType: 'dataset:version' })] })).not.toContain(NOTE)
      expect(await render({ jobs: [done({ jobType: 'dataset:bootstrap' })] })).not.toContain(NOTE)
    })
  })
})
