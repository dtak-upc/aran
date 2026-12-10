import { Activity, BadgeCheck, BarChart3, Database, HeartPulse, KeyRound, Users } from 'lucide-react'

/**
 * The administration area's sections in navigation order: the sidebar's links, the `/admin/:section`
 * values AdminView accepts and each section's tab title all read this one list, so a section cannot
 * be routable without a link or linked without a title.
 */
export const ADMIN_SECTIONS = [
  { id: 'users', label: 'Members', icon: Users },
  { id: 'usage', label: 'Usage', icon: BarChart3 },
  { id: 'storage', label: 'Storage', icon: Database },
  { id: 'credentials', label: 'Credentials', icon: KeyRound },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'license', label: 'License', icon: BadgeCheck },
  { id: 'system', label: 'System', icon: HeartPulse },
] as const

export type AdminSection = (typeof ADMIN_SECTIONS)[number]['id']

export function isAdminSection(id: string | undefined): id is AdminSection {
  return ADMIN_SECTIONS.some((s) => s.id === id)
}

export function adminSectionLabel(id: AdminSection): string {
  return ADMIN_SECTIONS.find((s) => s.id === id)?.label ?? id
}
