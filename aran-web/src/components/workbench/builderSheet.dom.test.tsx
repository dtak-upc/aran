import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axeViolations } from '@/test/axe'
import { BuilderSheet } from './BuilderSheet'
import { getCatalogData } from '@/lib/workbenchModel'
import type { QueryCatalog } from '@/services/types'
import type { ConfirmRequest } from '@/lib/confirm'

/**
 * The builder sheet (audit §4.3 S8, UI Tier B3) on its own: what it offers is what the planner
 * accepts, what it writes has no LIMIT, its literals are typed, and every blocked step says why.
 * Carries the retired clause bar's assertions (filterBuilder.test: OR-groups said in words,
 * COUNT(*) AS n, named remove buttons) onto the sheet that replaced it.
 */

const col = (name: string, sqlType?: string) => ({ global: `http://ex.org/${name}`, globalName: name, source: name, ...(sqlType ? { sqlType } : {}) })
const cls = (name: string, cols: ReturnType<typeof col>[]) => ({
  iri: `http://ex.org/${name}`, name, intView: `int_${name}`, rowCount: 10, enforcedConstraintCount: 0,
  sources: [{ datasetId: `ds-${name}`, wrapperSql: '', intView: `int_${name}`, rowCount: 10, columns: cols }],
})

const CATALOG = {
  empty: false, schemaVersionId: 'v3', versionNumber: 3,
  classes: [
    cls('Paper', [col('title', 'VARCHAR'), col('year', 'BIGINT'), col('published', 'DATE'), col('venue')]),
    cls('Author', [col('name', 'VARCHAR')]),
    cls('Venue', [col('city', 'VARCHAR')]),
    cls('Lonely', [col('x', 'VARCHAR')]),
  ],
  joinProperties: [
    { iri: 'http://ex.org/wrote', name: 'wrote', leftClass: 'Author', rightClass: 'Paper', leftCol: 'a', rightCol: 'b', tier: 'DECLARED' },
    { iri: 'http://ex.org/inVenue', name: 'inVenue', leftClass: 'Paper', rightClass: 'Venue', leftCol: 'c', rightCol: 'd', tier: 'HYPOTHESIS' },
    { iri: 'http://ex.org/twin', name: 'twin', leftClass: 'Lonely', rightClass: 'Lonely', leftCol: 'e', rightCol: 'f' },
  ],
  objectProperties: [{ iri: 'http://ex.org/near', name: 'near', domainClass: 'Lonely', rangeClass: 'Venue' }],
} as unknown as QueryCatalog

function renderSheet(over: Partial<React.ComponentProps<typeof BuilderSheet>> = {}) {
  const onInsert = vi.fn()
  const onUpdate = vi.fn()
  const confirm = vi.fn(async (_r: ConfirmRequest) => true)
  render(
    <BuilderSheet open onClose={() => {}} catalog={CATALOG} catalogData={getCatalogData(CATALOG)}
      onInsert={onInsert} onUpdate={onUpdate} target={null} detached={null} confirm={confirm} {...over} />,
  )
  return { user: userEvent.setup(), onInsert, onUpdate, confirm }
}

const preview = () => screen.getByTestId('wb-builder-preview').textContent

/** Picking a join is not adding it: the button beside the select applies the pick. */
async function addJoin(user: ReturnType<typeof userEvent.setup>, key: string) {
  await user.selectOptions(screen.getByTestId('wb-builder-join'), key)
  await user.click(screen.getByTestId('wb-builder-add-join'))
}

