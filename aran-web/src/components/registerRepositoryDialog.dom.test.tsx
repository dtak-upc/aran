import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { withQueryClient } from '@/test/withQueryClient'
import { RegisterRepositoryDialog } from './RegisterRepositoryDialog'
import { RepositoriesListView } from '@/views/RepositoriesListView'
import useProjectsStore from '@/stores/projectsStore'
import type { DataRepository, Project, RelationalEngineInfo, RepositoryKindSpec, SingerTapInfo } from '@/services/types'

/**
 * The repository dialog opens on the form it was asked for: a stored repository's values for an
 * edit, and a blank form for a new one — never what an earlier edit loaded. Registering a
 * repository right after cancelling an edit used to pre-fill its database, username, schema and
 * the masked password from the repository just edited.
 */

const warehouse: DataRepository = {
  id: 'r1', projectId: 'p1', tenantId: 't1', name: 'warehouse', description: 'prod', type: 'RELATIONAL_DB',
  engine: 'POSTGRESQL', host: 'db.internal', port: 5433, database: 'sales', username: 'reader',
  password: '********', schema: 'dbo', federated: true,
}

function Harness() {
  const [form, setForm] = useState<{ existing?: DataRepository } | null>(null)
  return (
    <>
      <button type="button" onClick={() => setForm({ existing: warehouse })}>edit</button>
      <button type="button" onClick={() => setForm({})}>new</button>
      {form && (
        <RegisterRepositoryDialog
          key={form.existing?.id ?? 'new'}
          projectId="p1"
          existing={form.existing}
          onSave={() => {}}
          onClose={() => setForm(null)}
        />
      )}
    </>
  )
}

function answers() {
  server.use(
    http.get('/api/repository-types', () => HttpResponse.json([])),
    http.get('/api/relational-engines', () => HttpResponse.json([])),
    http.get('/api/singer-taps', () => HttpResponse.json([])),
  )
}

describe('the repository dialog opens on the form it was asked for', () => {
  it('an edit shows the stored values; a new repository after it starts blank', async () => {
    answers()
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))

    await user.click(screen.getByRole('button', { name: 'edit' }))
    expect(screen.getByTestId('repo-name-input')).toHaveValue('warehouse')
    expect(screen.getByTestId('repo-database-input')).toHaveValue('sales')
    expect(screen.getByTestId('repo-password-input')).toHaveValue('********')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('repo-name-input')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'new' }))
    expect(screen.getByTestId('repo-name-input')).toHaveValue('')
    expect(screen.getByTestId('repo-host-input')).toHaveValue('')
    expect(screen.getByTestId('repo-database-input')).toHaveValue('')
    expect(screen.getByTestId('repo-username-input')).toHaveValue('')
    expect(screen.getByTestId('repo-password-input')).toHaveValue('')
    expect(screen.getByTestId('repo-schema-input')).toHaveValue('public')
    expect(screen.getByTestId('repo-federated-input')).not.toBeChecked()
  })
})

describe('a file-system repository', () => {
  // Nothing to connect to: a Test Connection there could only ever say yes.
  it('offers no connection test', async () => {
    answers()
    const files: DataRepository = { id: 'r2', projectId: 'p1', tenantId: 't1', name: 'uploads', description: '', type: 'FILE_SYSTEM' }
    render(withQueryClient(<RegisterRepositoryDialog projectId="p1" existing={files} onSave={() => {}} onClose={() => {}} />))
    expect(await screen.findByTestId('repo-name-input')).toHaveValue('uploads')
    expect(screen.queryByRole('button', { name: 'Test Connection' })).toBeNull()
  })
})

