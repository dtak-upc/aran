import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DatasetProfileTab } from './DatasetProfileTab'
import type { ProfileLoad } from './profileModel'
import type { ProfileGroup, StoredColumnProfile } from '@/services/types'

function column(name: string, overrides: Partial<StoredColumnProfile> = {}): StoredColumnProfile {
  return {
    columnName: name, columnIndex: 0, sourceType: 'BIGINT',
    cardinality: 40, entropy: 5.1, uniqueness: 1, incompleteness: 0,
    frequencyAvg: 1, frequencyMin: 1, frequencyMax: 1, frequencySd: 0, frequencyIqr: 0,
    valPctMin: 0.025, valPctMax: 0.025, valPctStd: 0, constancy: 0.025,
    lenMaxWord: 6, lenMinWord: 6, lenAvgWord: 6,
    numberWords: 40, wordsCntMax: 1, wordsCntMin: 1, wordsCntAvg: 1, wordsCntSd: 0,
    firstWord: 'acm001', lastWord: 'acm040', emptyColumn: false, binaryColumn: false,
    commonValues: ['acm001'], commonValuesSoundex: [],
    ...overrides,
  }
}

const SNAPSHOT: ProfileGroup = { subject: 'SNAPSHOT', classIri: null, keyEvidence: true, columns: [column('paper_id'), column('year')] }
const HARVESTED: ProfileGroup = { subject: 'HARVESTED', classIri: null, keyEvidence: false, columns: [column('paper_id', { entropy: null })] }

function render(load: ProfileLoad | null, extra: { running?: boolean; runErrors?: Record<string, string> | null; hasSnapshot?: boolean; readsLive?: boolean; activity?: React.ReactNode; profilingSkipped?: string | null } = {}) {
  return renderToStaticMarkup(
    <DatasetProfileTab
      datasetId="ds-1"
      load={load}
      running={extra.running ?? false}
      runErrors={extra.runErrors ?? null}
      hasSnapshot={extra.hasSnapshot ?? true}
      readsLive={extra.readsLive}
      onRunProfiling={() => {}}
      onRetry={() => {}}
      activity={extra.activity}
      profilingSkipped={extra.profilingSkipped}
    />,
  )
}

describe('DatasetProfileTab — stored evidence (J3-F1)', () => {
  it('shows the profile bootstrap already stored, with no invitation to re-run it from scratch', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT] })
    expect(html).toContain('data-testid="dataset-profile-metrics"')
    expect(html).toContain('Cardinality count')
    expect(html).toContain('paper_id')
    expect(html).toContain('Refresh profile')
    expect(html).not.toContain('does not have a cached column profile')
    expect(html).not.toContain('data-testid="dataset-run-profiling"')
  })

  it('names each generation and says which ones are not key evidence', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT, HARVESTED] })
    expect(html).toContain('Snapshot')
    expect(html).toContain('Catalog statistics')
    expect(html).toContain('not key evidence')
  })

  it('draws the key-evidence chip in the success token, legible on the light theme too', () => {
    // emerald-400 on white is ~2.5:1 at 9px; the token's light value passes AA (tokenContrast.test.ts).
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT] })
    expect(html).toMatch(/class="[^"]*\btext-success\b[^"]*"[^>]*>key evidence</)
    expect(html).not.toMatch(/text-emerald-400[^"]*"[^>]*>key evidence</)
  })

  it('offers a first run only when nothing is stored', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [] })
    expect(html).toContain('data-testid="dataset-run-profiling"')
    expect(html).toContain('No stored profile')
  })

  it('does not blame the profiling service for a profile bootstrap may still be writing', () => {
    // Bootstrap sets READY before its auto-profiling runs, so a just-ready dataset has no
    // profile yet for an ordinary reason; the copy used to call that an outage.
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [] })
    expect(html).toContain('profiling may still be running')
    expect(html).not.toContain('usually means the profiling service was unreachable')
    expect(html).toContain('data-testid="dataset-profile-recheck"')
  })

  it('picks a generation with toggle buttons, not radios that ignore the arrow keys', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT, HARVESTED] })
    expect(html).not.toContain('role="radio')
    expect(html).toContain('aria-label="Which stored profile to show"')
    expect(html).toMatch(/aria-pressed="true" data-testid="dataset-profile-group-SNAPSHOT"/)
    expect(html).toMatch(/aria-pressed="false" data-testid="dataset-profile-group-HARVESTED"/)
  })

  it('renders a failed read as a failure with a retry, never as "no profile"', () => {
    const html = render({ datasetId: 'ds-1', status: 'error', message: 'Gateway timeout' })
    expect(html).toContain('Gateway timeout')
    expect(html).toContain('Retry')
    expect(html).not.toContain('data-testid="dataset-run-profiling"')
    expect(html).not.toContain('No stored profile')
  })
})

