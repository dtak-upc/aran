/**
 * What the audit trail records, in words.
 *
 * Audit J7-F1: Activity was described as the governance log while recording five actions, so an
 * owner asking "who promoted v3?" or "who reset Joan's password?" read the absence of a line as
 * "nobody did". The Activity header now lists exactly what is recorded and says what is not.
 *
 * This list must equal the action identifiers `AuditService.java` writes — `auditActions.test.ts`
 * reads that file and fails when the two drift, the way `tourRegistry.test.ts` pins the tours to
 * the routes. It lives in `lib/` since C5: the Activity page, the dashboard's feed and the admin
 * area's Activity section all read it.
 */
export const RECORDED_ACTIONS: Record<string, string> = {
  'tenant.created': 'organization created',
  'tenant.member.added': 'member added',
  'tenant.member.reinstated': 'member reinstated',
  'tenant.member.removed': 'member removed',
  'tenant.member.role_changed': 'role changed',
  'tenant.member.password_reset': 'password reset',
  'token.created': 'API token created',
  'token.revoked': 'API token revoked',
  'project.created': 'project created',
  'project.member.added': 'project member added',
  'project.member.role_changed': 'project role changed',
  'project.member.removed': 'project member removed',
  'schema.promoted': 'schema promoted',
  'schema.rolled_back': 'schema rolled back',
  'worksheet.created': 'worksheet saved as new',
  'worksheet.saved': 'worksheet saved',
  'worksheet.deleted': 'worksheet deleted',
}

/**
 * Examples of what leaves no line yet — introduced as "everything else, including …", never as a
 * complete list, because it is not one (anything outside RECORDED_ACTIONS is unrecorded). Stated
 * rather than implied: a log that silently omits deletes reads as "nothing was deleted", and a
 * list of omissions that reads as complete makes "who created this product?" look answerable.
 */
export const NOT_YET_RECORDED = [
  'creating or deleting repositories, datasets, products and cubes',
  'accepting or rejecting alignments',
  'compiles',
  'dataset and product refreshes',
  'wrapper and constraint edits',
] as const

/** The label for an action, or the identifier itself for one this list does not know. */
export function actionLabel(action: string): string {
  return RECORDED_ACTIONS[action] ?? action
}

/**
 * What the Activity page's "kind" filter offers: each recorded action in exactly one group, so a
 * line can always be found by filtering to what it is about (`auditActions.test.ts` fails when an
 * action the server writes belongs to none). The server filters on the exact identifiers.
 */
export interface ActionCategory {
  id: string
  label: string
  actions: string[]
  /** Lines of this kind reach organization owners only, so a member filtering to it would read "0 events" as "nothing happened". */
  ownersOnly?: boolean
}

const CATEGORY_PREFIXES: ReadonlyArray<{ id: string; label: string; match: (action: string) => boolean; ownersOnly?: boolean }> = [
  { id: 'people', label: 'People and roles', match: (a) => a.startsWith('tenant.'), ownersOnly: true },
  { id: 'tokens', label: 'API tokens', match: (a) => a.startsWith('token.'), ownersOnly: true },
  { id: 'projects', label: 'Projects', match: (a) => a.startsWith('project.') },
  { id: 'schema', label: 'Schema versions', match: (a) => a.startsWith('schema.') },
  { id: 'worksheets', label: 'Worksheets', match: (a) => a.startsWith('worksheet.') },
]

export const ACTION_CATEGORIES: readonly ActionCategory[] = CATEGORY_PREFIXES.map((c) => ({
  id: c.id,
  label: c.label,
  actions: Object.keys(RECORDED_ACTIONS).filter(c.match),
  ...(c.ownersOnly ? { ownersOnly: true } : {}),
}))

export const CATEGORY_IDS = ACTION_CATEGORIES.map((c) => c.id)

/** The exact actions a category stands for; none for an unknown id (which filters nothing). */
export function actionsOfCategory(id: string): string[] {
  return ACTION_CATEGORIES.find((c) => c.id === id)?.actions ?? []
}
