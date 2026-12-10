import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { createQueryClient } from '@/services/queryClient'
import { queries } from '@/services/queries'
import { RegisterDatasetDialog } from './RegisterDatasetDialog'
import { api, ApiError } from '@/services/api'
import type { DataRepository, Project, RelationalEngineInfo } from '@/services/types'
import { MAX_UPLOAD_BYTES, UPLOAD_TOO_LARGE } from '@/lib/uploadLimit'

/**
 * The "Add datasets" sheet (UI Tier C3; audit J2-F8, J2-F9, J2-F31), against MSW: the project and
 * repository chosen in place, the ways the repository takes data, the schema browser's multi-select
 * with registered tables marked, "read live" with its cost stated, and a batch whose partial
 * failure stays on screen.
 */

const project = (id: string, name: string): Project => ({
  id, tenantId: 't', name, description: '', createdBy: 'u', createdAt: '2026-10-01T00:00:00Z',
  color: '#8B5CF6', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0, myRole: 'ADMIN',
})
const projects = [project('p1', 'sales'), project('p2', 'empty')]

const files: DataRepository = { id: 'r-files', projectId: 'p1', tenantId: 't', name: 'uploads', description: '', type: 'FILE_SYSTEM' }
const warehouse: DataRepository = {
  id: 'r-pg', projectId: 'p1', tenantId: 't', name: 'warehouse', description: '', type: 'RELATIONAL_DB',
  engine: 'POSTGRESQL', host: 'db', port: 5432, database: 'sales', federated: true,
}
const engines: RelationalEngineInfo[] = [
  { id: 'POSTGRESQL', displayName: 'PostgreSQL', defaultPort: 5432, supportsFederation: true, bulkExtract: 'LAKE_NATIVE', bulkExtractReady: true },
]

function created(name: string) {
  return { id: `ds-${name}`, repositoryId: 'r-pg', name, description: '', bootstrapStatus: 'PENDING', bootstrapJobId: `job-${name}` }
}

/** Where the router is: a link inside the sheet must not leave before the dismissal check. */
function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>
}

function sheet(props: Partial<React.ComponentProps<typeof RegisterDatasetDialog>> = {}) {
  const onClose = vi.fn()
  const onStarted = vi.fn()
  const onChooseProject = vi.fn()
  render(withQueryClient(
    <MemoryRouter>
      <RegisterDatasetDialog
        projects={projects}
        repositories={[files, warehouse]}
        registeredIn={(repositoryId) => new Map(repositoryId === 'r-pg' ? [['customers', 'ds-customers']] : [])}
        initialProjectId="p1"
        onClose={onClose}
        onStarted={onStarted}
        onChooseProject={onChooseProject}
        {...props}
      />
      <Where />
    </MemoryRouter>,
  ))
  return { onClose, onStarted, onChooseProject }
}

/**
 * An upload held open by the test: it reports what it is told, and ends when its signal aborts — as
 * the XHR in http.ts does (`api.transfer.test.ts` drives that half).
 */
function heldUpload(over: { cancelledMessage: string }) {
  let report: (p: import('@/lib/transfer').TransferProgress) => void = () => {}
  const spy = vi.spyOn(api, 'createDatasetWithFile').mockImplementation((_p, _r, _d, _f, opts) => new Promise((_resolve, reject) => {
    report = (p) => opts?.onProgress?.(p)
    opts?.signal?.addEventListener('abort', () => reject(new ApiError(0, null, over.cancelledMessage, { kind: 'cancelled' })))
  }))
  return { spy, report: (p: import('@/lib/transfer').TransferProgress) => report(p) }
}

