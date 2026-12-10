import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { CompilePanel } from './CompilePanel'
import type { IntegrationResult } from './types'

/**
 * The compile-and-promote panel's words (UI audit J4-F22, J4-F25). Rendered in node with
 * `renderToStaticMarkup`, as the rest of the suite; the graph canvas is not reached because no
 * integrated graph is passed.
 */

const noop = () => {}

const RESULT: IntegrationResult = {
  draftVersionId: 'sv-3',
  draftVersionNumber: '3',
  tripleCount: '412',
  unusedAlignments: '[]',
  turtle: '@prefix nx: <http://example.org/nx#> .',
  integrationRunId: 'run-1',
}

function render(opts: { promoted?: boolean; hasBaseline?: boolean; result?: IntegrationResult | null; promoteRefusal?: string | null; rebuildRequired?: boolean; draftClearsRebuild?: boolean } = {}) {
  return renderToStaticMarkup(<MemoryRouter>
    <CompilePanel
      rebuildRequired={opts.rebuildRequired ?? false}
      draftClearsRebuild={opts.draftClearsRebuild}
      onIntegrate={noop}
      integrating={false}
      compileJobId={null}
      selectedProjectId="proj-1"
      enrolledDatasetIds={['ds-1', 'ds-2']}
      incrementalDatasetId=""
      setIncrementalDatasetId={noop}
      canIncrement={false}
      addableDatasetIds={[]}
      datasetName={(id) => id}
      onIncrementalAdd={noop}
      hasBaseline={opts.hasBaseline ?? true}
      integrationResult={opts.result === undefined ? RESULT : opts.result}
      onCompileDone={noop}
      integrationError={null}
      promoted={opts.promoted ?? false}
      onPromoteDraft={noop}
      promoting={false}
      promoteRefusal={opts.promoteRefusal ?? null}
      integratedGraph={null}
      integratedGraphLoading={false}
      integratedGraphError={null}
      integratedSelectedNode={null}
      setIntegratedSelectedNode={noop}
    />
  </MemoryRouter>)
}

describe('CompilePanel — what a promotion changes (J4-F25)', () => {
  it('says the version is live now, with where to query it and where to see it', () => {
    const html = render({ promoted: true })
    expect(html).toContain('align-version-badge')
    expect(html).toMatch(/data-testid="align-promoted-status"[^>]*>v3 is live now\.</)
    expect(html).toMatch(/<a[^>]*href="\/oql"[^>]*>Query it in the workbench<\/a>/)
    expect(html).toMatch(/<a[^>]*href="\/versions"[^>]*>See v3 in Schema versions<\/a>/)
    // It does not say every product now reads the promoted version: a materialized one does not.
    expect(html).not.toContain('Every query and product now reads this version')
    expect(html).toContain('Materialized products keep serving their snapshot')
    expect(html).toContain('virtual products follow it on their next read')
  })

  it('drops the comparison with the active schema once the draft is live: it would describe a promote already made', () => {
    const html = render({ promoted: true })
    expect(html).not.toContain('data-testid="align-draft-changes"')
    expect(html).not.toContain('Changes against the active')
    const restored = render({ promoted: true, result: { ...RESULT, restored: true } })
    expect(restored).not.toContain('data-testid="align-draft-restored"')
    expect(restored).not.toContain('compares it')
  })

  it('shows the comparison before the promote', () => {
    expect(render()).toContain('data-testid="align-draft-changes"')
    expect(render({ result: { ...RESULT, restored: true } })).toContain('data-testid="align-draft-restored"')
  })

  it('keeps the live region mounted and empty before a promote, so the sentence is announced', () => {
    const html = render()
    expect(html).toMatch(/<p role="status" data-testid="align-promoted-status" class="sr-only"><\/p>/)
    expect(html).not.toContain('is live now')
  })
})

