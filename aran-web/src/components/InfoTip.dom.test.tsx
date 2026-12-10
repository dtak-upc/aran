import { describe, expect, it } from 'vitest'
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { InfoTip } from './InfoTip'
import { Dialog } from './ui/Dialog'

/**
 * A tip opened by hovering is dismissable without moving the pointer (WCAG 2.2 SC 1.4.13; UI audit
 * J8-F10, "popovers ignore Escape"): Escape closes it wherever focus is.
 */
describe('InfoTip', () => {
  it('Escape dismisses a tip opened by hovering, with focus elsewhere', async () => {
    const user = userEvent.setup()
    render(<><input aria-label="elsewhere" /><InfoTip text="Queried live, in place." label="federation" /></>)
    const field = screen.getByRole('textbox', { name: 'elsewhere' })
    await user.click(field)
    await user.hover(screen.getByRole('button', { name: 'About federation' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Queried live, in place.')
    expect(field).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('the Escape that dismisses a tip inside a dialog leaves the dialog open; the next one closes it (review 2 of C4)', async () => {
    function InDialog() {
      const [open, setOpen] = useState(true)
      return (
        <Dialog open={open} onClose={() => setOpen(false)} label="Register dataset">
          <input aria-label="name" />
          <InfoTip text="Queried live, in place." label="federation" />
        </Dialog>
      )
    }
    const user = userEvent.setup()
    render(<InDialog />)
    await user.click(screen.getByRole('textbox', { name: 'name' }))
    await user.hover(screen.getByRole('button', { name: 'About federation' }))
    expect(screen.getByRole('tooltip')).toBeVisible()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Register dataset' })).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'name' })).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Register dataset' })).toBeNull()
  })

  it('a click opens the tip and leaves it open; so do Enter and Space on a focused tip', async () => {
    const user = userEvent.setup()
    render(<><input aria-label="elsewhere" /><InfoTip text="Queried live, in place." label="federation" /></>)
    const tip = screen.getByRole('button', { name: 'About federation' })

    await user.click(tip)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Queried live, in place.')
    expect(tip).toHaveAttribute('aria-expanded', 'true')
    await user.unhover(tip)
    await user.click(tip)
    expect(screen.getByRole('tooltip')).toBeVisible()

    await user.click(screen.getByRole('textbox', { name: 'elsewhere' }))
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.tab()
    expect(tip).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('tooltip')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    await user.keyboard(' ')
    expect(screen.getByRole('tooltip')).toBeVisible()
    expect(tip).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)
  })
})
