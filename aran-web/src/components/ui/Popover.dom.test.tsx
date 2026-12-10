import { describe, expect, it } from 'vitest'
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Popover } from './Popover'
import { Dialog } from './Dialog'

/**
 * The Popover's contract (UI audit J8-F10: "popovers ignore Escape"): it opens with focus inside,
 * Escape closes it and returns focus to the trigger, a press outside or Tab out closes it, and an
 * action that opens a dialog from it gets focus back on the trigger when that dialog closes.
 */

function Harness() {
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [dark, setDark] = useState(false)
  return (
    <>
      <Popover open={open} onOpenChange={setOpen} label="Account" testId="pop"
        trigger={(p) => <button type="button" {...p}>account</button>}>
        {({ close }) => (
          <>
            <button type="button" role="switch" aria-checked={dark} onClick={() => setDark((d) => !d)}>Dark mode</button>
            <button type="button" onClick={() => { close(); setDialog(true) }}>Edit profile</button>
          </>
        )}
      </Popover>
      <button type="button">elsewhere</button>
      <Dialog open={dialog} onClose={() => setDialog(false)} label="Edit user profile">
        <button type="button">save</button>
      </Dialog>
    </>
  )
}

/** The account panel's shape: a theme radio group first (its radios sr-only), then actions. */
function RadioHarness({ checked }: { checked: string | null }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen} label="Account"
      trigger={(p) => <button type="button" {...p}>account</button>}>
      <fieldset>
        <legend>Theme</legend>
        {['Light', 'Dark', 'System'].map((t) => (
          <label key={t}>
            <input type="radio" name="theme" className="sr-only" value={t} checked={checked === t} onChange={() => {}} />
            {t}
          </label>
        ))}
      </fieldset>
      <button type="button">Sign out</button>
    </Popover>
  )
}

describe('Popover', () => {
  it('opens on the checked radio of a leading group, never an unchecked one (review 2 of C4)', async () => {
    const user = userEvent.setup()
    const first = render(<RadioHarness checked="System" />)
    await user.click(screen.getByRole('button', { name: 'account' }))
    expect(screen.getByRole('radio', { name: 'System' })).toHaveFocus()
    first.unmount()

    // No radio checked: the first control that is not one, so no arrow key changes a choice by accident.
    render(<RadioHarness checked={null} />)
    await user.click(screen.getByRole('button', { name: 'account' }))
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus()
  })

  it('says it is expanded, moves focus in, and Escape closes it with focus back on the trigger', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'account' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    const panel = screen.getByRole('dialog', { name: 'Account' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveAttribute('aria-controls', panel.id)
    expect(screen.getByRole('switch', { name: 'Dark mode' })).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Account' })).toBeNull()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('keeps focus where it is when something inside re-renders it (the theme switch)', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'account' }))
    await user.tab()
    const edit = screen.getByRole('button', { name: 'Edit profile' })
    expect(edit).toHaveFocus()
    await user.click(screen.getByRole('switch', { name: 'Dark mode' }))
    expect(screen.getByRole('switch', { name: 'Dark mode' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('switch', { name: 'Dark mode' })).toHaveFocus()
  })

  it('closes on a press outside, without taking focus from where it went', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'account' }))
    const elsewhere = screen.getByRole('button', { name: 'elsewhere' })
    await user.click(elsewhere)
    expect(screen.queryByRole('dialog', { name: 'Account' })).toBeNull()
    expect(elsewhere).toHaveFocus()
  })

  it('closes when Tab moves focus out of it', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'account' }))
    await user.tab()
    await user.tab()
    expect(screen.queryByRole('dialog', { name: 'Account' })).toBeNull()
  })

  it('an action that opens a dialog returns focus to the trigger once that dialog closes', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'account' })
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Edit profile' }))
    expect(screen.getByRole('dialog', { name: 'Edit user profile' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Account' })).toBeNull()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
  })
})
