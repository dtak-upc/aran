import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { RegisterRepositoryDialog } from './RegisterRepositoryDialog'
import type { RepositoryKindSpec } from '@/services/types'

/**
 * The connector gallery (audit J2-F18) in the real registration dialog, over MSW: the cards are
 * drawn from the published kind schema — capabilities, maturity, availability — and a kind this
 * instance cannot serve is disabled with its reason instead of offered and refused afterwards.
 */

const kinds: RepositoryKindSpec[] = [
  { type: 'RELATIONAL_DB', maturity: 'SUPPORTED', available: true, unavailableReason: null,
    capabilities: [{ capability: 'TEST_CONNECTION', condition: 'ALWAYS' }, { capability: 'IMPORT', condition: 'ENGINE' },
      { capability: 'READ_LIVE', condition: 'FEDERATION_ENABLED' }, { capability: 'UPLOAD_FILES', condition: 'FEDERATION_DISABLED' }], fields: [] },
  { type: 'FILE_SYSTEM', maturity: 'SUPPORTED', available: true, unavailableReason: null,
    capabilities: [{ capability: 'UPLOAD_FILES', condition: 'ALWAYS' }], fields: [] },
  { type: 'OBJECT_STORAGE', maturity: 'CONNECT_ONLY', available: true, unavailableReason: null,
    capabilities: [{ capability: 'TEST_CONNECTION', condition: 'ALWAYS' }, { capability: 'UPLOAD_FILES', condition: 'ALWAYS' }], fields: [] },
  { type: 'SINGER_TAP', maturity: 'PREVIEW', available: false, unavailableReason: 'NO_TAPS_CONFIGURED',
    capabilities: [{ capability: 'IMPORT', condition: 'ALWAYS' }], fields: [] },
  { type: 'ICEBERG_REST', maturity: 'PREVIEW', available: true, unavailableReason: null,
    capabilities: [{ capability: 'READ_LIVE', condition: 'ALWAYS' }], fields: [] },
]

function Harness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>open</button>
      {open && <RegisterRepositoryDialog projectId="p1" onSave={() => {}} onClose={() => setOpen(false)} />}
    </>
  )
}

function answers(repositoryTypes: () => Response, taps: unknown[] = []) {
  server.use(
    http.get('/api/repository-types', repositoryTypes),
    http.get('/api/relational-engines', () => HttpResponse.json([])),
    http.get('/api/singer-taps', () => HttpResponse.json(taps)),
  )
}

