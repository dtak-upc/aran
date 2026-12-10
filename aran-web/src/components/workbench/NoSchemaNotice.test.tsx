import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { NoSchemaNotice } from './NoSchemaNotice'
import type { DashboardSummary } from '@/services/types'
import { summaryFixture } from '@/test/summary'

/** The workbench before any promote (J1-F15 = J5-F16, audit §4.3 S2's guide card). */
const SUMMARY: DashboardSummary = summaryFixture({ projects: 1, repositories: 1, datasets: 3, readyDatasets: 2 })

const html = (summary?: DashboardSummary | null) =>
  renderToStaticMarkup(<MemoryRouter><NoSchemaNotice summary={summary} projectId="p1" /></MemoryRouter>)

describe('NoSchemaNotice', () => {
  it('names the missing prerequisite and links to each step towards it', () => {
    const out = html(SUMMARY)
    expect(out).toContain('No schema is promoted yet')
    expect(out).toContain('href="/datasets"')
    expect(out).toContain('href="/alignments"')
    expect(out).toContain('href="/versions"')
  })

  it('says what the tenant already has: datasets registered and ready', () => {
    expect(html(SUMMARY)).toMatch(/data-testid="wb-no-schema-datasets"> — 3 registered, 2 ready/)
  })

  it('offers "Promote v4" when a compiled DRAFT is waiting', () => {
    const out = html({ ...SUMMARY, projectSchemas: [{ projectId: 'p1', activeSchemaVersion: null, draftSchemaVersion: 4 }] })
    expect(out).toMatch(/data-testid="wb-no-schema-promote"[^>]*>Promote v4</)
    expect(html(SUMMARY)).not.toContain('wb-no-schema-promote')
  })

  it('offers only the draft of the project the workbench reads', () => {
    const other = html({ ...SUMMARY, projectSchemas: [{ projectId: 'p2', activeSchemaVersion: null, draftSchemaVersion: 9 }] })
    expect(other).not.toContain('wb-no-schema-promote')
    expect(other).not.toContain('v9')
  })

  it('with no project at all, the first step creates one and nothing is counted', () => {
    const out = renderToStaticMarkup(<MemoryRouter><NoSchemaNotice noProject /></MemoryRouter>)
    expect(out).toMatch(/data-testid="wb-no-schema-project"><a href="\/projects"[^>]*>Create a project</)
    expect(out).toMatch(/data-testid="wb-no-schema-datasets"> — none yet/)
  })

  it('a count that could not be read is said, never shown as zero', () => {
    expect(html(null)).toContain('the count could not be read')
    expect(html(null)).not.toMatch(/0 registered/)
  })

  // "In the result area, never instead of the editor — oql-editor and Run stay" is asserted
  // rendered, in e2eContract.dom.test.tsx's no-schema case.
})
