import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { SchemaList } from './SchemaList'
import { ResultPanel } from './ResultPane'
import { PlanTree } from './PlanTree'
import { WorkbenchStatusBar } from './WorkbenchStatusBar'
import { ResultTable } from '../ResultTable'
import type { QueryRunResult } from '../../services/types'
import { queryFailureOf } from '@/lib/queryFailure'
import { checkFindings } from '@/lib/oqlFindings'

/**
 * The test ids the Playwright suite drives the workbench through.
 *
 * <p>The browser suite needs Docker and cannot run here, so a UI refactor can rename or bury a
 * selector and every unit test stays green — `playwright test --list` only *collects* specs, it
 * never resolves a locator. That is exactly what happened when the OQL page was de-cluttered:
 * the check was a grep run from the wrong directory, where "no matches" and "no such file" look
 * identical.
 *
 * <p>These render the real components and assert the ids are still emitted. Not a substitute for
 * running the suite — it cannot catch a control that moved behind a click, only one that stopped
 * being rendered — but it makes the contract explicit and fails in CI rather than an hour into a
 * Docker session.
 *
 * <p>Sourced from `e2e/pages/WorkbenchPage.ts`. Adding a workbench selector there means adding it
 * here. Since the worksheet (UI Tier B1a) the editor is CodeMirror's `.cm-content`, which needs a
 * DOM: its pins — the named textbox, `fill()`, R1–R4 over the real fetch path, and the result
 * actions receiving `lastRun.text` after an edit (R3) — are in `e2eContract.dom.test.tsx`.
 */

/** The schema list reads the catalog itself (re-pointed from CatalogBrowser with UI Tier B1b). */
const CATALOG = {
  empty: false, schemaVersionId: 'v1', versionNumber: 1,
  classes: [
    { name: 'Int_acm', iri: 'http://ex.org/Int_acm', intView: 'int_Int_acm', rowCount: 0, enforcedConstraintCount: 0, sources: [] },
    { name: 'Int_researchers', iri: 'http://ex.org/Int_researchers', intView: 'int_Int_researchers', rowCount: 0, enforcedConstraintCount: 0, sources: [] },
  ],
  joinProperties: [
    { iri: 'http://ex.org/hasAuthor', name: 'hasAuthor', leftClass: 'Int_acm', rightClass: 'Int_researchers', leftCol: 'l', rightCol: 'r' },
  ],
  objectProperties: [
    { iri: 'http://ex.org/wrote', name: 'wrote', domainClass: 'Int_researchers', rangeClass: 'Int_acm' },
  ],
} as never

/** What the server answers a4, whose tenant never promotes — the NO_SCHEMA refusal, read for the card. */
const NO_SCHEMA = queryFailureOf(
  Object.assign(new Error('no active global schema'), { kind: 'invalid', errorCode: 'NO_SCHEMA' }),
  { text: 'SELECT NoSuchClass.nope FROM NoSuchClass', lang: 'oql' }, 150,
)

const RESULT: QueryRunResult = {
  headers: ['title'], headerNames: ['title'],
  rows: [['Federated Query Processing']] as QueryRunResult['rows'],
  rowCount: 1, truncated: false, elapsedMs: 12,
}