describe('uploading a file shows how far it got and can be given up (D5, J8-F21)', () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.upload(screen.getByTestId('dataset-file-input'), new File(['a,b\n1,2\n'], 'acm_papers.csv', { type: 'text/csv' }))
    await user.click(screen.getByTestId('dataset-submit'))
  }

  it('shows the bytes sent against the total, with a button that cancels before the last byte', async () => {
    const { spy, report } = heldUpload({ cancelledMessage: 'Upload cancelled — nothing changed.' })
    const user = userEvent.setup()
    const { onStarted, onClose } = sheet({ initialRepositoryId: 'r-files' })
    await choose(user)

    const bar = await screen.findByTestId('dataset-upload-progress')
    expect(bar).toHaveTextContent('Uploading acm_papers.csv')
    report({ phase: 'sending', loaded: 2048, total: 8192 })
    await waitFor(() => expect(screen.getByTestId('dataset-upload-progress-text')).toHaveTextContent('2.0 KB of 8.0 KB (25%)'))

    await user.click(screen.getByRole('button', { name: 'Cancel upload' }))

    const note = await screen.findByTestId('dataset-upload-note')
    expect(note).toHaveTextContent('Upload cancelled — nothing changed.')
    expect(note).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('dataset-upload-progress')).toBeNull()
    // Nothing was registered and nothing is lost: the chosen file and name are still there to send again.
    expect(onStarted).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('dataset-name-input')).toHaveValue('acm_papers')
    expect(screen.getByTestId('dataset-submit')).toBeEnabled()
    spy.mockRestore()
  })

  // Tier D review: Stop unmounts with the bar it sits in, so focus fell to <body> — and the sheet's
  // Escape and Tab trap, a keydown on the dialog, stopped answering. It now lands on Cancel.
  it('after Stop, focus is on Cancel inside the sheet, so Escape still reaches the sheet', async () => {
    const { spy, report } = heldUpload({ cancelledMessage: 'Upload cancelled — nothing changed.' })
    const user = userEvent.setup()
    const { onClose } = sheet({ initialRepositoryId: 'r-files' })
    await choose(user)
    await screen.findByTestId('dataset-upload-progress')
    report({ phase: 'sending', loaded: 2048, total: 8192 })

    const stop = await screen.findByRole('button', { name: 'Cancel upload' })
    stop.focus()
    await user.keyboard('{Enter}')
    await screen.findByTestId('dataset-upload-note')
    const cancel = screen.getByRole('button', { name: 'cancel' })
    await waitFor(() => expect(cancel).toHaveFocus())

    // The chosen file is work in hand, so the sheet asks first (J2-F26): it heard the Escape.
    await user.keyboard('{Escape}')
    expect(await screen.findByTestId('discard-changes-bar')).toBeInTheDocument()
    await user.click(screen.getByTestId('discard-changes-confirm'))
    expect(onClose).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('once every byte is out the button says it only stops the waiting, and the note says the server may still finish', async () => {
    const { spy, report } = heldUpload({
      cancelledMessage: 'Stopped waiting. The server already had the whole upload and may still finish it — check before sending it again.',
    })
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-files' })
    await choose(user)
    await screen.findByTestId('dataset-upload-progress')

    report({ phase: 'processing', loaded: 8192, total: 8192 })

    expect(await screen.findByRole('button', { name: 'Stop waiting' })).toHaveAttribute('title', expect.stringMatching(/stopping ends only your wait/))
    expect(screen.getByTestId('dataset-upload-progress-text')).toHaveTextContent('all sent')
    await user.click(screen.getByRole('button', { name: 'Stop waiting' }))
    expect(await screen.findByTestId('dataset-upload-note')).toHaveTextContent(/may still finish it/)
    spy.mockRestore()
  })

  it('a refusal is an error, announced as one, and the bar goes away', async () => {
    const spy = vi.spyOn(api, 'createDatasetWithFile').mockRejectedValue(
      new ApiError(409, null, "A dataset named 'acm_papers' already exists.", { kind: 'conflict' }))
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-files' })
    await choose(user)

    expect(await screen.findByRole('alert')).toHaveTextContent('already exists')
    expect(screen.queryByTestId('dataset-upload-progress')).toBeNull()
    expect(screen.queryByTestId('dataset-upload-note')).toBeNull()
    spy.mockRestore()
  })
})