describe('DatasetProfileTab — the overview grid comes first (J3-F10)', () => {
  const year = column('year', { columnIndex: 1, cardinality: 5, uniqueness: 0.125, incompleteness: 0.6 })
  const WITH_RUN: ProfileGroup = {
    ...SNAPSHOT,
    run: {
      rowCount: 40, elapsedMs: 1380, profiledAt: '2026-10-01T10:05:00Z',
      excluded: [{ column: 'fax', reason: 'every value is NULL, so there is nothing to measure' }],
      errors: [{ column: 'notes', reason: 'out of memory' }],
    },
    columns: [column('paper_id'), year],
  }

  it('lists every column in a grid above the detail, so the key candidate is found by reading', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [WITH_RUN] })
    expect(html).toContain('data-testid="dataset-profile-overview"')
    expect(html.indexOf('dataset-profile-overview')).toBeLessThan(html.indexOf('dataset-profile-detail'))
    expect(html).toContain('data-testid="dataset-profile-row-paper_id"')
    expect(html).toContain('data-testid="dataset-profile-row-year"')
    expect(html).toContain('data-testid="dataset-profile-key-paper_id"')
    expect(html).not.toContain('data-testid="dataset-profile-key-year"')
  })

  it('opens on the first column, so the detail is never blank and the metric labels stay on screen', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [WITH_RUN] })
    expect(html).toContain('data-testid="dataset-profile-metrics"')
    expect(html).toMatch(/data-testid="dataset-profile-column-paper_id" aria-pressed="true"/)
    expect(html).toMatch(/data-testid="dataset-profile-column-year" aria-pressed="false"/)
    // e2e/pages/DatasetsPage.runProfiling waits for this label.
    expect(html).toContain('Cardinality count')
  })

  it('says how many rows the numbers are over, when they were taken and how long it took', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [WITH_RUN] })
    expect(html).toMatch(/data-testid="dataset-profile-run"[^>]*>40 rows · profiled .* UTC · took 1\.4 s</)
  })

  it('lists the columns with no profile apart: nothing to measure is information, a failure is a warning', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [WITH_RUN] })
    expect(html).toContain('data-testid="dataset-profile-excluded"')
    expect(html).toContain('every value is NULL, so there is nothing to measure')
    expect(html).toContain('data-testid="dataset-profile-run-errors"')
    expect(html).toContain('out of memory')
    // A standing fact on every open of the tab is not news: no alert unless a run just reported it.
    expect(html).not.toContain('role="alert"')
  })

  it('announces failures a run in this tab just reported', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [WITH_RUN] }, { runErrors: { title: 'cannot cast' } })
    expect(html).toMatch(/role="alert"[^>]*data-testid="dataset-profile-run-errors"/)
    expect(html).toContain('cannot cast')
  })

  it('drops the "Empty column" row: a stored profile is never of an empty column', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [WITH_RUN] })
    expect(html).not.toContain('Empty column')
    expect(html).not.toContain('The column is empty')
  })

  it('says an empty snapshot has no rows instead of looking unprofiled', () => {
    const html = render({
      datasetId: 'ds-1', status: 'ready',
      groups: [{ ...SNAPSHOT, columns: [], run: { rowCount: 0, elapsedMs: 3, profiledAt: '2026-10-01T10:05:00Z', excluded: [], errors: [] } }],
    })
    expect(html).toContain('The snapshot has 0 rows')
    expect(html).toContain('data-testid="dataset-profile-empty-generation"')
    expect(html).not.toContain('data-testid="dataset-profile-metrics"')
    expect(html).not.toContain('data-testid="dataset-run-profiling"')
  })

  it('shows catalog estimates as estimates: ~ on the distinct count and no example or length', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [HARVESTED] })
    expect(html).toContain('Distinct (est.)')
    expect(html).toMatch(/~40/)
    expect(html).not.toContain('data-testid="dataset-profile-key-paper_id"')
  })
})

