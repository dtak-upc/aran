import { expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import { server } from '@/test/server'
import { IDENTITY_CONFIG_PATH } from '@/lib/backendHealth'
import { TerminalTopBar } from './TerminalTopBar'

it('a health check still in flight when the bar unmounts asks nothing more', async () => {
  let answerHealth!: () => void
  const healthHeld = new Promise<void>((resolve) => { answerHealth = resolve })
  const identityAsked: string[] = []
  server.use(
    http.get('/api/health', async () => {
      await healthHeld
      return HttpResponse.json({ status: 'UP', components: { db: { status: 'UP' } } })
    }),
    http.get(IDENTITY_CONFIG_PATH, ({ request }) => {
      identityAsked.push(request.url)
      return HttpResponse.json({ issuer: 'test' })
    }),
    http.get('/api/jobs', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([])),
  )
  const { unmount } = render(<MemoryRouter><TerminalTopBar /></MemoryRouter>)
  unmount()
  answerHealth()
  // The identity probe follows the health answer within a tick when nothing stops it.
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(identityAsked).toEqual([])
})
