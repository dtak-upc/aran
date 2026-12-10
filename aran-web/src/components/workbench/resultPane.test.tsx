import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResultPanel } from './ResultPane'
import type { OqlRewriteResult, QueryCatalog, QueryRunResult } from '../../services/types'

/**
 * The result pane of audit §4.3 S4 and S6, rendered to markup: the four tabs and which one carries
 * `oql-profiler`, the meta line, each stacked banner, a page-only sort and chart that say so (R5),
 * and the Plan and Sources read tabs built from the plan's own `scans`.
 */

const PAGE: QueryRunResult = {
  headers: ['http://ex.org/title'], headerNames: ['title'],
  rows: [['Federated Query Processing']] as QueryRunResult['rows'],
  rowCount: 1000, offset: 0, pageSize: 1000, hasMore: true, truncated: true, elapsedMs: 35,
  planning: { productions: 12_340, budget: 50_000, elapsedMillis: 412, degradation: 'NONE', tripped: null, productionsByRule: {} },
}

const ONE: QueryRunResult = {
  headers: ['http://ex.org/title'], headerNames: ['title'],
  rows: [['a'], ['b']] as QueryRunResult['rows'],
  rowCount: 2, truncated: false, elapsedMs: 3,
}

const CATALOG = {
  empty: false, schemaVersionId: 'v4', versionNumber: 4,
  classes: [{
    iri: 'urn:g:Int_affiliations', name: 'Int_affiliations', intView: 'int_Int_affiliations', rowCount: 2, enforcedConstraintCount: 0,
    sources: [{ datasetId: 'ds-aff', datasetName: 'affiliations', access: 'FEDERATED', dualAccess: true, copyRefreshedAt: null,
      wrapperSql: '', intView: 'int_Int_affiliations', rowCount: 2, columns: [] }],
  }],
  joinProperties: [], objectProperties: [],
} as unknown as QueryCatalog

const PLANNED: QueryRunResult = {
  ...ONE,
  logicalPlan: 'LogicalProject', optimizedPlan: 'EnumerableProject(title)',
  planShape: { kind: 'PROJECT', detail: 'country', inputs: [{ kind: 'SCAN', detail: 'u_ds_aff_Int_affiliations, access=FEDERATED', inputs: [] }] },
  scans: [{ view: 'u_ds_aff_Int_affiliations', classIri: 'urn:g:Int_affiliations', datasetId: 'ds-aff', access: 'FEDERATED' }],
  placement: [{ datasetId: 'ds-aff', chosen: 'FEDERATED', liveCost: 50, snapshotCost: 80, effectiveRows: 2, fullRows: 2,
    reason: 'the copy is stale: refreshed 9 h ago, policy every 1 h × grace 2' }],
  planning: { productions: 9, budget: 5000, elapsedMillis: 4, degradation: 'NONE', tripped: null, productionsByRule: {} },
}

