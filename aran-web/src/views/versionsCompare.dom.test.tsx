import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '@/test/server'
import { demoWorld } from '@/test/handlers'
import { renderAt } from '@/test/routing'
import { VersionsView } from './VersionsView'
import { useProjectsStore } from '@/stores/projectsStore'
import { DEMO_PROJECT_ID } from '@/services/demo/demoWorld'

// The versions listed are one project's: the page reads the active project's.
beforeEach(() => { useProjectsStore.setState({ activeProjectId: DEMO_PROJECT_ID }) })

/**
 * Comparing two schema versions (UI Tier C1, audit J4-F18): the comparison is in the address, so
 * it is a link to send and survives a reload; it names each side's author and dates; and a class
 * the active schema has opens its page from the diff (J4-F19: "link it from the diff").
 */

function openAt(path: string) {
  return renderAt(path, [['/versions', <VersionsView />]])
}

describe('the version comparison', () => {
  it('opens from the address, names both sides with their authors, and links the active classes', async () => {
    server.use(demoWorld())
    openAt('/versions?compare=1..2')
    const compare = await screen.findByTestId('versions-compare', {}, { timeout: 5000 })
    expect(compare).toHaveAccessibleName('Changes v1 → v2')
    const sides = within(compare).getByTestId('versions-compare-sides')
    expect(sides).toHaveTextContent('v1')
    expect(sides).toHaveTextContent('by Demo User')
    expect(await within(compare).findByRole('link', { name: 'Int_researchers' }, { timeout: 5000 }))
      .toHaveAttribute('href', '/classes/Int_researchers')
    expect(within(compare).getByRole('link', { name: 'IPaper' })).toHaveAttribute('href', '/classes/IPaper')
  })

  it('"Compare with active" writes the pair into the address; close clears it', async () => {
    server.use(demoWorld())
    const user = userEvent.setup()
    openAt('/versions')
    await user.click(await screen.findByTestId('version-compare-1', {}, { timeout: 5000 }))
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent(/^\/versions\?compare=2\.\.1$/))
    expect(await screen.findByTestId('versions-compare')).toBeVisible()
    await user.click(screen.getByTestId('versions-compare-close'))
    expect(screen.queryByTestId('versions-compare')).toBeNull()
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/versions$/)
  })

  it('a diff that fails is an announced error with Retry, and Retry computes it (review 3 of C1)', async () => {
    let diffs = 0
    server.use(
      http.get('/api/schema/versions/:a/diff/:b', () => {
        diffs += 1
        if (diffs === 1) return HttpResponse.json({ title: 'Gateway Timeout', detail: 'the engine did not answer' }, { status: 504 })
        return undefined
      }),
      demoWorld(),
    )
    const user = userEvent.setup()
    openAt('/versions?compare=1..2')
    const failure = await screen.findByTestId('versions-compare-error', {}, { timeout: 5000 })
    expect(failure).toHaveAttribute('role', 'alert')
    expect(failure).toHaveTextContent('Couldn’t compute the changes')
    expect(failure).toHaveTextContent('the engine did not answer')
    // The AA pair every error block uses, not the dark-skin-only rose text (J6-F13).
    expect(failure.className).toContain('text-destructive-foreground')

    await user.click(within(failure).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('link', { name: 'IPaper' }, { timeout: 5000 })).toHaveAttribute('href', '/classes/IPaper')
    expect(screen.queryByTestId('versions-compare-error')).toBeNull()
    expect(diffs).toBe(2)
  })

  it('names who created each version in the history', async () => {
    server.use(demoWorld())
    openAt('/versions')
    expect(await screen.findByTestId('version-author-2', {}, { timeout: 5000 })).toHaveTextContent('Demo User')
  })
})
