import type { Project } from '@/services/types'

/**
 * A project's status as the dashboard's recent projects and the projects page show it: the word in
 * lower case (an unset status reads as ACTIVE) and the colour of its dot.
 */
export function projectStatus(p: Pick<Project, 'status'>): { label: string; variant: 'ok' | 'warn' | 'idle' } {
  const label = (p.status || 'ACTIVE').toLowerCase()
  return { label, variant: label === 'active' ? 'ok' : label === 'review' ? 'warn' : 'idle' }
}
