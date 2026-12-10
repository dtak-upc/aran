import type { ActivityLine, ActivityQuery } from '@/services/types'
import { actionLabel, actionsOfCategory } from '@/lib/auditActions'
import { worksheetPath } from '@/lib/workbenchStorage'
import { projectPath } from '@/lib/objectPaths'
import { plural } from '@/lib/format'

/**
 * Audit lines as sentences, and the Activity page's filters as the request they mean (UI audit
 * J7-F9, J7-F10, J1-F11).
 *
 * The log stores ids and a few facts; the server resolves the names it can (`ActivityLine`). What
 * is left here is wording: "Alice Owner added Bo Member to the organization as a member" instead of
 * `tenant.member.added · Alice Owner · tenant`. Pure, so every sentence is pinned by a test — they
 * are the promises an owner reads when asking "who changed this?".
 *
 * A name the server could not resolve (the person or project was deleted) is said in words, never
 * printed as an id: "a former member", "a project that no longer exists".
 */

/** One run of a sentence: plain text, a name to emphasise, or a name that links somewhere. */
export interface Segment {
  text: string
  strong?: boolean
  /** An in-app route; absent for text and for a name with no page. */
  to?: string
}

export interface DescribedActivity {
  /** What the actor did, after their name. */
  segments: Segment[]
}

export interface DescribeContext {
  /** Whether the reader is an owner: only then are the administration pages a link's destination. */
  canAdminister: boolean
  /**
   * The projects the reader can open, once their project list is read. A project outside it — one
   * deleted since, which the server still names from the line that created it — is named but not
   * linked, and neither are its worksheets (review of C5). Absent while the list is unread.
   */
  openableProjectIds?: ReadonlySet<string>
}

export const FORMER_MEMBER = 'a former member'
const SYSTEM = 'Aran'
const GONE_PROJECT = 'a project that no longer exists'

/** Who did it, in words. */
export function actorOf(line: ActivityLine): string {
  if (line.actorId === null) return SYSTEM
  return line.actorName ?? FORMER_MEMBER
}

const text = (t: string): Segment => ({ text: t })
const strong = (t: string, to?: string): Segment => ({ text: t, strong: true, ...(to ? { to } : {}) })

