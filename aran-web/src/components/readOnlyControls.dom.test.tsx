import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { DriftReport, Job } from '@/services/types'
import { VIEWER_REASON, readOnlyProps } from '@/lib/projectAccess'
import { SchemaDriftPanel } from './SchemaDriftPanel'
import { LocalGraphModal } from './LocalGraphModal'
import { JobCardView } from './JobCard'
import { DatasetFailureNote } from './datasets/DatasetFailureNote'

/**
 * The controls a dataset's page reaches outside its header, each of which starts a change: the
 * drift review's decisions, the source graph's re-read, and a failed job's Retry. In a project the
 * caller only reads, each is disabled and names the sentence that says why; elsewhere each is
 * exactly as it was.
 */

vi.mock('@/components/SchemaGraphCanvas', () => ({ SchemaGraphCanvas: () => null }))

const REPORT: DriftReport = {
  datasetId: 'd',
  baselineHash: 'a',
  candidateHash: 'b',
  impacts: [{
    change: {
      kind: 'COLUMN_RENAMED', classIri: 'urn:c', propertyIri: 'urn:c/x', replacementIri: 'urn:c/y',
      before: 'x', after: 'y', confidence: 0.9, detail: 'x renamed to y',
    },
    severity: 'BREAKING',
    affected: [{ mappingId: 'm', kind: 'datatype', status: 'ACCEPTED', matchedIri: 'urn:i/x' }],
    reason: 'An accepted alignment points at x.',
  }],
}

function expectRefusedWith(control: HTMLElement, reason: string) {
  expect(control).toBeDisabled()
  const note = document.getElementById(control.getAttribute('aria-describedby') ?? '')
  expect(note).toHaveTextContent(reason)
}

function driftPanel(readOnlyReason: string | null) {
  return render(
    <SchemaDriftPanel
      report={REPORT}
      selectedRenames={['urn:c/x']}
      onToggleRename={() => {}}
      onApplyAnyway={() => {}}
      onRepairAndApply={() => {}}
      onCancel={() => {}}
      pendingVersion={{ filename: 'trials.csv', uploadedAt: '2026-12-01T10:00:00Z', uploadedBy: null }}
      onDiscardVersion={() => {}}
      readOnlyReason={readOnlyReason}
    />,
  )
}

describe('the drift review in a project the caller only reads', () => {
  it('disables applying, repairing and discarding, with the reason; Decide later stays', () => {
    driftPanel(VIEWER_REASON)
    expectRefusedWith(screen.getByTestId('drift-force'), VIEWER_REASON)
    expectRefusedWith(screen.getByTestId('drift-repair'), VIEWER_REASON)
    expectRefusedWith(screen.getByTestId('drift-discard-version'), VIEWER_REASON)
    expect(screen.getByTestId('drift-cancel')).toBeEnabled()
  })

  it('leaves every decision enabled for someone who may change the project', () => {
    driftPanel(null)
    for (const id of ['drift-force', 'drift-repair', 'drift-discard-version']) {
      expect(screen.getByTestId(id)).toBeEnabled()
    }
    expect(screen.queryByTestId('read-only-note')).toBeNull()
  })
})

describe('the source graph in a project the caller only reads', () => {
  const modal = (readOnlyReason: string | null) => render(
    <LocalGraphModal
      dataset={{ id: 'd', name: 'trials.csv' } as never}
      graphData={null}
      selectedNode={null}
      onNodeSelect={() => {}}
      instanceRef={{ current: null }}
      graphLoading={false}
      bootstrapLoading={false}
      onReBootstrap={() => {}}
      onClose={() => {}}
      isDark={false}
      readOnlyReason={readOnlyReason}
    />,
  )

  it('disables re-reading the source schema, with the reason', () => {
    modal(VIEWER_REASON)
    expectRefusedWith(screen.getByTestId('local-graph-rebootstrap'), VIEWER_REASON)
  })

  it('leaves it enabled otherwise', () => {
    modal(null)
    expect(screen.getByTestId('local-graph-rebootstrap')).toBeEnabled()
  })
})

describe('a failed job\'s Retry in a project the caller only reads', () => {
  const note = <p id="note">{VIEWER_REASON}</p>

  it('disables the dataset row\'s Retry, with the reason', () => {
    render(<>{note}<DatasetFailureNote name="trials.csv" reason="boom" retryLabel="Retry bootstrap"
      onRetry={() => {}} retryProps={readOnlyProps(VIEWER_REASON, 'note')} /></>)
    expectRefusedWith(screen.getByTestId('datasets-retry-trials.csv'), VIEWER_REASON)
  })

  it('disables the job card\'s Retry, with the reason', () => {
    const job = {
      id: 'j', projectId: 'p', jobType: 'dataset:refresh', status: 'FAILED', parameters: { datasetId: 'd' },
      progressStage: null, progressPercent: null, result: null, errorCode: 'X', errorMessage: 'boom',
      createdBy: null, createdAt: '2026-12-01T10:00:00Z', startedAt: '2026-12-01T10:00:01Z',
      finishedAt: '2026-12-01T10:00:02Z', subject: { kind: 'dataset', id: 'd', name: 'trials.csv', repositoryId: 'r' },
    } as Job
    render(<>{note}<JobCardView job={job} now={null} retry={{ label: 'Retry', run: async () => ({ jobId: 'n' }) }}
      onRetry={() => {}} retryReadOnly={readOnlyProps(VIEWER_REASON, 'note')} /></>)
    expectRefusedWith(screen.getByTestId('job-card-retry'), VIEWER_REASON)
  })
})
