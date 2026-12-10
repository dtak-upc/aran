import type { ReactNode } from 'react'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { createQueryClient } from '@/services/queryClient'

/**
 * `ui` under a query cache of its own (UI Tier C7) — what a view reading `hooks/queries.ts` needs
 * to render at all. A fresh client per call, so no test reads another's cached answer; pass one in
 * to inspect or seed it. Invalidation is not wired: a test that needs it mounts `QueryProvider`.
 */
export function withQueryClient(ui: ReactNode, client: QueryClient = createQueryClient()) {
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}