describe('workbench e2e selector contract', () => {
  it('the catalog still exposes one testid per class, keyed on the class name', () => {
    // `WorkbenchPage.catalogClassNames()` reads the NAME back out of the attribute rather than
    // the button's text, because the button also renders badges and counts with no separators.
    // So the `catalog-class-${name}` shape is load-bearing, not just the prefix.
    const html = renderToStaticMarkup(
      <SchemaList catalog={CATALOG} lang="oql" onInsert={() => {}} onCopy={() => {}} />,
    )
    expect(html).toContain('data-testid="catalog-class-Int_acm"')
    expect(html).toContain('data-testid="catalog-class-Int_researchers"')
    // Nothing else may start with the prefix the page object scans, or it would count twice.
    expect(html.match(/data-testid="catalog-class-/g)).toHaveLength(2)
  })

  it('the catalog still exposes relationships with the from/to attributes the suite reads', () => {
    // B4's whole claim is observable only here — `catalogRelationships()` reads data-from and
    // data-to off the element, since the rendered row interleaves them with arrows.
    const html = renderToStaticMarkup(
      <SchemaList catalog={CATALOG} lang="oql" onInsert={() => {}} onCopy={() => {}} />,
    )
    expect(html).toContain('data-testid="catalog-rel-hasAuthor"')
    expect(html).toMatch(/data-from="Int_acm"/)
    expect(html).toMatch(/data-to="Int_researchers"/)
    // b4 reads object properties through the same scan: still listed, marked not joinable.
    expect(html).toMatch(/data-testid="catalog-rel-wrote" data-from="Int_researchers" data-to="Int_acm"/)
    expect(html).toContain('not joinable in OQL')
  })

  it('a successful run still renders the results table the suite reads rows from', () => {
    // `rows()` and `column()` both scope `tbody tr` / `thead th` inside this id.
    const html = renderToStaticMarkup(<ResultTable result={RESULT} />)
    expect(html).toContain('data-testid="oql-results"')
    expect(html).toContain('<tbody')
    expect(html).toContain('<thead')
  })

  it("a header's first text node is still its label with the type badge beside it", () => {
    // `column()` and `records()` read each <th>'s FIRST text node; the type (W-B3) comes after it.
    const typed = { ...RESULT, columns: [{ name: 'title', typeName: 'VARCHAR', jdbcType: 12 }] }
    const html = renderToStaticMarkup(<ResultTable result={typed} />)
    expect(html).toMatch(/<th[^>]*>title<span class="th-type"[^>]*>VARCHAR<\/span>/)
    // A screen reader hears the two as two words, not "titleVARCHAR".
    expect(html).toMatch(/<th[^>]*aria-label="title, VARCHAR"/)
  })

  it('a failed run still renders the error banner run() waits on', () => {
    // `run()` settles on results OR error and never neither; losing this id would hang every
    // failing-query spec to its full timeout instead of failing.
    const html = renderToStaticMarkup(
      <MemoryRouter><ResultPanel result={null} failure={NO_SCHEMA} /></MemoryRouter>,
    )
    expect(html).toContain('data-testid="oql-error"')
    // errorText() reads the card's text: the engine's words are in it verbatim.
    expect(html).toContain('no active global schema')
  })

  it('a check-oql finding is listed under oql-diagnostic — never oql-error, which run() would settle on', () => {
    const text = 'SELECT Paper.title FROM Paper'
    const failure = queryFailureOf(
      Object.assign(new Error('Unknown class: Paper'), {
        kind: 'invalid', errorCode: 'INVALID_OQL',
        problem: { title: '', detail: '', status: 422, errorCode: 'INVALID_OQL', data: { stage: 'plan', token: 'Paper', alternatives: '["IPaper"]' } },
      }),
      { text, lang: 'oql' }, 30,
    )
    const html = renderToStaticMarkup(
      <WorkbenchStatusBar
        check={{ status: 'refused', text, failure, findings: checkFindings(failure) }}
        lang="oql" cursor={{ line: 1, column: 1, selected: 0 }} catalog={null}
        onLocate={() => {}} onFix={() => {}}
      />,
    )
    expect(html).toContain('data-testid="oql-diagnostic"')
    expect(html).toContain('Unknown class: Paper')
    expect(html).not.toContain('data-testid="oql-error"')
  })

  it('a running query renders neither oql-results nor oql-error — run() waits on one of them (R4)', () => {
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} running />)
    expect(html).not.toContain('data-testid="oql-results"')
    expect(html).not.toContain('data-testid="oql-error"')
    expect(html).toContain('data-state="running"')
  })

  it('the result panel still renders its table inside the result tab', () => {
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} />)
    expect(html).toContain('data-testid="oql-results"')
  })

  it('the export control is present, and export-all is behind it', () => {
    // Documents a real consequence of folding four verbs into one menu: `oql-export-all` is no
    // longer rendered until the export menu is opened. No spec drives it today — if one ever
    // does, it has to click `oql-export` first, and this test is where that is written down.
    const html = renderToStaticMarkup(
      <ResultPanel result={RESULT} onExportAll={() => {}} />,
    )
    expect(html).toContain('data-testid="oql-export"')
    expect(html).not.toContain('data-testid="oql-export-all"')
  })

  it('withholding the OQL-only callbacks drops their controls — how SQL mode hides them', () => {
    // `/api/query/export` takes `oql`, and a data product is materialised by `materialize-oql`.
    // Neither can back a hand-written SQL statement, so the workbench passes `undefined` for both
    // in SQL mode. That relies on ResultPanel treating the callbacks as the feature flag rather
    // than rendering a button that fails on click — which is what this pins.
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} />)
    expect(html).toContain('data-testid="oql-export"')
    expect(html).not.toContain('data-testid="oql-save-product"')
    expect(html).not.toContain('data-testid="oql-export-all"')
  })

  it('the profiler id is on the Plan tab — the only way a spec can reach the plan tree', () => {
    // `WorkbenchPage.planNodes()` clicks this before reading anything: the plan tree is on the
    // result pane's Plan tab (§4.5), which a run never lands on. The V32/V34 live-validation specs
    // read the optimized plan's leaf through it.
    const html = renderToStaticMarkup(<ResultPanel result={RESULT} />)
    expect(html).toMatch(/role="tab"[^>]*data-testid="oql-profiler"/)
    // ...and the tree really is absent until it is clicked, which is why planNodes() clicks.
    expect(html).not.toContain('data-testid="oql-plan-tree"')
    // rows()/column()/records() click this when the grid is not on screen.
    expect(html).toMatch(/role="tab"[^>]*data-testid="oql-tab-results"/)
  })

  it('the plan tree exposes one node testid per plan operator, with kind and detail on attributes', () => {
    // `planNodes()` reads `data-kind`/`data-detail` off the element rather than its text: the
    // rendered head interleaves the kind chip, the detail, an access chip and a toggle glyph
    // with no separators that survive innerText — same reason as `catalog-class-*`.
    const html = renderToStaticMarkup(
      <PlanTree
        logicalPlan=""
        optimizedPlan="EnumerableProject(...)"
        planShape={JSON.stringify({
          kind: 'PROJECT',
          detail: 'title',
          inputs: [{ kind: 'SCAN', detail: 'u_acm_Int_acm', inputs: [] }],
        })}
      />,
    )
    expect(html).toContain('data-testid="oql-plan-tree"')
    expect(html.match(/data-testid="plan-node"/g)).toHaveLength(2)
    expect(html).toContain('data-kind="PROJECT"')
    expect(html).toContain('data-kind="SCAN"')
    expect(html).toContain('data-detail="u_acm_Int_acm"')
  })

  it("a scan's access mode is its own attribute, so data-detail is always just the table", () => {
    // `WorkbenchPage.planScans()` compares a leaf against `u_`/`int_`/`src_` — it must never
    // have to strip a ", access=…" suffix, and the day one is added to a scan that had none
    // this is what keeps that comparison intact.
    const html = renderToStaticMarkup(
      <PlanTree
        logicalPlan=""
        optimizedPlan="EnumerableTableScan(...)"
        planShape={JSON.stringify({ kind: 'SCAN', detail: 'u_acm_Int_acm, access=FEDERATED', inputs: [] })}
      />,
    )
    expect(html).toContain('data-detail="u_acm_Int_acm"')
    expect(html).toContain('data-access="FEDERATED"')
  })
})