describe('CompilePanel — one verb set, expert detail tucked away (J4-F22)', () => {
  it('says "promote the draft", the button\'s own verb, not "accept"', () => {
    const html = render({ hasBaseline: false, result: null })
    expect(html).not.toContain('accept the draft')
    expect(html).toContain('promote the draft')
  })

  it('keeps triple counts and Turtle behind a disclosure rather than in the header', () => {
    const html = render()
    expect(html).not.toContain('Size: 412 Triples')
    expect(html).toContain('data-testid="align-draft-turtle"')
    expect(html).toMatch(/<details[^>]*data-testid="align-draft-turtle"/)
    expect(html).toContain('412 triples')
  })
})

describe('CompilePanel — an unreadable compile report is never "every alignment was used" (C2 review)', () => {
  it('says the report could not be read', () => {
    const html = render({ result: { ...RESULT, unusedAlignments: '{not json' } })
    expect(html).toContain('data-testid="align-draft-deferred-unread"')
    expect(html).toContain('could not be read')
    expect(html).not.toContain('Every accepted alignment was used')
  })

  it('still says so for a report that is really empty', () => {
    expect(render()).toContain('Every accepted alignment was used')
  })
})

describe('CompilePanel — a promote the server would refuse is not offered', () => {
  it('disables the promote and says why beside it', () => {
    const html = render({ promoteRefusal: 'This compile run cannot be promoted: it was already promoted.' })
    expect(html).toMatch(/<button[^>]*data-testid="align-promote"[^>]*\sdisabled=""[^>]*aria-describedby="align-promote-refusal"/)
    expect(html).toMatch(/id="align-promote-refusal"[^>]*>This compile run cannot be promoted: it was already promoted\.</)
  })

  it('offers the promote when nothing refuses it', () => {
    expect(render()).not.toMatch(/<button[^>]*data-testid="align-promote"[^>]*\sdisabled=""/)
  })
})

describe('CompilePanel — the rebuild mark, said as what to do next', () => {
  it('before a rebuild, names what changed and the two steps that clear it', () => {
    const html = render({ rebuildRequired: true, result: null })
    expect(html).toContain('Alignments or sources changed since the last promote: rebuild, then promote, before a single source can be added again.')
    expect(html).toContain('Blocked: alignments or sources changed since the last promote; rebuild and promote first.')
    expect(html).not.toContain('Integrated material')
  })

  it('after a rebuild, says the draft is built and waits for its promote, not "rebuild" again', () => {
    const html = render({ rebuildRequired: true, draftClearsRebuild: true })
    expect(html).toContain('Draft v3 is built: promote it to make it live, or rebuild again if you changed a wrapper or an enrollment since. Adding a single source waits until a rebuild is promoted.')
    expect(html).toContain('Blocked: adding a single source waits until a rebuild is promoted.')
    expect(html).not.toContain('changed since the last promote')
    expect(html).not.toContain('rebuild first')
  })
})

describe('CompilePanel — a draft whose promote would leave the mark', () => {
  it('still says rebuild, then promote', () => {
    const html = render({ rebuildRequired: true, draftClearsRebuild: false })
    expect(html).toContain('Alignments or sources changed since the last promote: rebuild, then promote, before a single source can be added again.')
    expect(html).toContain('Blocked: alignments or sources changed since the last promote; rebuild and promote first.')
    expect(html).not.toContain('promote it to make it live')
  })
})

describe('CompilePanel — the built draft and its promote in one place', () => {
  it('puts the Promote button in the message that says the draft is built', () => {
    const html = render()
    const built = html.slice(html.indexOf('data-testid="align-draft-built"'))
    expect(built).toMatch(/^data-testid="align-draft-built"[^>]*><p[^>]*>Draft v3 is built\. Review its changes below, then promote it\./)
    expect(built.slice(0, built.indexOf('Draft details'))).toContain('data-testid="align-promote"')
    expect(html.match(/data-testid="align-promote"/g)).toHaveLength(1)
  })

  it('keeps graph internals out of the draft details', () => {
    const html = render()
    const details = html.slice(html.indexOf('Draft details'), html.indexOf('data-testid="align-draft-turtle"'))
    expect(details).not.toContain('Graph ID')
    expect(details).not.toContain('RDF triples')
    expect(details).not.toContain('sv-3')
  })
})
