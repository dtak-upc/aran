import { describe, expect, it } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { typeFast } from '@/test/typeFast'
import { Address } from '@/test/Address'
import { useUrlText } from './useUrlState'

/**
 * A text box over one query parameter (C4 review): the box answers each key itself and the address
 * follows once typing pauses, so no key is lost to the router's transitions.
 */

function Box({ delayMs = 50 }: { delayMs?: number }) {
  const [q, setQ] = useUrlText('q', delayMs)
  const navigate = useNavigate()
  return (
    <>
      <input aria-label="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <Address />
      <button type="button" onClick={() => navigate('/elsewhere')}>leave</button>
      <button type="button" onClick={() => navigate(-1)}>back</button>
    </>
  )
}

function renderBox(path = '/list', delayMs?: number) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="*" element={<Box delayMs={delayMs} />} /></Routes>
    </MemoryRouter>,
  )
  return screen.getByRole('textbox', { name: 'search' }) as HTMLInputElement
}

describe('useUrlText', () => {
  it('keeps every key and writes the word once, replacing the history entry', async () => {
    const box = renderBox('/list?sort=name')
    await typeFast(box, 'abcdefghijklmnop')
    expect(box).toHaveValue('abcdefghijklmnop')
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/list?sort=name&q=abcdefghijklmnop'))
    // A replace: Back leaves the page's first entry rather than undoing keystrokes.
    act(() => screen.getByRole('button', { name: 'back' }).click())
    expect(screen.getByTestId('address')).toHaveTextContent('/list?sort=name&q=abcdefghijklmnop')
  })

  it('drops a write that was still waiting when the page changed — the address is not its to write', async () => {
    const box = renderBox('/list', 300)
    await typeFast(box, 'ab')
    act(() => screen.getByRole('button', { name: 'leave' }).click())
    await new Promise((r) => setTimeout(r, 400))
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/elsewhere$/)
  })

  it('takes a value the address gets from elsewhere', async () => {
    render(
      <MemoryRouter initialEntries={['/list?q=one', '/list?q=two']} initialIndex={1}>
        <Routes><Route path="*" element={<Box />} /></Routes>
      </MemoryRouter>,
    )
    const box = screen.getByRole('textbox', { name: 'search' })
    expect(box).toHaveValue('two')
    act(() => screen.getByRole('button', { name: 'back' }).click())
    expect(box).toHaveValue('one')
  })
})