describe('the add-datasets sheet', () => {
  it('uploads a file: only upload is offered for a file system, the identifier follows the file, the label is sent', async () => {
    // Spied rather than answered by MSW: jsdom's FormData does not cross into Node's fetch, and the
    // multipart request is http.ts's (postMultipart), not this sheet's.
    const upload = vi.spyOn(api, 'createDatasetWithFile')
      .mockResolvedValue({ ...created('acm_papers'), repositoryId: 'r-files' })
    const user = userEvent.setup()
    const { onStarted, onClose } = sheet({ initialRepositoryId: 'r-files' })

    expect(screen.getByTestId('dataset-mode-upload')).toBeVisible()
    expect(screen.queryByTestId('dataset-mode-import')).toBeNull()
    expect(screen.queryByTestId('dataset-mode-live')).toBeNull()

    await user.upload(screen.getByTestId('dataset-file-input'), new File(['a,b\n1,2\n'], 'acm_papers.csv', { type: 'text/csv' }))
    expect(screen.getByTestId('dataset-name-input')).toHaveValue('acm_papers')
    await user.type(screen.getByTestId('dataset-label-input'), 'ACM papers')
    await user.click(screen.getByTestId('dataset-submit'))

    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1))
    expect(upload).toHaveBeenCalledWith('p1', 'r-files',
      { name: 'acm_papers', description: '', displayLabel: 'ACM papers' }, expect.any(File),
      { signal: expect.any(AbortSignal), onProgress: expect.any(Function) })
    expect(onClose).toHaveBeenCalled()
    upload.mockRestore()
  })

  it('refuses an identifier the repository already holds before a byte is sent (J2-F21)', async () => {
    const upload = vi.spyOn(api, 'createDatasetWithFile')
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-files', registeredIn: () => new Map([['acm_papers', 'ds-1']]) })
    await user.upload(screen.getByTestId('dataset-file-input'), new File(['a'], 'acm_papers.csv'))
    await user.click(screen.getByTestId('dataset-submit'))
    expect(screen.getByRole('alert')).toHaveTextContent("A dataset with the identifier 'acm_papers' already exists in this repository.")
    expect(upload).not.toHaveBeenCalled()
    upload.mockRestore()
  })

  // Someone re-uploading a file usually wants to replace it: the refusal leads to Upload new version.
  it('offers the existing dataset\'s new version when an upload repeats its identifier', async () => {
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-files', registeredIn: () => new Map([['acm_papers', 'ds-1']]) })
    await user.upload(screen.getByTestId('dataset-file-input'), new File(['a'], 'acm_papers.csv'))
    await user.click(screen.getByTestId('dataset-submit'))
    const link = within(screen.getByRole('alert')).getByRole('link', { name: 'Upload it as a new version of acm_papers' })
    await user.click(link)
    // The chosen file is work in hand: leaving asks first, as the registered-table links do.
    await user.click(screen.getByTestId('discard-changes-confirm'))
    expect(screen.getByTestId('where')).toHaveTextContent('/datasets/ds-1')
  })

  it('offers no new version for a name taken in a repository that is not a file system', async () => {
    const user = userEvent.setup()
    const store: DataRepository = { id: 'r-s3', projectId: 'p1', tenantId: 't', name: 'bucket', description: '', type: 'OBJECT_STORAGE', provider: 'S3', bucketName: 'papers' }
    sheet({ repositories: [store], initialRepositoryId: 'r-s3', registeredIn: () => new Map([['acm_papers', 'ds-1']]) })
    await user.click(await screen.findByTestId('dataset-mode-upload'))
    await user.upload(screen.getByTestId('dataset-file-input'), new File(['a'], 'acm_papers.csv'))
    await user.click(screen.getByTestId('dataset-submit'))
    expect(screen.getByRole('alert')).toHaveTextContent("A dataset with the identifier 'acm_papers' already exists")
    expect(within(screen.getByRole('alert')).queryByRole('link')).toBeNull()
  })

  it('refuses a file over the upload limit before a byte is sent, and names the limit and the way round it', async () => {
    const upload = vi.spyOn(api, 'createDatasetWithFile')
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-files' })
    const big = new File(['a'], 'flights.csv')
    Object.defineProperty(big, 'size', { value: MAX_UPLOAD_BYTES + 1 })
    await user.upload(screen.getByTestId('dataset-file-input'), big)
    await user.click(screen.getByTestId('dataset-submit'))
    expect(screen.getByRole('alert')).toHaveTextContent(UPLOAD_TOO_LARGE)
    expect(screen.getByRole('alert')).toHaveTextContent('200 MB')
    expect(screen.getByRole('alert')).toHaveTextContent('imported from a database')
    expect(upload).not.toHaveBeenCalled()
    upload.mockRestore()
  })

  it('reads several tables live: the cost is stated, registered tables cannot be picked twice, each is registered', async () => {
    const registered: string[] = []
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders', 'customers', 'order_items'])),
      http.post('/api/projects/p1/repositories/r-pg/datasets', async ({ request }) => {
        const body = (await request.json()) as { name: string }
        registered.push(body.name)
        return HttpResponse.json(created(body.name), { status: 201 })
      }),
    )
    const user = userEvent.setup()
    const { onStarted, onClose } = sheet({ initialRepositoryId: 'r-pg' })

    await user.click(await screen.findByTestId('dataset-mode-live'))
    expect(screen.getByTestId('dataset-live-cost')).toHaveTextContent(/Nothing is copied.*runs against warehouse/)

    const browser = screen.getByTestId('dataset-schema-browser')
    expect(await within(browser).findByTestId('dataset-table-customers')).toBeDisabled()
    expect(within(browser).getByText('registered')).toBeVisible()

    await user.click(within(browser).getByTestId('dataset-table-select-all'))
    expect(within(browser).getByTestId('dataset-table-orders')).toBeChecked()
    expect(within(browser).getByTestId('dataset-table-order_items')).toBeChecked()
    await user.click(screen.getByTestId('dataset-submit'))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(registered).toEqual(['orders', 'order_items'])
    expect(onStarted.mock.calls[0][0].map((d: { name: string }) => d.name)).toEqual(['orders', 'order_items'])
  })

  // Every table already a dataset: Submit used to stay on and answer "Select at least one table."
  // for a list whose every box was ticked.
  it('says every table is already added and offers no submit when none is left to pick', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['customers'])),
    )
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-pg' })
    await user.click(await screen.findByTestId('dataset-mode-live'))
    const browser = screen.getByTestId('dataset-schema-browser')
    expect(await within(browser).findByTestId('dataset-tables-all-added')).toHaveTextContent('Every table here is already added.')
    expect(screen.getByTestId('dataset-submit')).toBeDisabled()
    expect(screen.getByTestId('dataset-submit')).toHaveAttribute('aria-describedby', expect.stringContaining('all-added'))
  })

  it('imports a batch whose second table fails: the failure stays on screen beside the one that worked', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders', 'order_items'])),
      http.post('/api/projects/p1/repositories/r-pg/datasets/import', async ({ request }) => {
        const { tableName } = (await request.json()) as { tableName: string }
        if (tableName === 'order_items') {
          return HttpResponse.json({ title: 'Conflict', status: 409, detail: "A dataset named 'order_items' already exists.", errorCode: 'NAME_TAKEN' }, { status: 409 })
        }
        return HttpResponse.json(created(tableName), { status: 201 })
      }),
    )
    const user = userEvent.setup()
    const { onStarted, onClose } = sheet({ initialRepositoryId: 'r-pg' })

    // Import is the first way a federated Postgres offers.
    const browser = await screen.findByTestId('dataset-schema-browser')
    await user.click(await within(browser).findByTestId('dataset-table-orders'))
    await user.click(within(browser).getByTestId('dataset-table-order_items'))
    await user.click(screen.getByTestId('dataset-submit'))

    const results = await screen.findByTestId('dataset-add-results')
    await waitFor(() => expect(within(results).getByRole('status')).toHaveTextContent('1 registered, 1 failed'))
    expect(within(results).getByTestId('dataset-add-result-order_items')).toHaveTextContent(/already exists/)
    expect(within(results).getByTestId('dataset-add-result-order_items')).toHaveAttribute('data-status', 'failed')
    expect(onStarted).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a project with no repository says so, and the way on makes it the working project (J2-F31, J1-F9)', async () => {
    const user = userEvent.setup()
    const { onChooseProject } = sheet()
    await user.selectOptions(screen.getByTestId('datasets-add-project'), 'p2')
    const notice = screen.getByTestId('datasets-no-repository')
    expect(notice).toHaveTextContent('empty has no repository yet.')
    await user.click(within(notice).getByRole('link', { name: 'Register a repository in it first' }))
    expect(onChooseProject).toHaveBeenCalledWith('p2')
  })

  it('a dismissal with edits asks first; a second Escape keeps editing; Discard closes (J2-F26)', async () => {
    const user = userEvent.setup()
    const { onClose } = sheet({ initialRepositoryId: 'r-files' })
    await user.type(screen.getByTestId('dataset-name-input'), 'draft')

    await user.keyboard('{Escape}')
    expect(screen.getByTestId('discard-changes-bar')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('discard-changes-bar')).toBeNull()
    expect(screen.getByTestId('dataset-name-input')).toHaveValue('draft')
    expect(onClose).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    await user.click(within(screen.getByTestId('discard-changes-bar')).getByRole('button', { name: /discard/i }))
    expect(onClose).toHaveBeenCalled()
  })

  it('a failed engine read is said for a database, and not for a file-system repository (the read is shared)', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json({ title: 'down' }, { status: 503 })),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders'])),
    )
    const client = createQueryClient()
    await client.fetchQuery(queries.relationalEngines()).catch(() => {})
    render(withQueryClient(
      <MemoryRouter>
        <RegisterDatasetDialog
          projects={projects} repositories={[files, warehouse]} registeredIn={() => new Map()}
          initialProjectId="p1" initialRepositoryId="r-files"
          onClose={() => {}} onStarted={() => {}} onChooseProject={() => {}}
        />
      </MemoryRouter>,
      client,
    ))

    expect(await screen.findByTestId('dataset-file-input-zone')).toBeVisible()
    expect(screen.queryByTestId('dataset-import-unchecked')).toBeNull()

    await userEvent.setup().selectOptions(screen.getByLabelText('repository'), 'r-pg')
    expect(await screen.findByTestId('dataset-import-unchecked')).toBeVisible()
  })

  it('a federated database offers Import and Read live, but no Upload (C3 review 3: an upload there is read live from a table that does not exist)', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders'])),
    )
    sheet({ initialRepositoryId: 'r-pg' })

    expect(await screen.findByTestId('dataset-mode-import')).toBeVisible()
    expect(screen.getByTestId('dataset-mode-live')).toBeVisible()
    expect(screen.queryByTestId('dataset-mode-upload')).toBeNull()
  })

  it('offers no way in for a database until its engine says what it can do — the default never jumps under a form', async () => {
    let answer: (() => void) | null = null
    server.use(
      http.get('/api/relational-engines', () => new Promise<Response>((resolve) => {
        answer = () => resolve(HttpResponse.json(engines))
      })),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders'])),
    )
    sheet({ initialRepositoryId: 'r-pg' })

    expect(screen.getByTestId('dataset-modes-loading')).toHaveTextContent('Checking what warehouse can do')
    expect(screen.queryByTestId('dataset-name-input')).toBeNull()
    expect(screen.getByTestId('dataset-submit')).toBeDisabled()

    await waitFor(() => expect(answer).not.toBeNull())
    answer!()
    // Import is the first way a federated Postgres offers, and it is what opens.
    expect(await screen.findByTestId('dataset-schema-browser')).toBeVisible()
    expect(within(screen.getByTestId('dataset-mode-import')).getByRole('radio')).toBeChecked()
  })

  it('the "registered" link leaves through the dismissal check: ticked tables are not dropped without asking (C3 review)', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders', 'customers'])),
    )
    const user = userEvent.setup()
    const { onClose } = sheet({ initialRepositoryId: 'r-pg' })
    const browser = await screen.findByTestId('dataset-schema-browser')
    await user.click(await within(browser).findByTestId('dataset-table-orders'))

    await user.click(within(browser).getByRole('link', { name: 'registered — open customers' }))
    expect(screen.getByTestId('discard-changes-bar')).toBeVisible()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/)

    // Keep editing: the selection is still there, and nothing navigated.
    await user.click(within(screen.getByTestId('discard-changes-bar')).getByRole('button', { name: 'Keep editing' }))
    expect(within(browser).getByTestId('dataset-table-orders')).toBeChecked()
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/)

    // Discard: the sheet closes and the link goes where it pointed.
    await user.click(within(browser).getByRole('link', { name: 'registered — open customers' }))
    await user.click(screen.getByTestId('discard-changes-confirm'))
    expect(onClose).toHaveBeenCalled()
    expect(screen.getByTestId('where')).toHaveTextContent('/datasets/ds-customers')
  })

  it('a registered table\'s checkbox is named by the table and described as registered; its link sits outside the label (C3 review)', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders', 'customers'])),
    )
    sheet({ initialRepositoryId: 'r-pg' })
    const browser = await screen.findByTestId('dataset-schema-browser')
    const box = await within(browser).findByTestId('dataset-table-customers')
    expect(box).toHaveAccessibleName('customers')
    expect(box).toHaveAccessibleDescription('already registered')
    expect(within(browser).getByTestId('dataset-table-orders')).toHaveAccessibleName('orders')
    const link = within(browser).getByRole('link', { name: 'registered — open customers' })
    expect(link.closest('label')).toBeNull()
  })

  it('with nothing in hand, "registered" opens the dataset at once', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders', 'customers'])),
    )
    const user = userEvent.setup()
    const { onClose } = sheet({ initialRepositoryId: 'r-pg' })
    const browser = await screen.findByTestId('dataset-schema-browser')
    await user.click(await within(browser).findByRole('link', { name: 'registered — open customers' }))
    expect(screen.queryByTestId('discard-changes-bar')).toBeNull()
    expect(onClose).toHaveBeenCalled()
    expect(screen.getByTestId('where')).toHaveTextContent('/datasets/ds-customers')
  })

  it('select-all is partially checked when some are picked, through the native state only (no aria-checked on a checkbox)', async () => {
    server.use(
      http.get('/api/relational-engines', () => HttpResponse.json(engines)),
      http.get('/api/projects/p1/repositories/r-pg/scan', () => HttpResponse.json(['orders', 'order_items'])),
    )
    const user = userEvent.setup()
    sheet({ initialRepositoryId: 'r-pg' })
    const browser = await screen.findByTestId('dataset-schema-browser')
    await user.click(await within(browser).findByTestId('dataset-table-orders'))
    const all = within(browser).getByTestId('dataset-table-select-all')
    expect(all).toBePartiallyChecked()
    expect(all).not.toHaveAttribute('aria-checked')
  })

  it('takes a dropped file, as the version dialog does — one file chooser (C3 review)', async () => {
    sheet({ initialRepositoryId: 'r-files' })
    const file = new File(['a,b\n1,2\n'], 'dropped.csv', { type: 'text/csv' })
    fireEvent.drop(screen.getByTestId('dataset-file-input-zone'), { dataTransfer: { files: [file] } })
    expect(screen.getByTestId('dataset-file-input-chosen')).toHaveTextContent('dropped.csv')
    expect(screen.getByTestId('dataset-name-input')).toHaveValue('dropped')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Remove dropped.csv' }))
    expect(screen.queryByTestId('dataset-file-input-chosen')).toBeNull()
  })
})

