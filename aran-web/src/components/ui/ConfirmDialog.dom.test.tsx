import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { useConfirm } from './useConfirm'
import { ConfirmDialog } from './ConfirmDialog'
import type { ConfirmRequest, ImpactReport } from '@/lib/confirm'
import { deferred } from '@/test/async'

/**
 * The tiered confirmation's impact list (UI audit J8-F14, C4): what the action reaches is checked
 * while the dialog is open; the confirm waits for the check; finding dependents — or failing to
 * look everywhere — asks for the name typed back; and "could not check" never reads as "nothing".
 */

function Harness(props: { request: ConfirmRequest; onAnswer: (ok: boolean) => void }) {
  const [confirm, element] = useConfirm()
  return (
    <>
      <button type="button" onClick={() => void confirm(props.request).then(props.onAnswer)}>delete</button>
      {element}
    </>
  )
}

const base: ConfirmRequest = {
  title: 'Delete dataset acm?',
  confirmLabel: 'Delete dataset',
  testId: 'dataset-delete',
  consequences: ['Its registration and its source schema are removed.'],
  escalateTo: 'acm',
}

describe('ConfirmDialog — the impact list', () => {
  it('holds the confirm while it checks, then names what the action reaches and asks for the name', async () => {
    const check = deferred<ImpactReport>()
    const onAnswer = vi.fn()
    const user = userEvent.setup()
    render(<Harness request={{ ...base, impact: () => check.promise }} onAnswer={onAnswer} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))

    const dialog = screen.getByRole('alertdialog', { name: 'Delete dataset acm?' })
    expect(within(dialog).getByRole('status')).toHaveTextContent('Checking what uses it…')
    expect(within(dialog).getByTestId('dataset-delete-confirm')).toBeDisabled()
    // Cancel takes focus, not the destructive button.
    expect(within(dialog).getByTestId('dataset-delete-cancel')).toHaveFocus()

    check.resolve({
      groups: [
        { heading: 'Alignments rejected, in the projects you can see', items: ['Research: paper ↔ IPaper', 'Research: title ↔ title'] },
        { heading: 'Active classes left with no source', items: [] },
      ],
      unchecked: [],
    })
    const impact = await within(dialog).findByText('Alignments rejected, in the projects you can see (2)')
    expect(impact).toBeVisible()
    expect(within(dialog).getByText('Research: paper ↔ IPaper')).toBeVisible()
    // An empty group is not shown as a heading with nothing under it.
    expect(within(dialog).queryByText(/Active classes left with no source/)).toBeNull()

    const confirm = within(dialog).getByTestId('dataset-delete-confirm')
    expect(confirm).toBeDisabled()
    await user.type(within(dialog).getByTestId('dataset-delete-typed'), 'acm')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    expect(onAnswer).toHaveBeenCalledWith(true)
  })

  it('a check that finds nothing says so, and asks for no typing', async () => {
    const user = userEvent.setup()
    const onAnswer = vi.fn()
    render(<Harness request={{ ...base, impact: async () => ({ groups: [{ heading: 'Alignments', items: [] }], unchecked: [] }) }} onAnswer={onAnswer} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(await within(dialog).findByText('Nothing else that you can see uses it.')).toBeVisible()
    expect(within(dialog).queryByTestId('dataset-delete-typed')).toBeNull()
    expect(within(dialog).getByTestId('dataset-delete-confirm')).toBeEnabled()
  })

  it('a failed check is an alert, never an empty list, and escalates to the typed name', async () => {
    const user = userEvent.setup()
    render(<Harness request={{ ...base, impact: () => Promise.reject(new Error('the server did not answer')) }} onAnswer={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Couldn.t check what uses it — the server did not answer/)
    expect(within(dialog).queryByText('Nothing else that you can see uses it.')).toBeNull()
    expect(within(dialog).getByTestId('dataset-delete-typed')).toBeVisible()
    expect(within(dialog).getByTestId('dataset-delete-confirm')).toBeDisabled()
  })

  it('a partial check names what it could not read and escalates', async () => {
    const user = userEvent.setup()
    render(<Harness request={{ ...base, impact: async () => ({ groups: [], unchecked: ['the model of Finance'] }) }} onAnswer={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(await within(dialog).findByRole('note')).toHaveTextContent('Not checked: the model of Finance. It may reach more than listed.')
    expect(within(dialog).queryByText('Nothing else that you can see uses it.')).toBeNull()
    expect(within(dialog).getByTestId('dataset-delete-typed')).toBeVisible()
  })

  it('a long group is cut after eight names with the rest counted', async () => {
    const user = userEvent.setup()
    const items = Array.from({ length: 11 }, (_, i) => `alignment ${i + 1}`)
    render(<Harness request={{ ...base, impact: async () => ({ groups: [{ heading: 'Alignments', items }], unchecked: [] }) }} onAnswer={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(await within(dialog).findByText('Alignments (11)')).toBeVisible()
    expect(within(dialog).getByText('alignment 8')).toBeVisible()
    expect(within(dialog).queryByText('alignment 9')).toBeNull()
    expect(within(dialog).getByText('and 3 more')).toBeVisible()
  })

  it('a group of sentences about one measure carries no item count in its heading (J4-F4)', async () => {
    const user = userEvent.setup()
    const report: ImpactReport = {
      groups: [{ heading: 'Rows of Paper served now: 10', countless: true, items: ['3 break the rule.', '7 pass and stay.'] }],
      unchecked: [],
    }
    render(<Harness request={{ title: 'Enforce?', confirmLabel: 'Enforce', testId: 'enforce', impact: async () => report }} onAnswer={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(await within(dialog).findByRole('heading', { name: 'Rows of Paper served now: 10' })).toBeVisible()
    expect(within(dialog).queryByText(/\(2\)/)).toBeNull()
    expect(within(dialog).getByText('3 break the rule.')).toBeVisible()
  })

  it('a check that finds the action destructive raises the tone to danger and says why (C2 review, J4-F4)', async () => {
    const user = userEvent.setup()
    const emptied: ImpactReport = {
      groups: [{ heading: 'Rows of Paper served now: 10', countless: true, items: ['None would remain.'] }],
      unchecked: [],
      danger: 'Every row of Paper would leave it.',
    }
    const request: ConfirmRequest = { title: 'Enforce?', confirmLabel: 'Enforce', testId: 'enforce', tone: 'default', impact: async () => emptied }
    render(<Harness request={request} onAnswer={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    expect(await within(dialog).findByTestId('enforce-danger')).toHaveTextContent('Every row of Paper would leave it.')
    expect(within(dialog).getByTestId('enforce-confirm')).toHaveAttribute('data-tone', 'danger')
  })

  it('keeps the requested tone when the check finds nothing destructive', async () => {
    const user = userEvent.setup()
    const fine: ImpactReport = { groups: [{ heading: 'Rows', countless: true, items: ['7 pass and stay.'] }], unchecked: [] }
    render(<Harness request={{ title: 'Enforce?', confirmLabel: 'Enforce', testId: 'enforce', tone: 'default', impact: async () => fine }} onAnswer={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    const dialog = screen.getByRole('alertdialog')
    await within(dialog).findByText('7 pass and stay.')
    expect(within(dialog).queryByTestId('enforce-danger')).toBeNull()
    expect(within(dialog).getByTestId('enforce-confirm')).toHaveAttribute('data-tone', 'default')
  })

  it('Escape cancels and returns focus to the button that asked', async () => {
    const user = userEvent.setup()
    const onAnswer = vi.fn()
    render(<Harness request={{ ...base, typeToConfirm: 'acm' }} onAnswer={onAnswer} />)
    const opener = screen.getByRole('button', { name: 'delete' })
    await user.click(opener)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onAnswer).toHaveBeenCalledWith(false)
    expect(opener).toHaveFocus()
  })
})

/**
 * A confirm that keeps its dialog open on failure — the product delete — must not make the user
 * type the name again to retry (C4 review: A12's DeleteProductDialog kept it; the shared dialog
 * cleared it on submit). The typing is forgotten when the dialog closes, not when it submits.
 */
describe('ConfirmDialog — the typed name', () => {
  function Retrying() {
    const [open, setOpen] = useState(false)
    const [error, setError] = useState<string | null>(null)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>delete</button>
        <ConfirmDialog
          open={open} title="Delete product top_venues?" confirmLabel="Delete product" testId="product-delete"
          typeToConfirm="top_venues" error={error}
          onConfirm={() => setError('The server refused: it is read by a cube.')}
          onCancel={() => { setOpen(false); setError(null) }}
        />
      </>
    )
  }

  it('survives a refused confirm, so a retry needs no retyping; closing forgets it', async () => {
    const user = userEvent.setup()
    render(<Retrying />)
    await user.click(screen.getByRole('button', { name: 'delete' }))
    await user.type(screen.getByTestId('product-delete-typed'), 'top_venues')
    await user.click(screen.getByTestId('product-delete-confirm'))

    expect(await screen.findByTestId('product-delete-error')).toHaveTextContent('it is read by a cube')
    expect(screen.getByTestId('product-delete-typed')).toHaveValue('top_venues')
    expect(screen.getByTestId('product-delete-confirm')).toBeEnabled()

    await user.click(screen.getByTestId('product-delete-cancel'))
    await user.click(screen.getByRole('button', { name: 'delete' }))
    expect(screen.getByTestId('product-delete-typed')).toHaveValue('')
    expect(screen.getByTestId('product-delete-confirm')).toBeDisabled()
  })
})