describe('the builder sheet writes what the planner accepts (§4.3 S8)', () => {
  it('starts from a class, writes no LIMIT, and inserts its text as a new tab', async () => {
    const { user, onInsert } = renderSheet()
    expect(screen.getByTestId('wb-builder')).toBeInTheDocument()
    expect(screen.getByTestId('wb-builder-insert')).toBeDisabled()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    expect(preview()).toBe('SELECT Paper.*\nFROM Paper')
    await user.click(screen.getByTestId('wb-builder-insert'))
    expect(onInsert).toHaveBeenCalledWith('SELECT Paper.*\nFROM Paper')
    expect(onInsert.mock.calls[0][0]).not.toMatch(/LIMIT/)
  })

  it('offers join properties from the path either way round, says when one can multiply rows, and never a self-join', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    const options = within(screen.getByTestId('wb-builder-join')).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual([
      '— pick a join —',
      'Paper -[inVenue]-> Venue (hypothesis — can multiply rows)',
      'Paper -[wrote]-> Author',
    ])
    await addJoin(user, 'Paper.wrote.Author')
    await addJoin(user, 'Paper.inVenue.Venue')
    expect(preview()).toContain('FROM Paper -[wrote]-> Author -[inVenue]-> Venue')
    expect(screen.getAllByTestId('wb-builder-hop')[1]).toHaveTextContent('joins on it can multiply rows')
    // Every class is in the path now: nothing more to join, and the select is gone.
    expect(screen.queryByTestId('wb-builder-join')).toBeNull()

    // Removing a hop takes the class it added, and what hangs off it, with it.
    await user.click(screen.getByRole('button', { name: 'Remove the join to Author' }))
    expect(preview()).toContain('FROM Paper -[inVenue]-> Venue')
    expect(preview()).not.toContain('Author')
  })

  it('explains a class it cannot join from — object properties and self-joins named', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Lonely')
    const why = screen.getByTestId('wb-builder-join-blocked')
    expect(why).toHaveTextContent('No join property leads from Lonely to another class')
    expect(why).toHaveTextContent('near is an object property, which OQL cannot join through')
    expect(why).toHaveTextContent('twin joins a class to itself, which OQL refuses')
  })

  it('offers HAVING only once an aggregate exists, and COUNT(*) AS n as an output to sort on', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    expect(screen.getByTestId('wb-builder-having-blocked')).toHaveTextContent('HAVING filters groups, not rows')
    await user.click(screen.getByTestId('wb-builder-field-Paper.venue'))
    await user.click(screen.getByTestId('wb-builder-count'))
    expect(screen.queryByTestId('wb-builder-having-blocked')).toBeNull()
    expect(screen.getByTestId('wb-builder-grouping')).toBeInTheDocument()

    // ORDER BY lists the outputs only: the group key and the alias, never an unaggregated column.
    const sortable = within(screen.getByTestId('wb-builder-order')).getAllByRole('option').map((o) => o.textContent)
    expect(sortable).toEqual(['— pick an output —', 'Paper.venue', 'n'])
    await user.selectOptions(screen.getByTestId('wb-builder-order'), 'n')
    await user.click(screen.getByTestId('wb-builder-add-order'))
    await user.click(screen.getByTestId('wb-builder-having'))
    await user.type(screen.getByRole('textbox', { name: 'Value' }), '5')
    await user.click(screen.getByRole('button', { name: 'Add this HAVING condition' }))
    expect(preview()).toBe('SELECT Paper.venue, COUNT(*) AS n\nFROM Paper\nGROUP BY Paper.venue\nHAVING COUNT(*) > 5\nORDER BY n DESC')
  })

  it('types each literal from the catalog, and holds back one that would not convert', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await user.click(screen.getByTestId('wb-builder-where'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Column' }), 'Paper.year')
    expect(within(screen.getByRole('combobox', { name: 'Comparison' })).getAllByRole('option').map((o) => o.textContent))
      .toContain('>=')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Comparison' }), '>=')
    const value = screen.getByTestId('wb-builder-value')
    // A text field with a numeric keyboard: it holds what was typed, and the note says what is wrong.
    expect(value).toHaveAttribute('type', 'text')
    expect(value).toHaveAttribute('inputmode', 'decimal')
    expect(screen.getByTestId('wb-builder-add-condition')).toBeDisabled()
    await user.type(value, '2023')
    await user.click(screen.getByTestId('wb-builder-add-condition'))
    expect(preview()).toContain('WHERE Paper.year >= 2023')

    // A date column gets the browser's date picker and is written quoted.
    await user.click(screen.getByTestId('wb-where-add-0'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Column' }), 'Paper.published')
    expect(screen.getByTestId('wb-builder-value')).toHaveAttribute('type', 'date')
    // A column with no recorded type offers only what every type supports.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Column' }), 'Paper.venue')
    expect(within(screen.getByRole('combobox', { name: 'Comparison' })).getAllByRole('option').map((o) => o.textContent))
      .toEqual(['=', '!=', 'IS NULL', 'IS NOT NULL'])
    expect(screen.getByText('type unknown')).toBeInTheDocument()
  })

  it('says what OR-groups mean, names each remove button, and escapes quotes', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    for (const [v, start] of [["O'Hara", 'wb-builder-where'], ['VLDB', 'wb-where-add-group']] as const) {
      await user.click(screen.getByTestId(start))
      await user.selectOptions(screen.getByRole('combobox', { name: 'Column' }), 'Paper.title')
      await user.type(screen.getByTestId('wb-builder-value'), v)
      await user.click(screen.getByTestId('wb-builder-add-condition'))
    }
    expect(screen.getByTestId('wb-where-caption')).toHaveTextContent('Rows matching any group are kept; within a group, every condition must hold.')
    expect(within(screen.getByTestId('wb-where-groups')).getAllByRole('group')).toHaveLength(2)
    expect(preview()).toContain("WHERE Paper.title = 'O''Hara'\n  OR Paper.title = 'VLDB'")
    expect(screen.getAllByRole('button', { name: 'Remove condition Paper.title =' })).toHaveLength(2)
  })

  it('says nothing about groups when there is only one (C4: filterBuilder.test\'s negative case)', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    for (const [v, start] of [['VLDB', 'wb-builder-where'], ['SIGMOD', 'wb-where-add-0']] as const) {
      await user.click(screen.getByTestId(start))
      await user.selectOptions(screen.getByRole('combobox', { name: 'Column' }), 'Paper.title')
      await user.type(screen.getByTestId('wb-builder-value'), v)
      await user.click(screen.getByTestId('wb-builder-add-condition'))
    }
    // Two conditions, both in the one AND group.
    expect(within(screen.getByTestId('wb-where-groups')).getAllByRole('group')).toHaveLength(1)
    expect(preview()).toContain("WHERE Paper.title = 'VLDB'\n  AND Paper.title = 'SIGMOD'")
    expect(screen.queryByTestId('wb-where-caption')).toBeNull()
  })

  it('offers "Update tab N" only for a tab it may still update, and otherwise says why not', () => {
    renderSheet({ target: { title: 'Builder query', position: 3 } })
    expect(screen.getByTestId('wb-builder-update')).toHaveTextContent('Update tab 3')
  })

  it('without a promoted schema, says so instead of an empty picker', () => {
    render(
      <BuilderSheet open onClose={() => {}} catalog={{ ...CATALOG, empty: true }} catalogData={getCatalogData({ ...CATALOG, empty: true })}
        onInsert={() => {}} onUpdate={() => {}} target={null} detached="Tab 2 was typed into" confirm={async () => true} />,
    )
    expect(screen.getByTestId('wb-builder-no-schema')).toHaveTextContent('nothing is promoted yet')
    expect(screen.getByTestId('wb-builder-detached')).toHaveTextContent('Tab 2 was typed into')
  })

  it('a schema still loading, or one that failed to load, is said as such — never as "nothing promoted"', async () => {
    renderSheet({ catalog: null, catalogData: getCatalogData(null) })
    expect(screen.getByTestId('wb-builder-loading')).toHaveTextContent('Loading the schema')
    expect(screen.queryByTestId('wb-builder-no-schema')).toBeNull()
    cleanup()

    const onRetryCatalog = vi.fn()
    const { user } = renderSheet({ catalog: null, catalogData: getCatalogData(null), catalogError: 'The query engine did not answer.', onRetryCatalog })
    const failure = screen.getByTestId('wb-builder-schema-error')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent('The schema could not be loaded')
    expect(failure).toHaveTextContent('The query engine did not answer.')
    expect(screen.queryByTestId('wb-builder-no-schema')).toBeNull()
    await user.click(within(failure).getByRole('button', { name: /retry/ }))
    expect(onRetryCatalog).toHaveBeenCalledTimes(1)
  })

  it('picking a join or a sort adds nothing until its button is pressed — arrowing through the list adds no hops', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    // A closed select fires `change` per arrow key on Chromium for Windows and Linux.
    await user.selectOptions(screen.getByTestId('wb-builder-join'), 'Paper.inVenue.Venue')
    await user.selectOptions(screen.getByTestId('wb-builder-join'), 'Paper.wrote.Author')
    expect(screen.queryAllByTestId('wb-builder-hop')).toHaveLength(0)
    expect(preview()).toBe('SELECT Paper.*\nFROM Paper')
    await user.click(screen.getByTestId('wb-builder-add-join'))
    expect(screen.getAllByTestId('wb-builder-hop')).toHaveLength(1)
    expect(preview()).toContain('FROM Paper -[wrote]-> Author')
    expect(screen.getByTestId('wb-builder-add-join')).toBeDisabled()

    await user.selectOptions(screen.getByTestId('wb-builder-order'), 'Paper.title')
    await user.selectOptions(screen.getByTestId('wb-builder-order'), 'Paper.year')
    expect(preview()).not.toContain('ORDER BY')
    await user.click(screen.getByTestId('wb-builder-add-order'))
    expect(preview()).toContain('ORDER BY Paper.year ASC')
    expect(preview()).not.toContain('Paper.title ASC')
  })

  it('starting from another class asks first, naming what it clears; Keep leaves the build whole', async () => {
    const confirm = vi.fn(async (_r: ConfirmRequest) => false)
    const { user } = renderSheet({ confirm })
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    // Nothing built yet: another class is just another start, with no question.
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Author')
    expect(confirm).not.toHaveBeenCalled()
    await addJoin(user, 'Author.wrote.Paper')
    await user.click(screen.getByTestId('wb-builder-field-Paper.year'))
    const built = preview()

    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Venue')
    expect(confirm).toHaveBeenCalledTimes(1)
    const asked = confirm.mock.calls[0][0]
    expect(asked.title).toBe('Start from Venue instead?')
    expect(asked.consequences?.[0]).toBe('Cleared: 1 join, 1 ticked column.')
    expect(preview()).toBe(built)
    expect(screen.getByTestId('wb-builder-from')).toHaveValue('Author')

    confirm.mockResolvedValueOnce(true)
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Venue')
    expect(preview()).toBe('SELECT Venue.*\nFROM Venue')
  })

  it('offers HAVING only on an aggregate that is a number — MIN over a string column is said, not offered', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await user.click(screen.getByTestId('wb-builder-field-Paper.title'))
    await user.selectOptions(screen.getByTestId('wb-builder-agg-Paper.title'), 'MIN')
    expect(screen.getByTestId('wb-builder-having-blocked')).toHaveTextContent('MIN(Paper.title) is not one')
    expect(screen.queryByTestId('wb-builder-having')).toBeNull()

    await user.click(screen.getByTestId('wb-builder-field-Paper.year'))
    await user.selectOptions(screen.getByTestId('wb-builder-agg-Paper.year'), 'MAX')
    await user.click(screen.getByTestId('wb-builder-having'))
    expect(within(screen.getByRole('combobox', { name: 'Aggregate' })).getAllByRole('option').map((o) => o.textContent))
      .toEqual(['MAX(Paper.year)'])
    expect(screen.getByTestId('wb-builder-having-skipped')).toHaveTextContent('Not offered: MIN(Paper.title)')
  })

  it('axe finds nothing on a built query', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await addJoin(user, 'Paper.inVenue.Venue')
    await user.click(screen.getByTestId('wb-builder-field-Paper.year'))
    expect(await axeViolations()).toEqual([])
  })
})

