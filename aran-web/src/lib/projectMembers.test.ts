import { describe, expect, it } from 'vitest'
import {
  addCandidates, isLastAdmin, lastAdminNote, memberLines, removeConsequences, roleChangeConfirmation, roleChangedMessage,
  type ProjectMemberLine,
} from './projectMembers'
import type { ProjectMember, TenantMember } from '@/services/types'

const tenant: TenantMember[] = [
  { userId: 'u-sergi', email: 'sergi@upc.edu', displayName: 'Sergi', role: 'OWNER', joinedAt: '' },
  { userId: 'u-ana', email: 'ana@upc.edu', displayName: 'ana', role: 'MEMBER', joinedAt: '' },
  { userId: 'u-marta', email: 'marta@upc.edu', displayName: 'Marta', role: 'MEMBER', joinedAt: '' },
]
const pm = (userId: string, role: ProjectMember['role'] = 'EDITOR'): ProjectMember => ({ userId, addedAt: '', role })

describe('memberLines', () => {
  it('names members from the organization list, sorted case-insensitively, marking you', () => {
    const lines = memberLines([pm('u-sergi'), pm('u-ana')], tenant, 'u-sergi')
    expect(lines.map((l) => l.name)).toEqual(['ana', 'Sergi'])
    expect(lines.find((l) => l.userId === 'u-sergi')?.isSelf).toBe(true)
  })

  it('keeps a member who left the organization, by a short id, rather than under-counting', () => {
    const lines = memberLines([pm('0123456789abcdef')], tenant, null)
    expect(lines).toHaveLength(1)
    expect(lines[0].name).toBe('01234567…')
    expect(lines[0].known).toBe(false)
  })
})

describe('memberLines when the organization list could not be read', () => {
  it('says nothing about anyone having left — it cannot know', () => {
    // Review of J1-F4: a failed read was swallowed into [], and every member was labelled "no
    // longer in the organization" — a false fact rendered from an error.
    const lines = memberLines([pm('u-sergi'), pm('u-ana')], null, 'u-sergi')
    expect(lines.every((l) => l.known === null)).toBe(true)
  })
})

describe('addCandidates', () => {
  it('offers only organization members who cannot see the project yet', () => {
    expect(addCandidates(tenant, [pm('u-sergi')]).map((m) => m.userId)).toEqual(['u-ana', 'u-marta'])
  })
})

describe('roles', () => {
  it('each line carries its member role', () => {
    const lines = memberLines([pm('u-sergi', 'ADMIN'), pm('u-ana', 'VIEWER')], tenant, null)
    expect(lines.map((l) => [l.userId, l.role])).toEqual([['u-ana', 'VIEWER'], ['u-sergi', 'ADMIN']])
  })

  it('the only admin is the last admin; one of two is not', () => {
    const one = memberLines([pm('u-sergi', 'ADMIN'), pm('u-ana', 'EDITOR')], tenant, null)
    expect(isLastAdmin(one.find((l) => l.userId === 'u-sergi')!, one)).toBe(true)
    expect(isLastAdmin(one.find((l) => l.userId === 'u-ana')!, one)).toBe(false)
    const two = memberLines([pm('u-sergi', 'ADMIN'), pm('u-ana', 'ADMIN')], tenant, null)
    expect(isLastAdmin(two[0], two)).toBe(false)
  })
})

const lineOf = (over: Partial<ProjectMemberLine>): ProjectMemberLine => ({
  userId: 'u-ana', name: 'Ana', email: 'ana@upc.edu', isSelf: false, role: 'EDITOR', known: true, orgOwner: false, ...over,
})

describe('memberLines and the organization role', () => {
  it('marks a member who is an owner of the organization, and nobody when the list is unknown', () => {
    expect(memberLines([pm('u-sergi'), pm('u-ana')], tenant, null).map((l) => [l.name, l.orgOwner]))
      .toEqual([['ana', false], ['Sergi', true]])
    expect(memberLines([pm('u-sergi')], null, null)[0].orgOwner).toBe(false)
  })
})

describe('removeConsequences', () => {
  it('does not tell an admin that an organization owner stops seeing the project', () => {
    // An owner reads every project of the organization: the old sentence said they lost it.
    expect(removeConsequences(lineOf({ name: 'Sergi', orgOwner: true }))[0])
      .toBe('Sergi is an organization owner: they still see this project and manage its members, but can no longer change what is in it.')
    expect(removeConsequences(lineOf({ isSelf: true, orgOwner: true }))[0])
      .toBe('You are an organization owner: you still see this project and manage its members, but can no longer change what is in it.')
    expect(removeConsequences(lineOf({}))[0]).toBe('Ana stops seeing this project and everything in it immediately.')
  })

  it('speaks to you about yourself', () => {
    expect(removeConsequences(lineOf({ isSelf: true }))).toContain('A project admin or an organization owner can add you back at any time.')
    expect(removeConsequences(lineOf({}))).toContain('A project admin or an organization owner can add them back at any time.')
  })
})

describe('a role change', () => {
  it('asks before making someone an admin, and before you lower your own role', () => {
    expect(roleChangeConfirmation(lineOf({}), 'ADMIN', 'papers')?.title).toBe('Make Ana an admin of papers?')
    expect(roleChangeConfirmation(lineOf({ isSelf: true, role: 'ADMIN' }), 'VIEWER', 'papers')?.consequences)
      .toEqual(['You can no longer manage its members.', 'You can no longer change what is in it.', 'A project admin or an organization owner can give the role back.'])
    expect(roleChangeConfirmation(lineOf({}), 'VIEWER', 'papers')).toBeNull()
    expect(roleChangeConfirmation(lineOf({ isSelf: true, role: 'VIEWER' }), 'EDITOR', 'papers')).toBeNull()
  })

  it('says what the change did', () => {
    expect(roleChangedMessage(lineOf({}), 'EDITOR', 'papers')).toBe('Ana is now an editor of papers.')
    expect(roleChangedMessage(lineOf({ isSelf: true }), 'ADMIN', 'papers')).toBe('You are now an admin of papers.')
  })
})

describe('lastAdminNote', () => {
  it('says why the last admin\'s controls are disabled, in words a keyboard user can reach', () => {
    const only = [lineOf({ role: 'ADMIN' }), lineOf({ userId: 'u-b', name: 'B', role: 'VIEWER' })]
    expect(lastAdminNote(only)).toBe('Ana is the only admin: make another member an admin before you change their role or remove them.')
    expect(lastAdminNote([lineOf({ role: 'ADMIN', isSelf: true })]))
      .toBe('You are the only admin: make another member an admin before you change your role or leave.')
    expect(lastAdminNote([lineOf({ role: 'ADMIN' }), lineOf({ userId: 'u-b', role: 'ADMIN' })])).toBeNull()
  })
})