describe('opening the repository dialog from the Repositories list', () => {
  beforeEach(() => {
    useProjectsStore.setState({ projects: [], status: 'idle', loading: false, loadError: null, error: null })
  })

  function list() {
    answers()
    server.use(
      http.get('/api/projects', () => HttpResponse.json([{ id: 'p1', name: 'papers', color: '#123456' } as Project])),
      http.get('/api/repositories', () => HttpResponse.json([warehouse])),
      http.get('/api/datasets', () => HttpResponse.json([])),
    )
    render(withQueryClient(<MemoryRouter initialEntries={['/repositories']}><RepositoriesListView /></MemoryRouter>))
  }

  // With one project to register into, the picker asked a question with one answer: the form opens
  // on it at once and names it.
  it('Register with one project: the form opens on it, names it, takes focus, and closing it hands focus back to Register', async () => {
    list()
    const user = userEvent.setup()
    const register = screen.getByTestId('repos-new-button')
    await waitFor(() => expect(register).toBeEnabled())
    await user.click(register)
    expect(screen.queryByTestId('repos-project-papers')).toBeNull()

    const name = await screen.findByTestId('repo-name-input')
    expect(screen.getByTestId('repo-form-project')).toHaveTextContent('papers')
    expect(name).toHaveValue('')
    expect(screen.getByRole('dialog', { name: 'Register data repository' })).toContainElement(document.activeElement as HTMLElement)
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('repo-name-input')).toBeNull()
    expect(register).toHaveFocus()
  })

  it('Register with two projects asks which one first, then names it in the form', async () => {
    answers()
    server.use(
      http.get('/api/projects', () => HttpResponse.json([
        { id: 'p1', name: 'papers', color: '#123456' } as Project,
        { id: 'p2', name: 'grants', color: '#654321' } as Project,
      ])),
      http.get('/api/repositories', () => HttpResponse.json([warehouse])),
      http.get('/api/datasets', () => HttpResponse.json([])),
    )
    render(withQueryClient(<MemoryRouter initialEntries={['/repositories']}><RepositoriesListView /></MemoryRouter>))
    const user = userEvent.setup()
    const register = screen.getByTestId('repos-new-button')
    await waitFor(() => expect(register).toBeEnabled())
    await user.click(register)
    expect(await screen.findByRole('dialog', { name: 'Which project is this repository for?' })).toBeVisible()
    await user.click(screen.getByTestId('repos-project-grants'))
    await user.click(screen.getByTestId('repos-project-confirm'))
    expect(await screen.findByTestId('repo-form-project')).toHaveTextContent('grants')
  })

  it('a row\'s Edit opens on that repository, and closing hands focus back to the Edit button', async () => {
    list()
    const user = userEvent.setup()
    const edit = await screen.findByRole('button', { name: 'Edit warehouse' })
    await user.click(edit)

    expect(await screen.findByTestId('repo-database-input')).toHaveValue('sales')
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('repo-database-input')).toBeNull()
    expect(edit).toHaveFocus()
  })

  it('the sheet\'s Edit opens once the sheet has closed, and closing hands focus back to the row that opened the sheet', async () => {
    list()
    const user = userEvent.setup()
    const open = await screen.findByTestId('repos-open-warehouse')
    open.focus()
    await user.keyboard('{Enter}')
    const sheet = await screen.findByRole('dialog', { name: 'Repository warehouse' })
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }))

    expect(await screen.findByTestId('repo-database-input')).toHaveValue('sales')
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('repo-database-input')).toBeNull()
    expect(screen.getByTestId('repos-open-warehouse')).toHaveFocus()
  })
})

