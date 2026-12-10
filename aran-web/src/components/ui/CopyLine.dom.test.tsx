import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axeViolations } from '@/test/axe'
import { stubClipboard } from '@/test/clipboard'
import { CopyLine } from './CopyLine'

/**
 * The one copy-to-clipboard pattern (C6 review: it began in the front door and moved to ui/ so
 * the other screens' copy buttons can fold onto it). Its contract is honesty: "Copied" only when
 * the clipboard took the text (UI audit J5-F17), the text selectable either way, the outcome in a
 * status line the screen reader hears, and the keyboard left where it was.
 */

afterEach(() => {
  stubClipboard(undefined)
})

describe('CopyLine', () => {
  it('shows the text, selectable, with a button named for what it copies', () => {
    render(<CopyLine text="ana@example.org" label="your email address" testId="line" />)
    expect(screen.getByTestId('line').textContent).toBe('ana@example.org')
    expect(screen.getByRole('button', { name: 'Copy your email address' })).toBeInTheDocument()
  })

  it('writes the text and says "Copied" only when the clipboard took it, keeping focus on the button', async () => {
    const writeText = vi.fn(async () => {})
    const user = userEvent.setup()
    // After setup(): user-event installs its own clipboard stub there, which would hide ours.
    stubClipboard(writeText)
    render(<CopyLine text="sub-123" label="your account ID" />)
    const button = screen.getByRole('button', { name: 'Copy your account ID' })
    await user.click(button)
    expect(writeText).toHaveBeenCalledWith('sub-123')
    const status = await screen.findByText('Copied')
    expect(status).toHaveAttribute('role', 'status')
    expect(button).toHaveFocus()
  })

  it.each([
    ['no clipboard at all (a plain-http page)', undefined],
    ['a clipboard that refuses the write', async () => { throw new Error('denied') }],
  ])('says it could not copy, and never "Copied", with %s', async (_name, writeText) => {
    const user = userEvent.setup()
    stubClipboard(writeText)
    render(<CopyLine text="sub-123" label="your account ID" />)
    await user.click(screen.getByRole('button', { name: 'Copy your account ID' }))
    expect(await screen.findByText('Could not copy — select the text')).toBeInTheDocument()
    expect(screen.queryByText('Copied')).toBeNull()
  })

  it('has a status region from the start, so the outcome is announced when it appears, and axe finds nothing', async () => {
    const { container } = render(<CopyLine text="x" label="the thing" />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(await axeViolations(container)).toEqual([])
  })
})
