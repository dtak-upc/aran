import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Menu } from './Menu'

/**
 * The shared menu button (WAI-ARIA APG). The arrows, Home/End, Escape and Enter paths are pinned
 * through the workbench's skin in `workbenchKeyboard.dom.test.tsx` (the same component); these are
 * the parts the promotion added: opening on the last item, typeahead, Tab, a press outside, and an
 * item's tone.
 */

function menu(onSelect = vi.fn()) {
  render(
    <>
      <Menu ariaLabel="Actions for papers" label="⋯" triggerTestId="trigger" items={[
        { id: 'p', label: 'Preview data', onSelect, testId: 'preview' },
        { id: 'g', label: 'Open column profile', onSelect, testId: 'profile' },
        { id: 'x', label: 'Delete…', onSelect, testId: 'delete', tone: 'danger' },
        { id: 'r', label: 'Re-read schema', onSelect, testId: 'reread', disabled: true, reason: 'No snapshot yet' },
      ]} />
      <button type="button">after</button>
    </>,
  )
  return { trigger: screen.getByTestId('trigger'), onSelect }
}

describe('Menu', () => {
  it('names the trigger and the menu, and ArrowUp opens it on the last enabled item', async () => {
    const user = userEvent.setup()
    const { trigger } = menu()
    expect(trigger).toHaveAccessibleName('Actions for papers')
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    trigger.focus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('menu', { name: 'Actions for papers' })).toBeVisible()
    expect(screen.getByTestId('delete')).toHaveFocus()
  })

  it('Enter and Space on the trigger open it on the first item', async () => {
    const user = userEvent.setup()
    const { trigger } = menu()
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByTestId('preview')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    await user.keyboard(' ')
    expect(screen.getByTestId('preview')).toHaveFocus()
  })

  it('a printable key moves to the next item starting with it', async () => {
    const user = userEvent.setup()
    const { trigger } = menu()
    await user.click(trigger)
    await user.keyboard('o')
    expect(screen.getByTestId('profile')).toHaveFocus()
    await user.keyboard('d')
    expect(screen.getByTestId('delete')).toHaveFocus()
    // From the last item, wraps round to the first match.
    await user.keyboard('p')
    expect(screen.getByTestId('preview')).toHaveFocus()
  })

  it('items are out of the Tab order; Tab closes the menu', async () => {
    const user = userEvent.setup()
    const { trigger } = menu()
    await user.click(trigger)
    for (const id of ['preview', 'profile', 'delete']) expect(screen.getByTestId(id)).toHaveAttribute('tabindex', '-1')
    await user.tab()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a press outside closes it without moving focus back to the trigger', async () => {
    const user = userEvent.setup()
    const { trigger, onSelect } = menu()
    await user.click(trigger)
    const after = screen.getByRole('button', { name: 'after' })
    await user.click(after)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(after).toHaveFocus()
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('a danger item is marked as such; a disabled one cannot be picked and says why', async () => {
    const user = userEvent.setup()
    const { trigger, onSelect } = menu()
    await user.click(trigger)
    expect(screen.getByTestId('delete').className).toContain('text-error')
    const reread = screen.getByTestId('reread')
    expect(reread).toBeDisabled()
    expect(reread).toHaveTextContent('No snapshot yet')
    await user.click(reread)
    expect(onSelect).not.toHaveBeenCalled()
  })
})
