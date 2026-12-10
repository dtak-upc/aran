import type { ReactNode } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { Address } from './Address'
import { withQueryClient } from './withQueryClient'

/**
 * Renders `routes` at `path` under a query client (`withQueryClient`, a fresh one unless `client`
 * is given), each route's element with the `Address` probe beside it.
 */
export function renderAt(path: string, routes: Array<[pattern: string, element: ReactNode]>, client?: QueryClient) {
  return render(withQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        {routes.map(([pattern, element]) => <Route key={pattern} path={pattern} element={<>{element}<Address /></>} />)}
      </Routes>
    </MemoryRouter>,
    client,
  ))
}
