import type { Project } from '@/services/types'

/**
 * What the caller may do in one project, read off the project payload's `myRole` — the one place
 * the client answers "may this person change this project". The server decides every request
 * (`ProjectAccess`); this only mirrors its answer so a page can disable what would be refused
 * and say why, instead of letting a viewer fill a form that ends in a 403.
 *
 * | myRole            | change | manage members |
 * |-------------------|--------|----------------|
 * | VIEWER            | no     | only as an organization owner |
 * | EDITOR            | yes    | only as an organization owner |
 * | ADMIN             | yes    | yes            |
 * | OWNER_NOT_MEMBER  | no     | yes            |
 *
 * An organization owner manages every project's members whatever their own role in it, so an owner
 * who is a viewer member is told to give themselves the editor role, not to ask an admin.
 */
export interface ProjectPermissions {
  canChange: boolean
  canManageMembers: boolean
  /** The one sentence a page shows beside the controls it disables; null when nothing is disabled. */
  readOnlyReason: string | null
}

export const VIEWER_REASON = 'You are a viewer of this project. Ask one of its admins for the editor role.'
export const OWNER_OUTSIDE_REASON = 'Add yourself as an editor in Members to change this project.'

/**
 * A role this client does not know yet — the project list not loaded, or the project not in it —
 * disables nothing: the server is the authority, and disabling every button on a page while the
 * list loads would flash a read-only page at every editor.
 */
const UNKNOWN: ProjectPermissions = { canChange: true, canManageMembers: false, readOnlyReason: null }

export function projectPermissions(
  myRole: Project['myRole'] | null | undefined,
  isOrganizationOwner: boolean,
): ProjectPermissions {
  if (!myRole) return { ...UNKNOWN, canManageMembers: isOrganizationOwner }
  const canChange = myRole === 'EDITOR' || myRole === 'ADMIN'
  const canManageMembers = isOrganizationOwner || myRole === 'ADMIN' || myRole === 'OWNER_NOT_MEMBER'
  let readOnlyReason: string | null = null
  if (!canChange) readOnlyReason = canManageMembers ? OWNER_OUTSIDE_REASON : VIEWER_REASON
  return { canChange, canManageMembers, readOnlyReason }
}

/**
 * A project as a project chooser names it. Editors and admins see the bare name — the e2e suite
 * selects projects by it — and a project the caller only reads says so, so choosing it is not a
 * surprise.
 */
export function projectChoiceLabel(
  project: Pick<Project, 'id' | 'name' | 'handle' | 'myRole'>,
  among: ReadonlyArray<Pick<Project, 'id' | 'name'>> = [],
): string {
  const name = projectShownName(project, among)
  if (project.myRole === 'VIEWER') return `${name} (viewer)`
  if (project.myRole === 'OWNER_NOT_MEMBER') return `${name} (not a member)`
  return name
}

/**
 * A project's name as a list of projects shows it: the name, with the handle beside it when
 * another project of `among` has the same name. Two projects may share a name (it is a label,
 * and an organization owner reads every member's projects), and the handle is the one name that
 * tells them apart and that JDBC, Iceberg and the SDK use. Compared without case or outer
 * spaces, since "Sales" and "sales" are as easy to confuse.
 */
export function projectShownName(
  project: Pick<Project, 'id' | 'name' | 'handle'>,
  among: ReadonlyArray<Pick<Project, 'id' | 'name'>>,
): string {
  const shared = projectNameInUse(project.name, among, project.id)
  return shared && project.handle ? `${project.name} · ${project.handle}` : project.name
}

/** Whether a project of `among`, other than `exceptId`, has this name. Names are compared without
 *  case or outer spaces, as a reader would. The server refuses no name: this only says what the
 *  person can already see. */
export function projectNameInUse(
  name: string,
  among: ReadonlyArray<Pick<Project, 'id' | 'name'>>,
  exceptId?: string,
): boolean {
  // A list entry with no name (an answer this client does not know) is nobody's namesake.
  const key = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
  return key(name) !== '' && among.some((other) => other.id !== exceptId && key(other.name) === key(name))
}

/** Each project's id with the name a list shows for it ({@link projectShownName}). Every page
 *  that names the project of a row, a crumb or a note reads the name from here, with the full
 *  list of the person's projects: a filtered list would hide the namesake and drop the handle. */
export function projectShownNames(
  projects: ReadonlyArray<Pick<Project, 'id' | 'name' | 'handle'>>,
): Record<string, string> {
  return Object.fromEntries(projects.map((p) => [p.id, projectShownName(p, projects)]))
}

/** How the project list and the switcher name the caller's standing in a project. */
export function myRoleLabel(myRole: Project['myRole'] | null | undefined): string | null {
  switch (myRole) {
    case 'VIEWER': return 'Viewer'
    case 'EDITOR': return 'Editor'
    case 'ADMIN': return 'Admin'
    case 'OWNER_NOT_MEMBER': return 'Not a member'
    default: return null
  }
}

/**
 * What a control that changes the project takes when the caller may not: disabled, the reason on
 * hover, and the note named as its description. Empty when the caller may change, so it can be
 * spread on any control; a control with reasons of its own ORs `disabled` itself.
 */
export function readOnlyProps(reason: string | null, noteId: string): {
  disabled?: boolean
  title?: string
  'aria-describedby'?: string
} {
  if (!reason) return {}
  return { disabled: true, title: reason, 'aria-describedby': noteId }
}

/** The id of a list's note for one project, which that project's rows' disabled controls name. */
export function readOnlyNoteId(prefix: string, projectId: string): string {
  return `${prefix}-read-only-${projectId}`
}

/** The products page's note, which its list's and its cubes' disabled controls name. */
export const PRODUCTS_READ_ONLY_NOTE = 'products-read-only'
