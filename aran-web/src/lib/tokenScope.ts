import type { ApiTokenSummary } from '@/services/types'

/** A token's scope as the scope choice names it, wherever a token is listed. */
export function scopeLabel(scope: ApiTokenSummary['scope']): string {
  return scope === 'READ' ? 'Read only' : 'Full access'
}