describe('the result pane (audit §4.3 S4)', () => {
  it('has the four tabs; the Plan tab carries oql-profiler and is never the one showing by default', () => {
    const html = renderToStaticMarkup(<ResultPanel result={ONE} />)
    expect(html).toMatch(/role="tablist" aria-label="Result"/)
    for (const id of ['oql-tab-results', 'oql-tab-chart', 'oql-profiler', 'oql-tab-sources']) {
      expect(html).toContain(`data-testid="${id}"`)
    }
    expect(html).toMatch(/data-testid="oql-profiler"[^>]*>Plan</)
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="oql-tab-results"/)
    expect(html).toContain('data-testid="oql-results"')
    expect(html).not.toContain('data-testid="oql-plan-tree"')
  })

  it('the meta line names rows, more, planning, execution and the round trip apart', () => {
    const html = renderToStaticMarkup(<ResultPanel result={PAGE} roundTripMs={912} />)
    const meta = /data-testid="oql-meta">([\s\S]*?)<\/span>/.exec(html)?.[1].replace(/<[^>]+>/g, '')
    expect(meta).toBe('1,000 rows · more available · planned 412 ms · ran 35 ms · 912 ms round trip')
  })

  it('a LIMIT the rows reached is said — the answer stopped at the user\'s cap, not at the end', () => {
    const limited = { ...ONE, rowCount: 2 }
    expect(renderToStaticMarkup(<ResultPanel result={limited} ranText="SELECT X.a FROM X LIMIT 2" />))
      .toContain('data-testid="oql-limit-applied"')
    expect(renderToStaticMarkup(<ResultPanel result={limited} ranText="SELECT X.a FROM X LIMIT 10" />))
      .not.toContain('data-testid="oql-limit-applied"')
    expect(renderToStaticMarkup(<ResultPanel result={limited} ranText="SELECT X.a FROM X" />))
      .not.toContain('data-testid="oql-limit-applied"')
  })

  it('a schema promoted since the run is said on the result it no longer describes', () => {
    const html = renderToStaticMarkup(<ResultPanel result={ONE} ranSchemaVersion={3} activeSchemaVersion={4} />)
    expect(html).toContain('data-testid="oql-schema-changed"')
    expect(html).toContain('it ran on v3; v4 is active now')
    expect(renderToStaticMarkup(<ResultPanel result={ONE} ranSchemaVersion={4} activeSchemaVersion={4} />))
      .not.toContain('oql-schema-changed')
  })

  it('a planning cut short is a banner on the result, with the server setting behind "For admins"', () => {
    const cut = { ...ONE, planning: { productions: 5000, budget: 5000, elapsedMillis: 900, degradation: 'BEST_SO_FAR', tripped: 'PRODUCTION_BUDGET' as const, productionsByRule: {} } }
    const html = renderToStaticMarkup(<ResultPanel result={cut} />)
    expect(html).toContain('data-testid="planning-notice"')
    expect(html).toMatch(/<summary>For admins<\/summary>/)
  })

  it('a paged result sorts "this page" and every header is a keyboard sort control (R5)', () => {
    const html = renderToStaticMarkup(<ResultPanel result={PAGE} />)
    expect(html).toMatch(/<th[^>]*tabindex="0"[^>]*aria-sort="none"/)
    expect(html).toContain('Sort this page by title')
    expect(renderToStaticMarkup(<ResultPanel result={ONE} />)).not.toContain('Sort this page')
  })

  it('the full property IRI is in the header title, with a copy action after the label', () => {
    const html = renderToStaticMarkup(<ResultPanel result={ONE} />)
    expect(html).toMatch(/<th[^>]*title="http:\/\/ex.org\/title/)
    expect(html).toMatch(/<th[^>]*>title<button[^>]*data-testid="oql-col-copy-iri"/)
  })

  it('a chart of one page says it is one page, not the result (J5-F19)', () => {
    const html = renderToStaticMarkup(<ResultPanel result={PAGE} view="chart" />)
    expect(html).toContain('data-testid="oql-chart-scope"')
    expect(html).toContain('Chart of rows 1–1,000 only — this result has more rows than this page.')
  })

  it('the spinner says what is running — an Explain plans, a page fetches — and shows nothing else (R4)', () => {
    expect(renderToStaticMarkup(<ResultPanel result={ONE} running runningKind="explain" />)).toContain('Planning…')
    expect(renderToStaticMarkup(<ResultPanel result={ONE} running runningKind="page" />)).toContain('Fetching the page…')
    const run = renderToStaticMarkup(<ResultPanel result={ONE} running runningKind="run" />)
    expect(run).toContain('Running your query…')
    expect(run).not.toContain('data-testid="oql-results"')
  })

  it('the export menu is behind its trigger, and copy-as-TSV sits beside it', () => {
    const html = renderToStaticMarkup(<ResultPanel result={ONE} onExportAll={() => {}} />)
    expect(html).toMatch(/data-testid="oql-export"[^>]*>|aria-haspopup="menu"[^>]*data-testid="oql-export"/)
    expect(html).not.toContain('data-testid="oql-export-all"')
    expect(html).toContain('data-testid="oql-copy-tsv"')
  })
})

