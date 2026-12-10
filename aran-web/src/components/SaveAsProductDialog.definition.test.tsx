import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { SaveAsProductDialog } from './SaveAsProductDialog'

/**
 * J5-F1: a product saved from the workbench is defined by the run whose result is on screen, and
 * the dialog shows that definition before it is saved — kept in its own file so the access-mode
 * tests beside it stay about access modes.
 */
function render(definition?: string): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <SaveAsProductDialog
        projects={[]} projectId="" onProjectIdChange={() => {}}
        name="" onNameChange={() => {}} description="" onDescriptionChange={() => {}}
        accessMode="MATERIALIZED" onAccessModeChange={() => {}}
        schemaVersionNumber={3} saving={false} error={null} savedId={null}
        onSave={() => {}} onClose={() => {}}
        definition={definition}
      />
    </MemoryRouter>,
  )
}

describe('SaveAsProductDialog definition', () => {
  it('shows the OQL it will save, read-only', () => {
    const html = render('SELECT Paper.title FROM Paper')
    expect(html).toContain('data-testid="product-definition"')
    expect(html).toContain('SELECT Paper.title FROM Paper')
    // Read-only: a <pre>, never an input the page object's "first two inputs" contract would hit.
    expect(html).not.toMatch(/<input[^>]*value="SELECT Paper/)
  })

  it('warns that a LIMIT in the definition caps the product — the builder appends one (J5-F14)', () => {
    const html = render('SELECT Paper.title FROM Paper\nLIMIT 100')
    expect(html).toContain('data-testid="product-definition-limit"')
    expect(html).toContain('at most 100 rows')
    expect(render('SELECT Paper.title FROM Paper')).not.toContain('product-definition-limit')
  })

  it('renders no definition block when none is given', () => {
    expect(render()).not.toContain('product-definition')
  })
})

/** §4.3 S10's additions, on the same DOM contract (project select first, name then description). */
function renderWith(extra: Partial<React.ComponentProps<typeof SaveAsProductDialog>>): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <SaveAsProductDialog
        projects={[]} projectId="" onProjectIdChange={() => {}}
        name="" onNameChange={() => {}} description="" onDescriptionChange={() => {}}
        accessMode="MATERIALIZED" onAccessModeChange={() => {}}
        schemaVersionNumber={3} saving={false} error={null} savedId={null}
        onSave={() => {}} onClose={() => {}}
        definition="SELECT Paper.title FROM Paper"
        {...extra}
      />
    </MemoryRouter>,
  )
}

describe('SaveAsProductDialog — the divergence choice and the origin (S10)', () => {
  it('when the editor changed, says it publishes what produced the result, and when, and offers to run the editor first', () => {
    const html = renderWith({ diverged: true, ranAgo: '14m ago', onRunCurrent: () => {} })
    expect(html).toContain('data-testid="product-divergence"')
    expect(html).toContain('Saving publishes what produced this result (14m ago)')
    expect(html).toContain('data-testid="product-run-current"')
    expect(html).toContain('Run the current text first')
    expect(renderWith({ diverged: false })).not.toContain('product-divergence')
  })

  it('will not take a name longer than the 120 characters the server stores', () => {
    expect(renderWith({})).toMatch(/<input[^>]*id="product-save-name"[^>]*maxLength="120"|<input[^>]*maxLength="120"[^>]*id="product-save-name"/)
  })

  it('says what the product will record as its origin', () => {
    const html = renderWith({ originNote: 'It will record that it came from worksheet “Monthly papers”, tab “Papers”.' })
    expect(html).toContain('data-testid="product-origin-note"')
    expect(html).toContain('worksheet “Monthly papers”')
  })

  it('keeps the page object\'s contract: the project select is the first, name and description the first two text inputs', () => {
    const html = renderWith({ diverged: true, ranAgo: 'just now', onRunCurrent: () => {}, originNote: 'x' })
    expect(html.indexOf('<select')).toBe(html.indexOf('id="product-save-project"') - '<select '.length)
    const inputs = [...html.matchAll(/<input(?![^>]*type="radio")[^>]*id="([^"]+)"/g)].map((m) => m[1])
    expect(inputs.slice(0, 2)).toEqual(['product-save-name', 'product-save-description'])
  })
})
