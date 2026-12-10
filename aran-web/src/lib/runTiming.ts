import type { PlanningReport, QueryRunResult } from '@/services/types'

import { formatMs } from './format'
import { wireValue } from './wireJson'
/** `elapsedMillis` off a planning report that may arrive as an object or a JSON string. */
function planningMillis(planning: PlanningReport | string | null | undefined): number | null {
  const millis = wireValue<PlanningReport>(planning)?.elapsedMillis
  return typeof millis === 'number' && Number.isFinite(millis) ? millis : null
}

/**
 * The result meta line's timing (UI audit J5-F13). `elapsedMs` is execution only, so a Run that
 * spent 20 s planning read "35 ms" — the one number an admin would use to find the slow part
 * pointed away from it. With the planner's own account present, both phases are named.
 */
export function runTiming(result: Pick<QueryRunResult, 'elapsedMs' | 'planning'>): string {
  const planned = planningMillis(result.planning)
  const ran = formatMs(result.elapsedMs)
  return planned === null ? ran : `planned ${formatMs(planned)} · ran ${ran}`
}
