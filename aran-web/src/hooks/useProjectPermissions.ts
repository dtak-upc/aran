import { createContext, useCallback, useContext } from 'react'
import { useAuthStore } from '@/stores/authStore'
import { useProjectsStore } from '@/stores/projectsStore'
import { projectPermissions, readOnlyProps, type ProjectPermissions } from '@/lib/projectAccess'

/**
 * What the caller may do in `projectId` (the project of the object on screen, or the active one),
 * from the project list the store already holds. Components ask this; none reads `myRole` itself.
 */
export function useProjectPermissions(projectId: string | null | undefined): ProjectPermissions {
  const myRole = useProjectsStore((s) => (projectId ? s.projects.find((p) => p.id === projectId)?.myRole : undefined))
  const isOrganizationOwner = useAuthStore((s) => s.activeTenant?.role === 'OWNER')
  return projectPermissions(myRole, isOrganizationOwner)
}

/** The same question for a list whose rows belong to several projects: one answer per project id. */
export function useProjectPermissionsOf(): (projectId: string | null | undefined) => ProjectPermissions {
  const projects = useProjectsStore((s) => s.projects)
  const isOrganizationOwner = useAuthStore((s) => s.activeTenant?.role === 'OWNER')
  return useCallback(
    (projectId) => projectPermissions(projectId ? projects.find((p) => p.id === projectId)?.myRole : undefined, isOrganizationOwner),
    [projects, isOrganizationOwner],
  )
}

/**
 * A page about one project (the alignments stage) hands its read-only reason and the id of the
 * note that says it to every panel under it, instead of threading a prop through each.
 */
export const ReadOnlyContext = createContext<{ reason: string | null; noteId: string }>({ reason: null, noteId: '' })

/** The attributes a changing control under a {@link ReadOnlyContext} takes, and the reason itself. */
export function useReadOnly(): { reason: string | null; props: ReturnType<typeof readOnlyProps> } {
  const { reason, noteId } = useContext(ReadOnlyContext)
  return { reason, props: readOnlyProps(reason, noteId) }
}
