import { describe, expect, it } from 'vitest'
import type { ActivityLine } from '@/services/types'
import {
  FORMER_MEMBER, NO_FILTER, actorOf, describeActivity, filterKey, isFiltered, matchingText, queryOf,
  sentenceOf, type DescribeContext,
} from './activity'

/**
 * Audit lines as sentences (UI audit J7-F9, J7-F10): "tenant.member.added · Alice Owner · tenant"
 * could not say who was added. Each sentence is a promise an owner reads when asking "who changed
 * this?", so each is pinned — with the names the server could not resolve said in words.
 */

const line = (over: Partial<ActivityLine>): ActivityLine => ({
  id: 'e1', ts: '2026-09-30T14:02:11Z', actorId: 'u-alice', actorName: 'Alice Owner', action: 'project.created',
  targetType: 'project', targetId: 'p1', targetLabel: 'papers', subjectUserId: null, subjectName: null,
  projectId: 'p1', projectName: 'papers', detail: {}, ...over,
})

const owner = { canAdminister: true }
const member = { canAdminister: false }

describe('sentences', () => {
  it.each<[string, Partial<ActivityLine>, string]>([
    ['an organization is created', { action: 'tenant.created', targetType: 'tenant', projectId: null, projectName: null, detail: { name: 'UPC' } },
      'Alice Owner created the organization UPC'],
    ['a member is added', { action: 'tenant.member.added', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { role: 'MEMBER' } },
      'Alice Owner added Bo Member to the organization as a member'],
    ['an owner is added', { action: 'tenant.member.added', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { role: 'OWNER' } },
      'Alice Owner added Bo Member to the organization as an owner'],
    ['a member is reinstated', { action: 'tenant.member.reinstated', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { role: 'MEMBER' } },
      'Alice Owner reinstated Bo Member as a member'],
    ['a role changes', { action: 'tenant.member.role_changed', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { from: 'MEMBER', to: 'OWNER' } },
      'Alice Owner changed Bo Member’s role from member to owner'],
    ['a password is reset', { action: 'tenant.member.password_reset', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member' },
      'Alice Owner reset Bo Member’s password'],
    ['a token is created', { action: 'token.created', targetType: 'token', targetLabel: 'notebook', projectId: null, projectName: null,
      detail: { scope: 'READ' } },
      'Alice Owner created the API token notebook (read scope)'],
    ['a project is created', { action: 'project.created' }, 'Alice Owner created the project papers'],
    ['a person joins a project', { action: 'project.member.added', subjectUserId: 'u-bo', subjectName: 'Bo Member' },
      'Alice Owner added Bo Member to the project papers'],
    ['a person joins a project with a role', { action: 'project.member.added', subjectUserId: 'u-bo', subjectName: 'Bo Member',
      detail: { role: 'EDITOR' } },
      'Alice Owner added Bo Member to the project papers as an editor'],
    ['a project role changes', { action: 'project.member.role_changed', subjectUserId: 'u-bo', subjectName: 'Bo Member',
      detail: { from: 'VIEWER', to: 'ADMIN' } },
      'Alice Owner changed Bo Member’s role in the project papers from viewer to admin'],
    ['a person leaves a project', { action: 'project.member.removed', subjectUserId: 'u-bo', subjectName: 'Bo Member' },
      'Alice Owner removed Bo Member from the project papers'],
    ['a schema is promoted in a project', { action: 'schema.promoted', targetType: 'schema_version', targetLabel: 'v3' },
      'Alice Owner promoted schema version v3 in the project papers'],
    ['a schema is promoted from Schema versions', { action: 'schema.promoted', targetType: 'schema_version', targetLabel: 'v4',
      projectId: null, projectName: null },
      'Alice Owner promoted schema version v4'],
    ['a schema is rolled back', { action: 'schema.rolled_back', targetType: 'schema_version', targetLabel: 'v5', projectId: null, projectName: null },
      'Alice Owner rolled the schema back — it is now version v5'],
    ['a worksheet is created', { action: 'worksheet.created', targetType: 'worksheet', targetId: 'w1', targetLabel: 'Monthly papers' },
      'Alice Owner saved the worksheet “Monthly papers” as new in the project papers'],
    ['a worksheet is saved', { action: 'worksheet.saved', targetType: 'worksheet', targetId: 'w1', targetLabel: 'Monthly papers',
      detail: { version: '4' } },
      'Alice Owner saved the worksheet “Monthly papers” (version 4) in the project papers'],
    ['a worksheet is deleted', { action: 'worksheet.deleted', targetType: 'worksheet', targetId: 'w1', targetLabel: 'Monthly papers' },
      'Alice Owner deleted the worksheet “Monthly papers” in the project papers'],
  ])('%s', (_name, over, expected) => {
    expect(sentenceOf(line(over), owner)).toBe(expected)
  })

  it('a removal says what it took away: tokens revoked, project access, projects handed over', () => {
    const removal = line({
      action: 'tenant.member.removed', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member',
      detail: { tokensRevoked: '2', projectAccessRemoved: '1', projectsHandedOver: '3' },
    })
    expect(sentenceOf(removal, owner)).toBe(
      'Alice Owner removed Bo Member from the organization — revoked 2 API tokens, '
      + 'took away access to 1 project, handed over 3 projects only they administered',
    )
    const plain = line({ ...removal, detail: { tokensRevoked: '0', projectAccessRemoved: '0', projectsHandedOver: '0' } })
    expect(sentenceOf(plain, owner)).toBe('Alice Owner removed Bo Member from the organization')
  })

  it('someone removing themselves left; an owner revoking a colleague’s token names the colleague', () => {
    const left = line({ action: 'tenant.member.removed', targetType: 'tenant', projectId: null, projectName: null,
      actorId: 'u-bo', actorName: 'Bo Member', subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: {} })
    expect(sentenceOf(left, owner)).toBe('Bo Member left the organization')

    const own = line({ action: 'token.revoked', targetType: 'token', targetLabel: 'ci', projectId: null, projectName: null,
      actorId: 'u-bo', actorName: 'Bo Member', subjectUserId: 'u-bo', subjectName: 'Bo Member' })
    expect(sentenceOf(own, owner)).toBe('Bo Member revoked their own API token ci')
    const theirs = line({ action: 'token.revoked', targetType: 'token', targetLabel: 'ci', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member' })
    expect(sentenceOf(theirs, owner)).toBe('Alice Owner revoked the API token ci of Bo Member')
  })

  it('a handover when the only admin leaves says why it happened', () => {
    const handover = line({ action: 'project.member.added', subjectUserId: 'u-owner2', subjectName: 'Olga Owner',
      detail: { handedOverFrom: 'u-bo', role: 'ADMIN' } })
    expect(sentenceOf(handover, owner)).toBe(
      'Alice Owner handed the project papers over to Olga Owner as its admin — its only admin was leaving the organization',
    )
  })

  it('a possessive of a name ending in s takes only the apostrophe', () => {
    const l = line({ action: 'tenant.member.password_reset', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-j', subjectName: 'Charles' })
    expect(sentenceOf(l, owner)).toBe('Alice Owner reset Charles’ password')
  })
})

describe('what a name the server could not resolve says', () => {
  it('a gone actor is a former member, a system line is Aran — never an id', () => {
    expect(actorOf(line({ actorName: null }))).toBe(FORMER_MEMBER)
    expect(actorOf(line({ actorId: null, actorName: null }))).toBe('Aran')
  })

  it('a gone subject and a gone project are said in words', () => {
    const l = line({ action: 'project.member.removed', subjectName: null, subjectUserId: 'u-gone', projectName: null })
    expect(sentenceOf(l, owner)).toBe('Alice Owner removed a former member from the project a project that no longer exists')
    expect(sentenceOf(l, owner)).not.toContain('u-gone')
  })

  it('an action this build does not know is said as it is, not given a meaning', () => {
    expect(sentenceOf(line({ action: 'dataset.deleted', targetLabel: 'acm.csv' }), owner))
      .toBe('Alice Owner dataset.deleted — acm.csv')
  })
})

describe('links', () => {
  const linksOf = (l: ActivityLine, ctx: DescribeContext = owner) =>
    describeActivity(l, ctx).segments.filter((s) => s.to).map((s) => [s.text, s.to])

  it('a project name opens the project; a schema version opens Schema versions; a worksheet opens in the workbench', () => {
    expect(linksOf(line({}))).toEqual([['papers', '/projects?project=p1']])
    expect(linksOf(line({ action: 'schema.promoted', targetType: 'schema_version', targetLabel: 'v3' })))
      .toEqual([['v3', '/versions'], ['papers', '/projects?project=p1']])
    expect(linksOf(line({ action: 'worksheet.saved', targetType: 'worksheet', targetId: 'w1', targetLabel: 'Monthly', detail: { version: '2' } })))
      .toEqual([['“Monthly”', '/oql?worksheet=w1&project=p1'], ['papers', '/projects?project=p1']])
  })

  it('administration pages are linked only for an owner — a member would land on a refusal', () => {
    const added = line({ action: 'tenant.member.added', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { role: 'MEMBER' } })
    expect(linksOf(added, owner)).toEqual([['Bo Member', '/admin/users']])
    expect(linksOf(added, member)).toEqual([])
  })

  it('a deleted project is not a link to nowhere', () => {
    expect(linksOf(line({ projectName: null }))).toEqual([])
  })

  it('a project the reader\'s project list does not hold is named but not linked, nor are its worksheets (review of C5)', () => {
    // The server names a deleted project from the line that created it, so its id and name are both set.
    const known = { ...owner, openableProjectIds: new Set(['p2']) }
    expect(linksOf(line({}), known)).toEqual([])
    expect(sentenceOf(line({}), known)).toBe('Alice Owner created the project papers')
    expect(linksOf(line({ action: 'worksheet.saved', targetType: 'worksheet', targetId: 'w1', targetLabel: 'Monthly', detail: { version: '2' } }), known))
      .toEqual([])
    // Still linked when the list holds it.
    expect(linksOf(line({}), { ...owner, openableProjectIds: new Set(['p1']) })).toEqual([['papers', '/projects?project=p1']])
  })
})

describe('filters', () => {
  it('a kind becomes its exact actions; people, project and actor go as ids', () => {
    expect(queryOf({ ...NO_FILTER, category: 'tokens', actorId: 'u-bo', projectId: 'p1' }))
      .toEqual({ actions: ['token.created', 'token.revoked'], actorId: 'u-bo', projectId: 'p1' })
    expect(queryOf(NO_FILTER)).toEqual({})
  })

  it('the date range is in the reader’s own days: from starts its day, to includes all of its day', () => {
    const q = queryOf({ ...NO_FILTER, from: '2026-09-30', to: '2026-09-30' })
    expect(q.from).toBe(new Date(2026, 8, 30).toISOString())
    expect(q.to).toBe(new Date(2026, 8, 31).toISOString())
    expect(new Date(q.to!).getTime() - new Date(q.from!).getTime()).toBeGreaterThanOrEqual(23 * 3600_000)
  })

  it('a date that is not one filters nothing, rather than guessing', () => {
    expect(queryOf({ ...NO_FILTER, from: 'yesterday', to: '2026-13-45x' })).toEqual({})
  })

  it('knows when anything is filtered, and gives each filter its own cache key', () => {
    expect(isFiltered(NO_FILTER)).toBe(false)
    expect(isFiltered({ ...NO_FILTER, from: '2026-09-01' })).toBe(true)
    expect(filterKey({ ...NO_FILTER, category: 'people' })).not.toEqual(filterKey(NO_FILTER))
  })
})

describe('the search box', () => {
  const lines = [
    line({ id: 'a', action: 'tenant.member.added', targetType: 'tenant', projectId: null, projectName: null,
      subjectUserId: 'u-bo', subjectName: 'Bo Member', detail: { role: 'MEMBER' } }),
    line({ id: 'b' }),
  ]

  it('finds a line by the words it shows, a name or an action', () => {
    expect(matchingText(lines, 'bo member', owner).map((l) => l.id)).toEqual(['a'])
    expect(matchingText(lines, 'project.created', owner).map((l) => l.id)).toEqual(['b'])
    expect(matchingText(lines, '  ', owner)).toHaveLength(2)
    expect(matchingText(lines, 'zzz', owner)).toEqual([])
  })
})
