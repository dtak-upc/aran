import { useAuthStore } from '@/stores/authStore'
import type { Me } from '@/services/types'

/**
 * The signed-in user and tenant, as `RequireAuth` guarantees them by the time the workbench renders
 * (`/api/me` resolved, one membership). History and the worksheet's tabs are kept per user and
 * tenant; with neither known nothing is read or written, so a test that reads either signs in.
 * `domSetup` signs out after every test.
 */
export const TEST_OWNER = { tenantId: 't-test', userId: 'u-test' }

export function signIn(owner: { tenantId: string; userId: string } = TEST_OWNER) {
  useAuthStore.setState({ me: { userId: owner.userId } as Me, activeTenantId: owner.tenantId })
  return owner
}

export function signOut() {
  useAuthStore.setState({ me: null, activeTenantId: null })
}