describe('what each kind\'s form sends', () => {
  const ENGINES: RelationalEngineInfo[] = [
    { id: 'POSTGRESQL', displayName: 'PostgreSQL', defaultPort: 5432, supportsFederation: true, bulkExtract: 'LAKE_NATIVE', bulkExtractReady: true },
    { id: 'MYSQL', displayName: 'MySQL', defaultPort: 3306, supportsFederation: true, bulkExtract: 'LAKE_NATIVE', bulkExtractReady: true },
  ] as RelationalEngineInfo[]
  const TAPS: SingerTapInfo[] = [
    { id: 'tap-csv', label: 'CSV tap', configKeys: ['path', 'token'], secretKeys: ['token'] },
    { id: 'tap-gh', label: 'GitHub tap', configKeys: ['repo'], secretKeys: [] },
  ] as SingerTapInfo[]
  const KINDS = (['RELATIONAL_DB', 'FILE_SYSTEM', 'OBJECT_STORAGE', 'ICEBERG_REST', 'SINGER_TAP'] as const).map((type) => (
    { type, maturity: 'SUPPORTED', available: true, unavailableReason: null, capabilities: [], fields: [] }
  )) as RepositoryKindSpec[]

  /** Opens a new repository's form and returns what Save posts. */
  async function newForm() {
    let posted: unknown = null
    server.use(
      http.get('/api/repository-types', () => HttpResponse.json(KINDS)),
      http.get('/api/relational-engines', () => HttpResponse.json(ENGINES)),
      http.get('/api/singer-taps', () => HttpResponse.json(TAPS)),
      http.post('/api/projects/p1/repositories', async ({ request }) => {
        posted = await request.json()
        return HttpResponse.json({ ...(posted as object), id: 'r9', projectId: 'p1', tenantId: 't1' })
      }),
    )
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'new' }))
    await screen.findByTestId('repo-kind-SINGER_TAP')
    const save = async () => {
      await user.click(screen.getByTestId('repo-submit'))
      await waitFor(() => expect(screen.queryByTestId('repo-name-input')).toBeNull())
      return posted
    }
    return { user, save }
  }

  it('a database: the engine sets its port, and every connection field is sent', async () => {
    const { user, save } = await newForm()
    await user.type(screen.getByTestId('repo-name-input'), 'shop')
    await screen.findByRole('option', { name: 'MySQL' })
    await user.selectOptions(screen.getByLabelText('Engine'), 'MYSQL')
    expect(screen.getByTestId('repo-port-input')).toHaveValue(3306)
    await user.type(screen.getByTestId('repo-host-input'), 'db.internal')
    await user.type(screen.getByTestId('repo-database-input'), 'sales')
    await user.clear(screen.getByTestId('repo-schema-input'))
    await user.type(screen.getByTestId('repo-schema-input'), 'dbo')
    await user.type(screen.getByTestId('repo-username-input'), 'reader')
    await user.type(screen.getByTestId('repo-password-input'), 'pw')
    await user.click(screen.getByTestId('repo-federated-input'))

    expect(await save()).toEqual({
      name: 'shop', description: '', type: 'RELATIONAL_DB', engine: 'MYSQL', host: 'db.internal', port: 3306,
      database: 'sales', username: 'reader', password: 'pw', schema: 'dbo', federated: true,
    })
  })

  it('object storage: provider, bucket, endpoint, keys and region', async () => {
    const { user, save } = await newForm()
    await user.type(screen.getByTestId('repo-name-input'), 'lake')
    await user.click(screen.getByTestId('repo-kind-OBJECT_STORAGE'))
    await user.selectOptions(screen.getByLabelText('Cloud Provider'), 'MINIO')
    await user.type(screen.getByLabelText('Bucket Name'), 'raw')
    await user.type(screen.getByLabelText('Custom Endpoint (optional)'), 'http://garage:3900')
    await user.type(screen.getByLabelText('Access Key / ID'), 'AK')
    await user.type(screen.getByLabelText('Secret Key'), 'SK')
    expect(screen.getByLabelText('Region')).toHaveAttribute('placeholder', 'us-east-1')
    await user.clear(screen.getByLabelText('Region'))
    await user.type(screen.getByLabelText('Region'), 'garage')

    expect(await save()).toEqual({
      name: 'lake', description: '', type: 'OBJECT_STORAGE', provider: 'MINIO', endpoint: 'http://garage:3900',
      bucketName: 'raw', accessKey: 'AK', secretKey: 'SK', region: 'garage',
    })
  })

  it('an Iceberg catalog: the catalog and its data plane, whose keys are the object-storage ones', async () => {
    const { user, save } = await newForm()
    await user.type(screen.getByTestId('repo-name-input'), 'ice')
    await user.click(screen.getByTestId('repo-kind-ICEBERG_REST'))
    expect(screen.getByLabelText('Storage Provider').querySelectorAll('option')).toHaveLength(3)
    await user.type(screen.getByLabelText('Catalog URI'), 'http://rest:8181')
    await user.type(screen.getByLabelText('Warehouse (optional)'), 'wh')
    await user.type(screen.getByLabelText('Catalog Bearer Token (optional)'), 'tok')
    await user.selectOptions(screen.getByLabelText('Storage Provider'), 'GCS')
    await user.type(screen.getByLabelText('Storage Endpoint (optional)'), 'http://gcs')
    await user.type(screen.getByLabelText('Access Key / ID'), 'AK')
    expect(screen.getByLabelText('Region')).not.toHaveAttribute('placeholder')

    // Switching to object storage keeps the shared keys and endpoint; only provider and region reset.
    await user.click(screen.getByTestId('repo-kind-OBJECT_STORAGE'))
    expect(screen.getByLabelText('Access Key / ID')).toHaveValue('AK')
    expect(screen.getByLabelText('Custom Endpoint (optional)')).toHaveValue('http://gcs')
    expect(screen.getByLabelText('Cloud Provider')).toHaveValue('S3')
    // And back: an Iceberg pick starts its catalog and data plane over.
    await user.click(screen.getByTestId('repo-kind-ICEBERG_REST'))
    expect(screen.getByLabelText('Catalog URI')).toHaveValue('')
    expect(screen.getByLabelText('Access Key / ID')).toHaveValue('')
    await user.type(screen.getByLabelText('Catalog URI'), 'http://rest:8181')

    expect(await save()).toEqual({
      name: 'ice', description: '', type: 'ICEBERG_REST', catalogUri: 'http://rest:8181', warehouse: '', token: '',
      provider: 'S3', endpoint: '', accessKey: '', secretKey: '', region: 'us-east-1',
    })
  })

  it('a Singer tap: its own settings, cleared when another tap is picked', async () => {
    const { user, save } = await newForm()
    await user.type(screen.getByTestId('repo-name-input'), 'csv')
    await user.click(screen.getByTestId('repo-kind-SINGER_TAP'))
    await user.selectOptions(await screen.findByTestId('repo-tap-select'), 'tap-gh')
    await user.type(screen.getByTestId('repo-tap-config-repo'), 'org/repo')
    await user.selectOptions(screen.getByTestId('repo-tap-select'), 'tap-csv')
    expect(screen.queryByTestId('repo-tap-config-repo')).toBeNull()
    expect(screen.getByTestId('repo-tap-config-token')).toHaveAttribute('type', 'password')
    await user.type(screen.getByTestId('repo-tap-config-path'), '/data')
    await user.type(screen.getByTestId('repo-tap-config-token'), 's3cret')

    expect(await save()).toEqual({
      name: 'csv', description: '', type: 'SINGER_TAP', tapId: 'tap-csv', config: { path: '/data', token: 's3cret' },
    })
  })
})

