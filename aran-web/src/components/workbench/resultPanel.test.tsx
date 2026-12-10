import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResultPanel } from './ResultPane'
import type { QueryRunResult } from '../../services/types'
import { queryFailureOf } from '@/lib/queryFailure'

/**
 * The result pane's lifecycle (UI audit rules R3/R4), as markup per state: what is on screen for
 * each one. Clicks, focus and the run lifecycle are asserted in a DOM in `resultPane.dom.test.tsx`.
 */

const RESULT: QueryRunResult = {
  headers: ['title'], headerNames: ['title'],
  rows: [['Federated Query Processing']] as QueryRunResult['rows'],
  rowCount: 1000, offset: 0, pageSize: 1000, hasMore: true, truncated: true, elapsedMs: 12,
}

const noop = () => {}

/** A failed run as the workbench reads it — the engine's message kept verbatim. */
const failed = (message: string) =>
  queryFailureOf(Object.assign(new Error(message), { kind: 'invalid', errorCode: 'INVALID_OQL' }), { text: 'SELECT Papr.x FROM Papr', lang: 'oql' }, 150)

describe('ResultPanel — a result is bound to the run that produced it (J5-F1)', () => {
  it('says so when the editor changed since the run, and names what the actions will use', () => {
    const html = renderToStaticMarkup(
      <ResultPanel result={RESULT} stale ranText="SELECT Paper.title FROM Paper" onRunCurrent={noop} onPage={noop} />,
    )
    expect(html).toContain('data-testid="oql-stale"')
    expect(html).toContain('Editor changed since this run')
    expect(html).toContain('paging, export and save use the query that produced this result')
    expect(html).toContain('data-state="stale"')
    // The grid is still the answer to the run — dimmed, not hidden.
    expect(html).toContain('data-testid="oql-results"')
  })

  it('shows no banner while the editor still holds the run text', () => {
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} />)
    expect(html).not.toContain('data-testid="oql-stale"')
    expect(html).toContain('data-state="ok"')
  })
})

describe('ResultPanel — failures and waiting (R4, J5-F11)', () => {
  it('a failure replaces the result: the old grid is never shown under a new error', () => {
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} failure={failed('Unknown class: Papr')} />)
    expect(html).toContain('data-testid="oql-error"')
    expect(html).not.toContain('data-testid="oql-results"')
    expect(html).not.toContain('data-testid="oql-save-product"')
    expect(html).toContain('data-state="error"')
  })

  it('a running query shows neither the previous result nor its actions', () => {
    const html = renderToStaticMarkup(
      <ResultPanel result={RESULT} running onSaveAsProduct={noop} onExportAll={noop} />,
    )
    expect(html).not.toContain('data-testid="oql-results"')
    expect(html).not.toContain('data-testid="oql-export"')
    expect(html).not.toContain('data-testid="oql-save-product"')
    expect(html).toContain('data-state="running"')
  })

  it('stopping the wait says the server may still be working, and shows no result', () => {
    const html = renderToStaticMarkup(<ResultPanel result={null} stopped />)
    expect(html).toContain('data-testid="oql-stopped"')
    expect(html).toContain('Stopped waiting')
    expect(html).toContain('may still be finishing this query on the server')
    expect(html).toContain('up to about four minutes')
    expect(html).not.toContain('data-testid="oql-results"')
    expect(html).toContain('data-state="stopped"')
  })

  it('a stopped Explain is the Plan tab\'s: the result it left stays on the Results tab', () => {
    const plan = renderToStaticMarkup(<ResultPanel result={RESULT} stopped="explain" view="plan" />)
    expect(plan).toContain('data-testid="oql-stopped"')
    expect(plan).toContain('Stopped waiting for the plan')
    expect(plan).toContain('data-state="stopped"')
    const results = renderToStaticMarkup(<ResultPanel result={RESULT} stopped="explain" view="results" />)
    expect(results).not.toContain('data-testid="oql-stopped"')
    expect(results).toContain('data-testid="oql-results"')
    expect(results).toContain('data-state="ok"')
  })
})

describe('ResultPanel — a stale run says so on every tab (B4, R3)', () => {
  it('"schema changed" and "editor changed" sit above the Chart, Plan and Sources read tabs too', () => {
    for (const view of ['results', 'chart', 'plan', 'sources'] as const) {
      const html = renderToStaticMarkup(
        <ResultPanel result={RESULT} view={view} stale ranText="SELECT Paper.title FROM Paper" ranSchemaVersion={2} activeSchemaVersion={3} />,
      )
      expect(html, view).toContain('data-testid="oql-stale"')
      expect(html, view).toContain('data-testid="oql-schema-changed"')
    }
  })
})

describe('ResultPanel — export says what it did (J5-F14)', () => {
  it("shows the finished export's row count", () => {
    const html = renderToStaticMarkup(
      <ResultPanel result={RESULT} onExportAll={noop}
        exportNotice={{ tone: 'ok', text: "Downloaded 100 rows as CSV. Your query's LIMIT 100 applied — remove it to export every row." }} />,
    )
    expect(html).toContain('data-testid="oql-export-notice"')
    expect(html).toContain('Downloaded 100 rows as CSV.')
    expect(html).toContain('LIMIT 100 applied')
  })

  it('an export failure is a notice, not a failure that hides the result it was exporting', () => {
    const html = renderToStaticMarkup(
      <ResultPanel result={RESULT} onExportAll={noop} exportNotice={{ tone: 'error', text: 'Export failed: timeout' }} />,
    )
    expect(html).toContain('Export failed: timeout')
    expect(html).toContain('data-testid="oql-results"')
    expect(html).toContain('data-state="ok"')
  })
})

describe('ResultPanel — the pager', () => {
  it('says beside the pager that each page is a new run, as a muted line and not an alert', () => {
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} onPage={noop} />)
    const start = html.indexOf('data-testid="oql-pager"')
    expect(start).toBeGreaterThan(-1)
    const pager = html.slice(start, html.indexOf('</div>', start))
    expect(pager).toContain('class="result-pager-note" data-testid="oql-pager-note"')
    expect(pager).toContain(
      'Each page runs the query again. Without ORDER BY on a unique column, pages can repeat or skip rows. Export for every row.')
    expect(pager).not.toContain('role="alert"')
  })

  it('has no note on a single-page result, which has no pager', () => {
    const html = renderToStaticMarkup(
      <ResultPanel result={{ ...RESULT, rowCount: 1, hasMore: false, truncated: false }} onPage={noop} />,
    )
    expect(html).not.toContain('oql-pager')
  })
})