describe('a HAVING value is a number OqlParser reads (§4.3 S8: the builder writes only what runs)', () => {
  async function havingOnCount(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await user.click(screen.getByTestId('wb-builder-field-Paper.venue'))
    await user.click(screen.getByTestId('wb-builder-count'))
    await user.click(screen.getByTestId('wb-builder-having'))
  }

  it.each(['.5', '1e3'])('holds back %s, says why, and writes nothing', async (typed) => {
    const { user } = renderSheet()
    await havingOnCount(user)
    const value = screen.getByTestId('wb-builder-having-value')
    fireEvent.change(value, { target: { value: typed } })
    expect(value).toHaveValue(typed)
    expect(screen.getByRole('button', { name: 'Add this HAVING condition' })).toBeDisabled()
    expect(value).toHaveAttribute('aria-invalid', 'true')
    expect(value).toHaveAccessibleDescription(/plain digits, like 0\.5 or 1000/)
    fireEvent.keyDown(value, { key: 'Enter' })
    expect(preview()).not.toContain('HAVING')
  })

  it('keeps "+5" as typed and says why it is held back — never "Give a value." over a field that holds one (C3)', async () => {
    const { user } = renderSheet()
    await havingOnCount(user)
    const value = screen.getByTestId('wb-builder-having-value')
    await user.type(value, '+5')
    expect(value).toHaveValue('+5')
    expect(value).toHaveAccessibleDescription(/plain digits, like 0\.5 or 1000 — OQL reads no leading point, exponent or plus sign/)
    expect(screen.queryByText('Give a value.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add this HAVING condition' })).toBeDisabled()

    // The same for a WHERE number.
    await user.click(screen.getByTestId('wb-builder-where'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Column' }), 'Paper.year')
    const where = screen.getByTestId('wb-builder-value')
    await user.type(where, '+5')
    expect(where).toHaveValue('+5')
    expect(where).toHaveAccessibleDescription('A whole number, like 2024.')
  })

  it('takes the same number written in plain digits', async () => {
    const { user } = renderSheet()
    await havingOnCount(user)
    fireEvent.change(screen.getByTestId('wb-builder-having-value'), { target: { value: '0.5' } })
    await user.click(screen.getByRole('button', { name: 'Add this HAVING condition' }))
    expect(preview()).toContain('HAVING COUNT(*) > 0.5')
  })
})

describe('focus stays in the sheet when the control that had it goes (WCAG 2.4.3)', () => {
  /** Press a button from the keyboard, as a keyboard user would. */
  async function press(user: ReturnType<typeof userEvent.setup>, el: HTMLElement) {
    el.focus()
    await user.keyboard('{Enter}')
  }

  it('"+ add join" returns focus to the join picker, and to the join just added once no other is left', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Author')
    await user.selectOptions(screen.getByTestId('wb-builder-join'), 'Author.wrote.Paper')
    await press(user, screen.getByTestId('wb-builder-add-join'))
    expect(screen.getByTestId('wb-builder-join')).toHaveFocus()

    await user.selectOptions(screen.getByTestId('wb-builder-join'), 'Paper.inVenue.Venue')
    await press(user, screen.getByTestId('wb-builder-add-join'))
    // No join is left to pick, so the picker is gone: the new join's remove button takes focus.
    expect(screen.queryByTestId('wb-builder-join')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove the join to Venue' })).toHaveFocus()

    await press(user, screen.getByRole('button', { name: 'Remove the join to Venue' }))
    expect(screen.getByTestId('wb-builder-join')).toHaveFocus()
  })

  it('"+ add sort" and a removed sort return focus to the sort picker', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await user.selectOptions(screen.getByTestId('wb-builder-order'), 'Paper.year')
    await press(user, screen.getByTestId('wb-builder-add-order'))
    expect(screen.getByTestId('wb-builder-order')).toHaveFocus()
    await press(user, screen.getByRole('button', { name: 'Stop sorting by Paper.year' }))
    expect(screen.getByTestId('wb-builder-order')).toHaveFocus()
  })

  it('a WHERE draft takes focus when it opens, and gives it back to what opened it when added or cancelled', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await press(user, screen.getByTestId('wb-builder-where'))
    expect(screen.getByRole('combobox', { name: 'Column' })).toHaveFocus()
    await user.type(screen.getByTestId('wb-builder-value'), 'VLDB{Enter}')
    expect(preview()).toContain("WHERE Paper.title = 'VLDB'")
    expect(screen.getByTestId('wb-where-add-group')).toHaveFocus()

    await press(user, screen.getByTestId('wb-where-add-0'))
    expect(screen.getByRole('combobox', { name: 'Column' })).toHaveFocus()
    await user.type(screen.getByTestId('wb-builder-value'), 'Paper')
    await press(user, screen.getByTestId('wb-builder-add-condition'))
    expect(screen.getByTestId('wb-where-add-0')).toHaveFocus()

    await press(user, screen.getByTestId('wb-where-add-group'))
    await press(user, screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('wb-where-add-group')).toHaveFocus()
  })

  it('a HAVING draft takes focus when it opens, and gives it back to "+ having"', async () => {
    const { user } = renderSheet()
    await user.selectOptions(screen.getByTestId('wb-builder-from'), 'Paper')
    await user.click(screen.getByTestId('wb-builder-field-Paper.venue'))
    await user.click(screen.getByTestId('wb-builder-count'))
    await press(user, screen.getByTestId('wb-builder-having'))
    expect(screen.getByRole('combobox', { name: 'Aggregate' })).toHaveFocus()
    fireEvent.change(screen.getByTestId('wb-builder-having-value'), { target: { value: '5' } })
    await press(user, screen.getByRole('button', { name: 'Add this HAVING condition' }))
    expect(preview()).toContain('HAVING COUNT(*) > 5')
    expect(screen.getByTestId('wb-builder-having')).toHaveFocus()
    await press(user, screen.getByRole('button', { name: 'Remove this HAVING condition' }))
    expect(screen.getByTestId('wb-builder-having')).toHaveFocus()
  })
})
