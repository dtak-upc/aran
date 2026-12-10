import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { AlignmentCreator } from './AlignmentCreator'
import type { SchemaNode } from './types'

const node = (type: string, id = type): SchemaNode => ({ id, iri: `http://x/${id}`, label: id, type })

function render(left: SchemaNode | null, right: SchemaNode | null, queriedAs?: string) {
  return renderToStaticMarkup(
    <AlignmentCreator
      leftSelectedNode={left} rightSelectedNode={right}
      alignmentLabel="doi" setAlignmentLabel={() => {}}
      alignmentType="datatype" setAlignmentType={() => {}}
      relationshipName="" setRelationshipName={() => {}}
      relationshipDirection="forward" setRelationshipDirection={() => {}}
      leftDatasetId="a" rightDatasetId="b" leftGraphLoading={false} rightGraphLoading={false}
      suggesting={false} suggestionError={null} addMappingError={null}
      discoveryCandidateCount={0} discoveryError={null} discovering={false}
      onAddAlignment={() => {}} onSuggest={() => {}} onOpenDiscovery={() => {}} onRunDiscovery={() => {}}
      outcome={queriedAs ? { kind: 'new', sentence: 'A new concept.', queriedAs } : null}
    />,
  )
}

describe('what a person pastes into a query is copyable (J4-F27, D2)', () => {
  it('each picked element offers its IRI to copy, named for the element', () => {
    const html = render(node('class', 'IPaper'), node('class', 'Person'))
    expect(html).toContain('data-testid="align-copy-iri-left"')
    expect(html).toContain('aria-label="Copy the IRI of IPaper"')
    expect(html).toContain('aria-label="Copy the IRI of Person"')
  })

  it('the name a query will use can be copied from the outcome line', () => {
    const html = render(node('datatype', 'doi'), node('datatype', 'doi2'), 'Int_Paper')
    expect(html).toContain('data-testid="align-copy-oql-name"')
    expect(html).toContain('aria-label="Copy the OQL name Int_Paper"')
  })

  it('offers nothing to copy before an element is picked', () => {
    expect(render(null, null)).not.toContain('align-copy-iri')
  })
})

describe('the creator\'s rows wrap instead of overlapping (J3-F22 = J4-F28)', () => {
  it('keeps the label, the kind and the three actions reachable by their testids', () => {
    const html = render(node('class', 'acm'), node('class', 'dblp'))
    for (const id of ['align-label-input', 'align-kind-select', 'align-add', 'align-suggest', 'align-discovery-open']) {
      expect(html, id).toContain(`data-testid="${id}"`)
    }
  })
})
