import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DeferredList, ValidatePanel } from './ValidatePanel'
import { SOURCE_NS } from '@/lib/iri'
import { classAlignmentRefusal } from '@/lib/alignmentOutcome'
import type { DeferredAlignment, ModelMapping } from '@/services/types'

/** The deferred alignment's fix (J4-F8) is offered only when the Align stage can carry it out. */

const deferred = (classA: string, classB: string): DeferredAlignment => ({
  mappingId: 'm1', iriA: `${classA}/title`, iriB: `${classB}/name`, label: 'title', type: 'datatype',
  reason: 'Its classes are not aligned into one integrated class yet', classA, classB,
})

const render = (d: DeferredAlignment) => renderToStaticMarkup(
  <DeferredList deferred={[d]} datasetName={(id) => (id === 'd1' ? 'papers.json' : id)} onAlignClasses={() => {}} testId="t" />,
)

describe('DeferredList — "Align X with Y…" only where Align can pick both (C2 review)', () => {
  it('offers the class alignment for classes of two datasets', () => {
    expect(render(deferred(`${SOURCE_NS}d1/paper`, `${SOURCE_NS}d2/person`))).toContain('data-testid="t-fix-0"')
  })

  it('says why, instead of a button that picks nothing, for two classes of one dataset', () => {
    const html = render(deferred(`${SOURCE_NS}d1/paper`, `${SOURCE_NS}d1/author`))
    expect(html).not.toContain('data-testid="t-fix-0"')
    expect(html).toContain('data-testid="t-same-source-0"')
    expect(html).toContain('both come from papers.json')
  })

  it('offers nothing for a class that is not a source class', () => {
    const html = render(deferred(`${SOURCE_NS}d1/paper`, 'http://www.essi.upc.edu/DTIM/NextiaDI/integration/IPaper'))
    expect(html).not.toContain('t-fix-0')
    expect(html).not.toContain('t-same-source-0')
  })
})

describe('DeferredList — never a fix the Add then refuses', () => {
  const dblp = `${SOURCE_NS}d1/dblp`
  const conference = `${SOURCE_NS}d1/dblp.conference`
  const acm = `${SOURCE_NS}d2/acm`
  const model: ModelMapping[] = [{
    id: 'm0', kind: 'class', sourceIri: acm, targetIri: dblp, label: 'Paper', status: 'ACCEPTED',
    evidence: null, author: null, comment: null, createdAt: '2026-09-01T00:00:00Z',
  }]

  it('says why instead of offering to align a class into a class its dataset is already in', () => {
    const html = renderToStaticMarkup(
      <DeferredList deferred={[deferred(conference, acm)]} datasetName={(id) => (id === 'd1' ? 'dblp' : id)} onAlignClasses={() => {}}
        classAlignmentRefusal={(a, b) => classAlignmentRefusal(model, a, b)} testId="t" />,
    )
    expect(html).not.toContain('data-testid="t-fix-0"')
    expect(html).toContain('data-testid="t-refused-0"')
    expect(html).toContain('Aligning dblp.conference with acm would be refused: dblp and dblp.conference are both classes of one dataset')
    expect(html).toContain('If the accepted alignment that put dblp there pairs the wrong elements, delete it under Accepted alignments in the Align stage.')
  })

  it('still offers the fix the server would accept', () => {
    const html = renderToStaticMarkup(
      <DeferredList deferred={[deferred(`${SOURCE_NS}d3/venue`, acm)]} datasetName={(id) => id} onAlignClasses={() => {}}
        classAlignmentRefusal={(a, b) => classAlignmentRefusal(model, a, b)} testId="t" />,
    )
    expect(html).toContain('data-testid="t-fix-0"')
  })
})

describe('ValidatePanel — where an Int_ name comes from', () => {
  const check = (names: string[]) => renderToStaticMarkup(
    <ValidatePanel datasetName={(id) => id} onCheck={() => {}} state={{
      status: 'ready', checkedAt: '10:00',
      result: {
        status: 'ok', errorCode: null, message: null, appliedMappingIds: [], deferred: [],
        integratedClasses: names.map((name) => ({ iri: `http://x/${name}`, name, sourceClasses: [] })),
      },
    }} />,
  )
  const NOTE = 'A class no alignment names is called Int_ plus its source class. Align it with a label to choose the name.'

  it('says it under the classes when one carries the prefix', () => {
    expect(check(['Paper', 'Int_acm_papers'])).toContain(NOTE)
  })

  it('says nothing when every class was named by an alignment', () => {
    expect(check(['Paper'])).not.toContain('Int_ plus')
  })
})
