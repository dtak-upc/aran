import { afterEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { queryEngine } from '@/test/handlers'
import { withQueryClient } from '@/test/withQueryClient'
import { stubClipboard } from '@/test/clipboard'
import type { CreatedApiToken } from '@/services/types'
import { ApiTokensDialog } from './ApiTokensDialog'
import { useProjectsStore } from '@/stores/projectsStore'

/**
 * The freshly issued secret's copy button (J5-F17). On a plain-http install `navigator.clipboard`
 * is undefined; the click used to throw before saying anything, so the one chance to copy the
 * secret ended in silence.
 */

const ISSUED: CreatedApiToken = {
  token: {
    id: 'tok-1',
    name: 'nightly export',
    prefix: 'aran_pat_3f2a',
    scope: 'READ',
    status: 'active',
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: '2026-10-01T00:00:00Z',
  },
  secret: 'aran_pat_3f2a_secret',
}

afterEach(() => stubClipboard(undefined))

/** userEvent.setup() installs a clipboard of its own, so the page's is set after it. */
async function issueToken(writeText: ((text: string) => Promise<void>) | undefined) {
  server.use(
    http.get('/api/tokens', () => HttpResponse.json([])),
    http.post('/api/tokens', () => HttpResponse.json(ISSUED)),
    http.get('/api/projects', () => HttpResponse.json([])),
    queryEngine({ catalog: () => HttpResponse.json({ title: 'down' }, { status: 503 }) }).handler,
  )
  const user = userEvent.setup()
  stubClipboard(writeText)
  render(withQueryClient(<ApiTokensDialog isOpen onClose={() => {}} />))
  await user.type(screen.getByTestId('api-token-name'), 'nightly export')
  await user.click(screen.getByTestId('api-token-create'))
  await screen.findByTestId('api-token-secret')
  return user
}

describe('copying a new API token', () => {
  it('says it could not copy on a page without a clipboard, and never "copied"', async () => {
    const user = await issueToken(undefined)
    await user.click(screen.getByTestId('api-token-copy'))
    expect(await screen.findByTestId('api-tokens-error')).toHaveTextContent('Could not copy — select the token and copy it manually.')
    expect(screen.getByTestId('api-token-copy')).toHaveTextContent('copy')
    expect(screen.getByTestId('api-token-copy')).not.toHaveTextContent('copied')
  })

  it('says "copied" when the clipboard took the secret', async () => {
    const written: string[] = []
    const user = await issueToken(async (text) => { written.push(text) })
    await user.click(screen.getByTestId('api-token-copy'))
    expect(await screen.findByText('copied')).toBeInTheDocument()
    expect(written).toEqual(['aran_pat_3f2a_secret'])
    expect(screen.queryByTestId('api-tokens-error')).toBeNull()
  })
})

describe('the Python example under a new token', () => {
  const PAPERS = {
    id: '0b6f2c1e-0000-4000-8000-000000000001', tenantId: 't', name: 'papers', description: '', createdBy: 'u',
    createdAt: '', color: '', privacy: 'PRIVATE', status: 'ACTIVE', progress: 0, myRole: 'EDITOR' as const, handle: 'papers',
  }

  it('asks for a project when none is chosen, then names the chosen one by its handle', async () => {
    useProjectsStore.setState({ projects: [PAPERS], status: 'ready', activeProjectId: null, loadError: null, error: null })
    const user = await issueToken(async () => {})
    await user.click(screen.getByText('Use it from Python'))
    // It used to say nothing was promoted, and leave "<project id>" to fill in.
    expect(screen.getByTestId('api-token-python')).toHaveTextContent('# Choose a project above to fill in its handle and a class.')

    await user.selectOptions(screen.getByLabelText('Project for the example'), PAPERS.id)
    expect(await screen.findByText(/aran\.connect\(project_id="papers"\)/)).toBeInTheDocument()
    expect(screen.getByTestId('api-token-python')).not.toHaveTextContent(PAPERS.id)
  })
})