describe('a connection test\'s answer is placed on the field it names', () => {
  /** A new relational repository's form, filled in, with the test route answering `answer`. */
  async function testWith(answer: Record<string, unknown>) {
    server.use(
      http.get('/api/repository-types', () => HttpResponse.json([])),
      http.get('/api/relational-engines', () => HttpResponse.json([])),
      http.get('/api/singer-taps', () => HttpResponse.json([])),
      http.post('/api/projects/p1/repositories/test-connection', () =>
        HttpResponse.json({ testedAt: '2026-12-09T20:00:00Z', ...answer })),
    )
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'new' }))
    await user.type(screen.getByTestId('repo-host-input'), 'db.internal')
    await user.type(screen.getByTestId('repo-database-input'), 'sales')
    await user.type(screen.getByTestId('repo-username-input'), 'reader')
    await user.type(screen.getByTestId('repo-password-input'), 'nope')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    return user
  }

  it('a refused password: the sentence sits under Username, both fields are invalid, and editing one clears it', async () => {
    const user = await testWith({
      success: false, cause: 'AUTHENTICATION', fields: ['username', 'password'],
      message: 'The server did not accept this Username and Password. Check both.',
      details: 'FATAL: password authentication failed for user "reader" [SQLState=28P01]',
    })

    const sentence = await screen.findByTestId('repo-field-test-error')
    expect(sentence).toHaveTextContent('The server did not accept this Username and Password. Check both.')
    expect(sentence).toHaveAttribute('id', 'repoUsername-test-error')
    const username = screen.getByLabelText('Username')
    const password = screen.getByLabelText('Password')
    expect(username).toHaveAttribute('aria-invalid', 'true')
    expect(username).toHaveAccessibleDescription('The server did not accept this Username and Password. Check both.')
    expect(password).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Host')).not.toHaveAttribute('aria-invalid')
    // The foot of the dialog still says it failed, points at the field, and keeps the server's own words.
    const status = screen.getByTestId('repo-test-status')
    expect(status).toHaveAttribute('role', 'alert')
    expect(status).toHaveTextContent('The field marked above says what to check.')
    expect(status).toHaveTextContent('password authentication failed')
    // A screen reader hears the sentence itself in the alert, not only the pointer to it.
    expect(status).toHaveTextContent('The server did not accept this Username and Password. Check both.')

    await user.type(password, 'x')
    expect(screen.queryByTestId('repo-field-test-error')).toBeNull()
    expect(screen.queryByTestId('repo-test-status')).toBeNull()
    expect(password).not.toHaveAttribute('aria-invalid')
  })

  it('a failure that names no field reads where it always did, with the server\'s own words', async () => {
    await testWith({
      success: false, cause: 'UNKNOWN', fields: [],
      message: 'The connection failed, and Aran cannot tell why. The source\'s own message says more.',
      details: 'Something odd [SQLState=XX000]',
    })

    const status = await screen.findByTestId('repo-test-status')
    await waitFor(() => expect(status).toHaveTextContent('Aran cannot tell why'))
    expect(status).toHaveTextContent('Something odd [SQLState=XX000]')
    expect(screen.getByLabelText('Username')).not.toHaveAttribute('aria-invalid')
    expect(screen.getByLabelText('Host')).not.toHaveAttribute('aria-invalid')
  })

  it('a failure naming a field this form does not show reads at the foot, with the server\'s own words', async () => {
    server.use(
      http.get('/api/repository-types', () => HttpResponse.json((['SINGER_TAP'] as const).map((type) => (
        { type, maturity: 'SUPPORTED', available: true, unavailableReason: null, capabilities: [], fields: [] })))),
      http.get('/api/relational-engines', () => HttpResponse.json([])),
      http.get('/api/singer-taps', () => HttpResponse.json([{ id: 'tap-csv', label: 'CSV tap', configKeys: ['path'], secretKeys: [] }])),
      http.post('/api/projects/p1/repositories/test-connection', () => HttpResponse.json({
        testedAt: '2026-12-09T20:00:00Z', success: false, cause: 'SETTINGS_REFUSED', fields: ['config.api_key'],
        message: 'Tap setting \'api_key\' not provided',
      })),
    )
    const user = userEvent.setup()
    render(withQueryClient(<Harness />))
    await user.click(screen.getByRole('button', { name: 'new' }))
    await user.click(await screen.findByTestId('repo-kind-SINGER_TAP'))
    await user.selectOptions(await screen.findByTestId('repo-tap-select'), 'tap-csv')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))

    const status = await screen.findByTestId('repo-test-status')
    await waitFor(() => expect(status).toHaveTextContent('Tap setting \'api_key\' not provided'))
    expect(status).not.toHaveTextContent('The field marked above')
    expect(screen.queryByTestId('repo-field-test-error')).toBeNull()
  })

  it('a pass says what it saw, the table count included', async () => {
    await testWith({
      success: true, cause: null, fields: [],
      message: 'Connected to POSTGRESQL at db.internal:5432. Server: PostgreSQL 17.0. Schema \'public\' has 12 tables and views Aran can list.',
    })

    const status = await screen.findByTestId('repo-test-status')
    await waitFor(() => expect(status).toHaveTextContent('Schema \'public\' has 12 tables and views Aran can list.'))
    expect(status).toHaveAttribute('role', 'status')
  })
})