describe('DatasetProfileTab — one dataset at a time (J3-F8)', () => {
  it("never renders another dataset's profile, whatever arrived last", () => {
    const html = render({ datasetId: 'ds-OTHER', status: 'ready', groups: [SNAPSHOT] })
    expect(html).not.toContain('paper_id')
    expect(html).not.toContain('Cardinality count')
  })
})

describe('DatasetProfileTab — partial failures (J3-F9)', () => {
  it('names the columns the last run could not profile', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT] },
      { runErrors: { title: 'Conversion Error: cannot cast' } })
    expect(html).toContain('title')
    expect(html).toContain('Conversion Error: cannot cast')
  })

  it('renders a missing metric as a dash instead of crashing the page', () => {
    const broken = column('venue', { frequencyAvg: null as unknown as number, lenAvgWord: undefined as unknown as number })
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [{ ...SNAPSHOT, columns: [broken] }] })
    expect(html).toContain('venue')
    expect(html).toContain('—')
  })
})

describe('DatasetProfileTab plain language (J3-F19 — carried from the A1 truth pass)', () => {
  it('says what profiling is doing, not which operator it invokes', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [] }, { running: true })
    expect(html).not.toContain('aran invoke')
    expect(html).not.toContain('CTE')
    expect(html).toContain('role="status"')
  })

  it('renders the profiling job card above the evidence when one is given (J3-F7)', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT] }, { activity: <span>job card</span> })
    expect(html).toContain('data-testid="dataset-profile-job"')
    expect(html).toContain('job card')
  })
})

describe('DatasetProfileTab — a dataset with no stored copy', () => {
  const empty: ProfileLoad = { datasetId: 'ds-1', status: 'ready', groups: [] }

  it('says, without an error colour, that a dataset read live has no copy to profile', () => {
    const html = render(empty, { hasSnapshot: false, readsLive: true })
    expect(html).toContain('This dataset is read live from its source. There is no stored copy to profile.')
    expect(html).not.toContain('dataset-profile-no-copy')
    expect(html).not.toMatch(/data-testid="dataset-profile-live"[^>]*class="[^"]*error/)
    expect(html).not.toMatch(/class="[^"]*text-error[^"]*"[^>]*data-testid="dataset-profile-live"/)
    expect(html).not.toContain('data-testid="dataset-run-profiling"')
  })

  it('keeps the error line, in words a user reads, for a dataset that should have a copy and has none', () => {
    const html = render(empty, { hasSnapshot: false })
    expect(html).toMatch(/class="[^"]*text-error[^"]*"[^>]*data-testid="dataset-profile-no-copy"/)
    expect(html).toContain('This dataset has no stored copy yet, so there is nothing to profile.')
    expect(html).not.toContain('metadata')
    expect(html).not.toContain('snapshot ID')
    expect(html).not.toContain('dataset-profile-live')
  })
})

describe('DatasetProfileTab — profiling that did not run', () => {
  const SENTENCE = 'Profiling did not run: the sidecar answered 503. Run it again from the Profile tab.'

  it('says why an empty tab is empty, beside the way to run it again', () => {
    const html = render({ datasetId: 'ds-1', status: 'ready', groups: [] }, { profilingSkipped: SENTENCE })
    expect(html).toContain('data-testid="dataset-profile-skipped"')
    expect(html).toContain(SENTENCE)
    expect(html).toContain('data-testid="dataset-run-profiling"')
  })

  it('says it above an older stored profile too, and not while a run is in flight', () => {
    expect(render({ datasetId: 'ds-1', status: 'ready', groups: [SNAPSHOT] }, { profilingSkipped: SENTENCE }))
      .toContain(SENTENCE)
    expect(render({ datasetId: 'ds-1', status: 'ready', groups: [] }, { profilingSkipped: SENTENCE, running: true }))
      .not.toContain(SENTENCE)
  })
})