describe('Plan and Sources read (audit §4.3 S6)', () => {
  it('the Plan tab always has a planning line, labels scans in user terms and keeps data-detail raw', () => {
    const html = renderToStaticMarkup(<ResultPanel result={PLANNED} view="plan" catalog={CATALOG} generatedSql="SELECT 1" onOpenSql={() => {}} />)
    expect(html).toContain('data-testid="oql-planning-line"')
    expect(html).toContain('planned in 4 ms · 9 of 5,000 rule productions')
    // The contract (WorkbenchPage.planScans): the raw view on the attribute, the wire access too.
    expect(html).toContain('data-detail="u_ds_aff_Int_affiliations"')
    expect(html).toContain('data-access="FEDERATED"')
    // What a person reads: the dataset, how the relation reads it, and Live instead of FEDERATED.
    expect(html).toMatch(/data-testid="plan-scan-label"><b>affiliations<\/b> · source member through its wrapper \(opaque\)/)
    expect(html).toMatch(/class="pn-badge access"[^>]*>Live</)
    expect(html).toContain('data-testid="oql-open-sql"')
    expect(html).toContain('data-testid="oql-plan-raw"')
  })

  it('a SQL run has no plan of Aran\'s: the line says so instead of going missing', () => {
    const html = renderToStaticMarkup(<ResultPanel result={ONE} ranLang="sql" view="plan" explainDdl="CREATE VIEW v AS SELECT 1" />)
    expect(html).toContain('A SQL statement is not planned by Aran')
    expect(html).toContain('data-testid="oql-explain"')
  })

  it('an Explain is labelled as planned, not run, and its rewrite-oql strings are parsed', () => {
    const explain = {
      sql: 'SELECT 1', logicalPlan: 'L', optimizedPlan: 'O',
      planShape: JSON.stringify(PLANNED.planShape),
      planning: JSON.stringify(PLANNED.planning),
      scans: JSON.stringify(PLANNED.scans),
    } as OqlRewriteResult
    const html = renderToStaticMarkup(<ResultPanel result={null} view="plan" explainResult={explain} catalog={CATALOG} />)
    expect(html).toContain('data-testid="oql-explain"')
    expect(html).toContain('planned, not run')
    expect(html).toContain('planned in 4 ms')
    // The optimizer's SQL reads member and wrapper views too, not only int_ views.
    expect(html).toContain('generated · internal view names · not executed')
  })

  it('Sources read: the dataset, Live, the placement reason verbatim, the rows priced, λ uncalibrated', () => {
    const html = renderToStaticMarkup(<ResultPanel result={PLANNED} view="sources" catalog={CATALOG} />)
    expect(html).toContain('data-testid="oql-sources"')
    expect(html).toMatch(/data-testid="oql-source-row" data-dataset="affiliations" data-access="FEDERATED"/)
    expect(html).toMatch(/data-testid="oql-source-access">Live</)
    expect(html).toContain('the copy is stale: refreshed 9 h ago, policy every 1 h × grace 2')
    expect(html).toContain('~2 of 2 rows est.')
    expect(html).toContain('uncalibrated')
  })

  it('a typed column lands on its header by position, never by name — the engine names columns by IRI (D6)', () => {
    const typed: QueryRunResult = {
      headers: ['http://ex.org/title', 'http://ex.org/year'], headerNames: ['title', 'year'],
      rows: [['A', 2024]] as QueryRunResult['rows'], rowCount: 1, truncated: false, elapsedMs: 1,
      columns: [
        { name: 'http://ex.org/title', typeName: 'VARCHAR', jdbcType: 12 },
        { name: 'http://ex.org/year', typeName: 'BIGINT', jdbcType: -5 },
      ],
    }
    const html = renderToStaticMarkup(<ResultPanel result={typed} />)
    const ths = html.match(/<th[^>]*>.*?<\/th>/g) ?? []
    expect(ths).toHaveLength(2)
    expect(ths[0]).toMatch(/^<th[^>]*>title<span[^>]*data-testid="oql-col-type"[^>]*>VARCHAR</)
    expect(ths[1]).toMatch(/^<th[^>]*>year<span[^>]*data-testid="oql-col-type"[^>]*>BIGINT</)
  })

  it('a plan with no scans says the result was proved empty, not that joins were eliminated (B3)', () => {
    const empty = { ...PLANNED, scans: [], placement: [] }
    const html = renderToStaticMarkup(
      <ResultPanel result={empty} view="sources" catalog={CATALOG} namedClasses={['Int_affiliations', 'Int_researchers']} />,
    )
    expect(html).toContain('data-testid="oql-sources-none"')
    expect(html).toContain('proved this query&#x27;s result is empty, so no source was scanned')
    expect(html).not.toContain('oql-source-eliminated')
    expect(html).not.toContain('Join eliminated')
  })

  it('a class the run named that the plan never read is shown as eliminated', () => {
    const html = renderToStaticMarkup(
      <ResultPanel result={PLANNED} view="sources" catalog={CATALOG} namedClasses={['Int_affiliations', 'Int_researchers']} />,
    )
    expect(html).toMatch(/data-testid="oql-source-eliminated" data-class="Int_researchers"/)
    expect(html).toContain('Join eliminated')
  })
})

