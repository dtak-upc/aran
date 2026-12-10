import { describe, expect, it, vi } from 'vitest'
import { useRef, useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Dialog } from './Dialog'

/**
 * The Dialog's keyboard and focus contract, in a real DOM (the static tests in Dialog.test.tsx can
 * only see roles and names). Every overlay in the app is on this one primitive since UI audit C4,
 * so these are the guarantees every one of them inherits.
 */

function Harness(props: { label?: string; align?: 'center' | 'top'; withInitial?: boolean; onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>open</button>
      <button type="button">behind</button>
      <Dialog open={open} onClose={() => { props.onClose?.(); setOpen(false) }} label={props.label ?? 'Rename'}
        align={props.align} initialFocusRef={props.withInitial ? search : undefined} testId="dlg">
        <button type="button">first</button>
        <input ref={search} aria-label="search" />
        <button type="button">last</button>
      </Dialog>
    </>
  )
}

describe('Dialog — focus and keyboard', () => {
  it('moves focus in on open, keeps Tab inside, and Escape returns focus to the opener', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'open' })
    await user.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Rename' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByRole('button', { name: 'first' })).toHaveFocus()

    await user.tab()
    expect(screen.getByRole('textbox', { name: 'search' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'last' })).toHaveFocus()
    // Past the last control Tab wraps to the first instead of reaching the page behind.
    await user.tab()
    expect(screen.getByRole('button', { name: 'first' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'last' })).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  it('does not pull focus back to the opener from a page that has taken it since (a drawer closed by Back, D1)', async () => {
    const user = userEvent.setup()
    function Navigating() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>open</button>
          <h1 tabIndex={-1}>page</h1>
          <Dialog open={open} onClose={() => setOpen(false)} label="Menu">
            <button type="button" onClick={() => { screen.getByRole('heading', { name: 'page' }).focus(); setOpen(false) }}>go</button>
          </Dialog>
        </>
      )
    }
    render(<Navigating />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await user.click(screen.getByRole('button', { name: 'go' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { name: 'page' })).toHaveFocus()
  })

  it('focuses the initial-focus element when one is given', async () => {
    const user = userEvent.setup()
    render(<Harness withInitial />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    expect(screen.getByRole('textbox', { name: 'search' })).toHaveFocus()
  })

  it('closes on a backdrop click but not on a click inside the panel', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await user.click(screen.getByRole('button', { name: 'first' }))
    expect(onClose).not.toHaveBeenCalled()
    const backdrop = screen.getByTestId('dlg').parentElement!
    await user.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the compatibility classes on the backdrop: every dialog is a div.fixed.z-50', async () => {
    const user = userEvent.setup()
    render(<Harness align="top" />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    const backdrop = screen.getByTestId('dlg').parentElement!
    expect(backdrop.tagName).toBe('DIV')
    expect(backdrop).toHaveClass('fixed', 'z-50')
    // The palette's placement: top-aligned, still the same layer.
    expect(backdrop).toHaveClass('items-start')
  })
})

describe('Dialog — stacked', () => {
  function Stacked() {
    const [outer, setOuter] = useState(true)
    const [inner, setInner] = useState(false)
    return (
      <>
        <Dialog open={outer} onClose={() => setOuter(false)} label="Graph">
          <button type="button" onClick={() => setInner(true)}>review</button>
        </Dialog>
        <Dialog open={inner} onClose={() => setInner(false)} label="Drift">
          <button type="button">apply</button>
        </Dialog>
      </>
    )
  }

  it('Escape closes only the top dialog and focus goes back into the one below', async () => {
    const user = userEvent.setup()
    render(<Stacked />)
    await user.click(screen.getByRole('button', { name: 'review' }))
    expect(screen.getByRole('button', { name: 'apply' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Drift' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Graph' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'review' })).toHaveFocus()
  })
})
