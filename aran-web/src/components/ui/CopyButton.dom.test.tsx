import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axeViolations } from '@/test/axe'
import { stubClipboard } from '@/test/clipboard'
import { CopyButton } from './CopyButton'

/**
 * The copy button beside a value (J4-F27): a person could neither select `IPaper` nor copy it into
 * an OQL query. Its contract is `CopyLine`'s — "Copied" only when the clipboard took the text, the
 * outcome in a status line that exists from the start, focus left on the button — in a form that
 * sits beside text rather than under it.
 */

afterEach(() => stubClipboard(undefined))

describe('CopyButton', () => {
  it('is named for what it copies, and shows a caption where two sit side by side', () => {
    render(<CopyButton text="http://x/IPaper" label="the IRI of IPaper" caption="IRI" />)
    expect(screen.getByRole('button', { name: 'Copy the IRI of IPaper' })).toHaveTextContent('IRI')
  })

  it('writes the text, says "Copied" only when the clipboard took it, and keeps focus', async () => {
    const writeText = vi.fn(async () => {})
    const user = userEvent.setup()
    stubClipboard(writeText)
    render(<CopyButton text="IPaper" label="the OQL name IPaper" />)
    const button = screen.getByRole('button', { name: 'Copy the OQL name IPaper' })
    await user.click(button)
    expect(writeText).toHaveBeenCalledWith('IPaper')
    expect(await screen.findByText('Copied')).toHaveAttribute('role', 'status')
    expect(button).toHaveFocus()
  })

  it('says it could not copy, and never "Copied", on a page without a clipboard', async () => {
    const user = userEvent.setup()
    stubClipboard(undefined)
    render(<CopyButton text="IPaper" label="the OQL name IPaper" />)
    await user.click(screen.getByRole('button', { name: 'Copy the OQL name IPaper' }))
    expect(await screen.findByText('Could not copy — select it')).toBeInTheDocument()
    expect(screen.queryByText('Copied')).toBeNull()
  })

  it('has its status region from the start, and axe finds nothing', async () => {
    const { container } = render(<CopyButton text="x" label="the thing" caption="name" />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(await axeViolations(container)).toEqual([])
  })
})
