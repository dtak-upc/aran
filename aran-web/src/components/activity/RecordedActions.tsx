import React from 'react'
import { NOT_YET_RECORDED, RECORDED_ACTIONS } from '@/lib/auditActions'

/**
 * What the audit trail records and what it does not (UI audit J7-F1): a log that silently omits
 * deletes reads as "nothing was deleted", so every place that shows the log says what is in it.
 * The list is pinned against the server's writers by `lib/auditActions.test.ts`.
 *
 * The sentence is the same wherever it appears — the administration area's header, and the
 * workspace Activity page's "What is recorded" disclosure — so it is one component.
 */
export const RecordedActionsText: React.FC = () => (
  <>
    <strong>Recorded:</strong> {Object.values(RECORDED_ACTIONS).join(', ')}.{' '}
    <strong>Everything else is not recorded yet</strong>, including {NOT_YET_RECORDED.join(', ')} — a
    missing line for any of it does not mean it did not happen.
  </>
)