describe('the connector gallery', () => {
  it('draws each kind with what it can do and how mature it is, from the published schema', async () => {
    answers(() => HttpResponse.json(kinds))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))

    const bucket = await screen.findByTestId('repo-kind-OBJECT_STORAGE')
    expect(await within(bucket).findByText('connect only')).toBeVisible()
    expect(within(bucket).getByText('upload files')).toBeVisible()
    expect(within(bucket).queryByText('import')).toBeNull()

    const database = screen.getByTestId('repo-kind-RELATIONAL_DB')
    // A conditional capability says its condition.
    expect(within(database).getByText('(depends on the engine)')).toBeInTheDocument()
    expect(within(database).getByText('(with federation on)')).toBeInTheDocument()
    // A federated database takes no uploaded file (C3 review 3).
    expect(within(database).getByText('(with federation off)')).toBeInTheDocument()
    expect(within(screen.getByTestId('repo-kind-ICEBERG_REST')).getByText('preview')).toBeVisible()
  })

  it('disables a kind this instance cannot serve, and says why (J2-F32)', async () => {
    answers(() => HttpResponse.json(kinds))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))

    const singer = await screen.findByTestId('repo-kind-SINGER_TAP')
    expect(await within(singer).findByTestId('repo-kind-SINGER_TAP-unavailable'))
      .toHaveTextContent('No Singer taps are configured on this instance')
    expect(within(singer).getByRole('radio')).toBeDisabled()
  })

  it('picks a kind by its card, keyboard included, and shows that kind\'s form', async () => {
    answers(() => HttpResponse.json(kinds))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByText('connect only')

    // A file on someone's laptop needs this kind, and it should say so before the bucket beside it.
    expect(screen.getByTestId('repo-kind-FILE_SYSTEM')).toHaveTextContent('Upload files (no connection needed)')
    expect(screen.getByTestId('repo-kind-FILE_SYSTEM')).toHaveTextContent('For files on your computer: CSV, JSON or Parquet. Nothing to configure.')
    await user.click(screen.getByTestId('repo-kind-FILE_SYSTEM'))
    expect(screen.getByTestId('repo-kind-FILE_SYSTEM')).toHaveAttribute('data-selected', 'true')
    expect(screen.getByTestId('repo-filesystem-upload-note')).toBeVisible()

    // Arrow keys move through the radio group, as a radio group should.
    within(screen.getByTestId('repo-kind-FILE_SYSTEM')).getByRole('radio').focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByTestId('repo-kind-OBJECT_STORAGE')).toHaveAttribute('data-selected', 'true')
    expect(screen.getByTestId('repo-object-storage-note')).toBeVisible()
  })

  it('a failed schema read is said, and every kind is still offered', async () => {
    answers(() => HttpResponse.json({ title: 'Bad Gateway', status: 502 }, { status: 502 }))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))

    expect(await screen.findByTestId('repo-kinds-load-error')).toBeVisible()
    for (const type of ['RELATIONAL_DB', 'FILE_SYSTEM', 'OBJECT_STORAGE', 'ICEBERG_REST', 'SINGER_TAP']) {
      expect(screen.getByTestId(`repo-kind-${type}`)).toBeVisible()
    }
  })

  it('a failed schema read still disables the tap kind when the tap list says none is configured (J2-F32, C3 review)', async () => {
    answers(() => HttpResponse.json({ title: 'Bad Gateway', status: 502 }, { status: 502 }))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByTestId('repo-kinds-load-error')

    const singer = screen.getByTestId('repo-kind-SINGER_TAP')
    expect(await within(singer).findByTestId('repo-kind-SINGER_TAP-unavailable'))
      .toHaveTextContent('No Singer taps are configured on this instance')
    expect(within(singer).getByRole('radio')).toBeDisabled()
    // The other kinds stay on offer: registering must not depend on the schema read.
    expect(within(screen.getByTestId('repo-kind-FILE_SYSTEM')).getByRole('radio')).toBeEnabled()
  })

  it('with taps configured, a failed schema read leaves the tap kind on offer', async () => {
    answers(() => HttpResponse.json({ title: 'Bad Gateway', status: 502 }, { status: 502 }),
      [{ id: 'tap-csv', label: 'CSV tap', configKeys: [], secretKeys: [] }])
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByTestId('repo-kinds-load-error')
    expect(within(screen.getByTestId('repo-kind-SINGER_TAP')).getByRole('radio')).toBeEnabled()
  })

  it('names each radio by its kind alone and describes it with the rest, so arrowing reads a name, not a paragraph (C3 review)', async () => {
    answers(() => HttpResponse.json(kinds))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))

    const database = within(await screen.findByTestId('repo-kind-RELATIONAL_DB')).getByRole('radio')
    expect(database).toHaveAccessibleName('Relational Database')
    await within(screen.getByTestId('repo-kind-RELATIONAL_DB')).findByRole('list')
    expect(database).toHaveAccessibleDescription(/import \(depends on the engine\)/)
    expect(database).toHaveAccessibleDescription(/^A database/)

    const singer = within(screen.getByTestId('repo-kind-SINGER_TAP')).getByRole('radio')
    expect(singer).toHaveAccessibleName('SaaS API via Singer tap')
    expect(singer).toHaveAccessibleDescription(/^preview .*No Singer taps are configured on this instance/)
  })

  it('names each card\'s capabilities as a list, and keeps an unavailable kind\'s reason undimmed', async () => {
    answers(() => HttpResponse.json(kinds))
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'open' }))

    const bucket = await screen.findByTestId('repo-kind-OBJECT_STORAGE')
    const list = await within(bucket).findByRole('list', { name: 'What Object Storage — connect only (upload files) can do' })
    expect(within(list).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['test connection', 'upload files'])

    const reason = await screen.findByTestId('repo-kind-SINGER_TAP-unavailable')
    let node: HTMLElement | null = reason
    while (node) {
      expect(node.className).not.toMatch(/opacity-/)
      node = node.parentElement
    }
  })
})