const roleWord = (role: string | undefined): string => {
  switch (role) {
    case 'OWNER': return 'an owner'
    case 'ADMIN': return 'an admin'
    case 'EDITOR': return 'an editor'
    case 'VIEWER': return 'a viewer'
    default: return 'a member'
  }
}
const roleName = (role: string | undefined): string => (role === 'OWNER' ? 'owner' : role === 'MEMBER' ? 'member' : (role ?? 'unknown').toLowerCase())
const count = (line: ActivityLine, key: string): number => {
  const n = Number(line.detail[key])
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** "Bo Member’s" — the possessive of a name the sentence already has. */
const possessive = (name: string): string => (name.endsWith('s') ? `${name}’` : `${name}’s`)

export function describeActivity(line: ActivityLine, ctx: DescribeContext): DescribedActivity {
  const subject = line.subjectName ?? FORMER_MEMBER
  const adminTo = (path: string): string | undefined => (ctx.canAdminister ? path : undefined)
  const openable = !!line.projectId && (!ctx.openableProjectIds || ctx.openableProjectIds.has(line.projectId))
  const project = (): Segment => line.projectId && line.projectName && openable
    ? strong(line.projectName, projectPath(line.projectId))
    : strong(line.projectName ?? GONE_PROJECT)
  const inProject = (): Segment[] => (line.projectId || line.projectName ? [text(' in the project '), project()] : [])
  const title = (): string => `“${line.targetLabel ?? line.detail.title ?? 'untitled'}”`
  const version = (): string => (line.targetLabel ?? (line.detail.version ? `v${line.detail.version}` : 'a schema version'))

  let segments: Segment[]
  switch (line.action) {
    case 'tenant.created':
      segments = [text('created the organization '), strong(line.detail.name ?? 'this organization')]
      break
    case 'tenant.member.added':
      segments = [text('added '), strong(subject, adminTo('/admin/users')), text(` to the organization as ${roleWord(line.detail.role)}`)]
      break
    case 'tenant.member.reinstated':
      segments = [text('reinstated '), strong(subject, adminTo('/admin/users')), text(` as ${roleWord(line.detail.role)}`)]
      break
    case 'tenant.member.removed': {
      const tokens = count(line, 'tokensRevoked')
      const access = count(line, 'projectAccessRemoved')
      const handed = count(line, 'projectsHandedOver')
      const left = line.actorId !== null && line.actorId === line.subjectUserId
      const effects = [
        tokens > 0 ? `revoked ${plural(tokens, 'API token', 'API tokens')}` : null,
        access > 0 ? `took away access to ${plural(access, 'project', 'projects')}` : null,
        handed > 0 ? `handed over ${plural(handed, 'project', 'projects')} only they administered` : null,
      ].filter((e): e is string => e !== null)
      segments = [
        ...(left ? [text('left the organization')] : [text('removed '), strong(subject), text(' from the organization')]),
        ...(effects.length > 0 ? [text(` — ${effects.join(', ')}`)] : []),
      ]
      break
    }
    case 'tenant.member.role_changed':
      segments = [
        text('changed '), strong(possessive(subject), adminTo('/admin/users')),
        text(` role from ${roleName(line.detail.from)} to ${roleName(line.detail.to)}`),
      ]
      break
    case 'tenant.member.password_reset':
      segments = [text('reset '), strong(possessive(subject), adminTo('/admin/users')), text(' password')]
      break
    case 'token.created':
      segments = [
        text('created the API token '), strong(line.targetLabel ?? 'unnamed', adminTo('/admin/credentials')),
        ...(line.detail.scope ? [text(` (${line.detail.scope.toLowerCase()} scope)`)] : []),
      ]
      break
    case 'token.revoked': {
      const own = line.actorId !== null && line.actorId === line.subjectUserId
      segments = own
        ? [text('revoked their own API token '), strong(line.targetLabel ?? 'unnamed', adminTo('/admin/credentials'))]
        : [text('revoked the API token '), strong(line.targetLabel ?? 'unnamed', adminTo('/admin/credentials')), text(' of '), strong(subject)]
      break
    }
    case 'project.created':
      segments = [text('created the project '), project()]
      break
    case 'project.member.added':
      segments = line.detail.handedOverFrom
        ? [text('handed the project '), project(), text(' over to '), strong(subject), text(' as its admin — its only admin was leaving the organization')]
        : [text('added '), strong(subject), text(' to the project '), project(),
            ...(line.detail.role ? [text(` as ${roleWord(line.detail.role)}`)] : [])]
      break
    case 'project.member.role_changed':
      segments = [
        text('changed '), strong(possessive(subject)), text(' role in the project '), project(),
        text(` from ${roleName(line.detail.from)} to ${roleName(line.detail.to)}`),
      ]
      break
    case 'project.member.removed':
      segments = [text('removed '), strong(subject), text(' from the project '), project()]
      break
    case 'schema.promoted':
      segments = [text('promoted schema version '), strong(version(), '/versions'), ...inProject()]
      break
    case 'schema.rolled_back':
      segments = [text('rolled the schema back — it is now version '), strong(version(), '/versions')]
      break
    case 'worksheet.created':
      segments = [text('saved the worksheet '), worksheet(line, title(), openable), text(' as new'), ...inProject()]
      break
    case 'worksheet.saved':
      segments = [
        text('saved the worksheet '), worksheet(line, title(), openable),
        ...(line.detail.version ? [text(` (version ${line.detail.version})`)] : []), ...inProject(),
      ]
      break
    case 'worksheet.deleted':
      segments = [text('deleted the worksheet '), strong(title()), ...inProject()]
      break
    default:
      // An action this list does not know is said as it is, never given a meaning (see actionLabel).
      segments = [text(`${actionLabel(line.action)}${line.targetLabel ? ` — ${line.targetLabel}` : ''}`)]
  }
  return { segments }
}

function worksheet(line: ActivityLine, label: string, openable: boolean): Segment {
  return openable && line.projectId && line.targetId ? strong(label, worksheetPath(line.projectId, line.targetId)) : strong(label)
}

/** A sentence as plain text — for a screen-reader label, a CSV cell or a test. */
export function sentenceOf(line: ActivityLine, ctx: DescribeContext = { canAdminister: false }): string {
  return `${actorOf(line)} ${describeActivity(line, ctx).segments.map((s) => s.text).join('')}`
}

// ── Filters ─────────────────────────────────────────────────────────────────

/** The Activity page's filters, as the address holds them. Dates are local `yyyy-mm-dd`. */
export interface ActivityFilter {
  /** An `ACTION_CATEGORIES` id, or '' for any. */
  category: string
  actorId: string
  projectId: string
  from: string
  to: string
}

export const NO_FILTER: ActivityFilter = { category: '', actorId: '', projectId: '', from: '', to: '' }

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** A local calendar day as the instant it begins, or null for anything that is not one. */
function startOfLocalDay(day: string, plusDays = 0): string | null {
  const m = DAY.exec(day)
  if (!m) return null
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plusDays)
  return Number.isNaN(start.getTime()) ? null : start.toISOString()
}

/**
 * The server request a filter means. The date range is in the reader's own days: "from" is the
 * start of that day, and "to" includes the whole of its day (the server's bound is exclusive, so it
 * is the start of the next). An unreadable date filters nothing rather than guessing.
 */
export function queryOf(filter: ActivityFilter): ActivityQuery {
  const query: ActivityQuery = {}
  const actions = actionsOfCategory(filter.category)
  if (actions.length > 0) query.actions = actions
  if (filter.actorId) query.actorId = filter.actorId
  if (filter.projectId) query.projectId = filter.projectId
  const from = startOfLocalDay(filter.from)
  if (from) query.from = from
  const to = startOfLocalDay(filter.to, 1)
  if (to) query.to = to
  return query
}

export function isFiltered(filter: ActivityFilter): boolean {
  return Object.values(filter).some((v) => v !== '')
}

/** A stable cache key for a filter. */
export function filterKey(filter: ActivityFilter): string[] {
  return [filter.category, filter.actorId, filter.projectId, filter.from, filter.to]
}

/**
 * The loaded lines whose words contain `text` — the page's search box. Searching what is on the
 * page, not the log: the page says so beside the count, since a search that quietly stops at the
 * loaded page would read as "nothing else matches".
 */
export function matchingText(lines: readonly ActivityLine[], search: string, ctx: DescribeContext): ActivityLine[] {
  const q = search.trim().toLowerCase()
  if (!q) return [...lines]
  return lines.filter((l) => `${sentenceOf(l, ctx)} ${l.action} ${l.projectName ?? ''}`.toLowerCase().includes(q))
}