/**
 * The result meta line names planning and execution apart (UI audit J5-F13): a Run that planned
 * for 20 s and executed in 35 ms used to read "35 ms".
 */
describe('the result meta line', () => {
  const base: QueryRunResult = {
    headers: ['title'], headerNames: ['title'], rows: [['x']] as QueryRunResult['rows'],
    rowCount: 1, truncated: false, elapsedMs: 35,
  }

  it('shows the planning time the run reported beside the execution time', () => {
    const html = renderToStaticMarkup(<ResultPanel result={{
      ...base,
      planning: { productions: 9, budget: 5000, elapsedMillis: 19_812, degradation: 'NONE', tripped: null, productionsByRule: {} },
    }} />)
    expect(html).toContain('planned 19,812 ms · ran 35 ms')
  })

  it('shows the execution time alone for a raw SQL run, which has no planner report', () => {
    const html = renderToStaticMarkup(<ResultPanel result={base} />)
    expect(html).toContain('35 ms')
    expect(html).not.toContain('planned')
  })
})

/**
 * UI audit J8-F22: a cut-short plan told the analyst reading it to "Raise
 * ARAN_PLANNER_PRODUCTION_BUDGET" — a server environment variable only an operator can set.
 * The notice now says who can act, and keeps the variable behind "For admins".
 */
describe('the planning notice (J8-F22)', () => {
  const EXPLAIN = {
    sql: 'SELECT 1',
    logicalPlan: 'LogicalValues',
    optimizedPlan: 'LogicalValues',
    planning: {
      productions: 5000,
      budget: 5000,
      elapsedMillis: 1200,
      degradation: 'BEST_SO_FAR',
      tripped: 'PRODUCTION_BUDGET',
      productionsByRule: {},
    },
  } as unknown as OqlRewriteResult

  it('addresses the person who can act, with the setting behind "For admins"', () => {
    const html = renderToStaticMarkup(<ResultPanel view="plan" explainResult={EXPLAIN} />)
    expect(html).toContain('data-testid="planning-notice"')
    expect(html).not.toContain('Raise ARAN_PLANNER_PRODUCTION_BUDGET')
    expect(html).toContain('An administrator can raise the planner')
    expect(html).toMatch(/<details[\s\S]*For admins[\s\S]*ARAN_PLANNER_PRODUCTION_BUDGET[\s\S]*<\/details>/)
  })

  it('names the time guard, not the budget, when the time guard stopped planning', () => {
    const timed = { ...EXPLAIN, planning: { ...(EXPLAIN as unknown as { planning: object }).planning, productions: 1200, elapsedMillis: 20_400, tripped: 'WALL_CLOCK' } } as unknown as OqlRewriteResult
    const html = renderToStaticMarkup(<ResultPanel view="plan" explainResult={timed} />)
    expect(html).toContain('An administrator can raise the planner’s time limit to plan it fully.')
    expect(html).toMatch(/<details[\s\S]*ARAN_PLANNER_WALL_CLOCK_GUARD on the Aran server sets the time limit \(20s by default\)[\s\S]*<\/details>/)
    expect(html).not.toContain('ARAN_PLANNER_PRODUCTION_BUDGET')
  })
})
