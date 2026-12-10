import type { ProjectMember, ProjectRole, TenantMember } from '@/services/types'

/**
 * Who can see a project, and with which role, as the Members section lists them (audit J1-F4).
 *
 * `GET /projects/{id}/members` answers ids and roles only; names come from the organization's member list.
 * A project member missing from it is someone who has since left the organization — shown by a
 * shortened id rather than dropped, because "who can see this" must not quietly under-count.
 *
 * When the organization's list could not be read at all (`tenantMembers` null), nobody is "missing"
 * from it: every line is an id with `known: null`, never the claim that they left.
 */
export interface ProjectMemberLine {
  userId: string
  name: string
  email: string | null
  isSelf: boolean
  role: ProjectRole
  /**
   * False when the user is no longer in the organization's member list; null when that list could
   * not be read, so whether they are is unknown.
   */
  known: boolean | null
  /** An owner of the organization, who reads the project and manages its members as a member or not. */
  orgOwner: boolean
}

export function memberLines(
  projectMembers: readonly ProjectMember[],
  tenantMembers: readonly TenantMember[] | null,
  meId: string | null,
): ProjectMemberLine[] {
  const byId = new Map((tenantMembers ?? []).map((m) => [m.userId, m]))
  return projectMembers
    .map((pm) => {
      const m = byId.get(pm.userId)
      return {
        userId: pm.userId,
        name: m ? m.displayName : `${pm.userId.slice(0, 8)}…`,
        email: m ? m.email : null,
        isSelf: pm.userId === meId,
        role: pm.role,
        known: tenantMembers === null ? null : m !== undefined,
        orgOwner: m?.role === 'OWNER',
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

/** Organization members who cannot see the project yet — who "Add" can offer. */
export function addCandidates(
  tenantMembers: readonly TenantMember[],
  projectMembers: readonly ProjectMember[],
): TenantMember[] {
  const inProject = new Set(projectMembers.map((pm) => pm.userId))
  return tenantMembers
    .filter((m) => !inProject.has(m.userId))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }))
}

/**
 * Remove a project member, then do what follows from who it was: reload the list for someone
 * else, or hand back to the host when you removed yourself — the list is no longer yours to read,
 * and a panel left open on it offers controls that would all 404.
 */
export async function removeThenFollowUp(
  line: ProjectMemberLine,
  deps: { remove: (userId: string) => Promise<void>; reload: () => Promise<void>; onSelfRemoved?: () => void },
): Promise<void> {
  await deps.remove(line.userId)
  if (line.isSelf) {
    deps.onSelfRemoved?.()
    return
  }
  await deps.reload()
}

/** What each role lets a member do, in the words the Members section uses. */
export const PROJECT_ROLES: readonly { role: ProjectRole; label: string; means: string }[] = [
  { role: 'VIEWER', label: 'Viewer', means: 'reads the project' },
  { role: 'EDITOR', label: 'Editor', means: 'also changes what is in it' },
  { role: 'ADMIN', label: 'Admin', means: 'also manages its members' },
]

export function roleLabel(role: ProjectRole): string {
  return PROJECT_ROLES.find((r) => r.role === role)?.label ?? role
}

/**
 * The line is the project's only admin. The server refuses to remove or demote it (409), so the
 * section says why before anyone tries.
 */
export function isLastAdmin(line: ProjectMemberLine, lines: readonly ProjectMemberLine[]): boolean {
  return line.role === 'ADMIN' && lines.filter((l) => l.role === 'ADMIN').length <= 1
}

/**
 * What removing a member does, for the confirmation. An organization owner keeps reading every
 * project and managing its members, so the dialog must not tell an admin the owner loses sight of it.
 */
export function removeConsequences(line: ProjectMemberLine): string[] {
  let first: string
  if (line.orgOwner) {
    first = line.isSelf
      ? 'You are an organization owner: you still see this project and manage its members, but can no longer change what is in it.'
      : `${line.name} is an organization owner: they still see this project and manage its members, but can no longer change what is in it.`
  } else {
    first = line.isSelf
      ? 'You stop seeing this project and everything in it as soon as you confirm.'
      : `${line.name} stops seeing this project and everything in it immediately.`
  }
  return [
    first,
    'Its datasets, alignments and products are kept; nothing in the project is deleted.',
    `A project admin or an organization owner can add ${line.isSelf ? 'you' : 'them'} back at any time.`,
    'The change is recorded in Activity.',
  ]
}

const RANK: Record<ProjectRole, number> = { VIEWER: 0, EDITOR: 1, ADMIN: 2 }

function withArticle(role: ProjectRole): string {
  const label = roleLabel(role).toLowerCase()
  return /^[aeiou]/.test(label) ? `an ${label}` : `a ${label}`
}

/**
 * The confirmation a role change needs, or null when one gesture is enough. The role select
 * commits on change, and a focused select commits on an arrow key, so the two changes that cannot
 * be taken back by the person who made them ask first: making someone an admin (who can then remove
 * you) and lowering your own role.
 */
export function roleChangeConfirmation(
  line: ProjectMemberLine, role: ProjectRole, projectName: string,
): { title: string; consequences: string[]; confirmLabel: string } | null {
  if (line.isSelf && RANK[role] < RANK[line.role]) {
    const consequences: string[] = []
    if (line.role === 'ADMIN' && !line.orgOwner) consequences.push('You can no longer manage its members.')
    if (role === 'VIEWER') consequences.push('You can no longer change what is in it.')
    consequences.push('A project admin or an organization owner can give the role back.')
    return { title: `Make yourself ${withArticle(role)} of ${projectName}?`, consequences, confirmLabel: `Make me ${withArticle(role)}` }
  }
  if (!line.isSelf && role === 'ADMIN' && line.role !== 'ADMIN') {
    return {
      title: `Make ${line.name} an admin of ${projectName}?`,
      consequences: [
        'They can add and remove members, including you, and change their roles.',
        'They can change what is in the project.',
      ],
      confirmLabel: 'Make admin',
    }
  }
  return null
}

/** The status line after a role change, so a change made with one gesture leaves a trace. */
export function roleChangedMessage(line: ProjectMemberLine, role: ProjectRole, projectName: string): string {
  return line.isSelf
    ? `You are now ${withArticle(role)} of ${projectName}.`
    : `${line.name} is now ${withArticle(role)} of ${projectName}.`
}

/** Why the last admin's controls are disabled, said once under the list rather than only on hover. */
export function lastAdminNote(lines: readonly ProjectMemberLine[]): string | null {
  const last = lines.find((l) => isLastAdmin(l, lines))
  if (!last) return null
  return last.isSelf
    ? 'You are the only admin: make another member an admin before you change your role or leave.'
    : `${last.name} is the only admin: make another member an admin before you change their role or remove them.`
}

