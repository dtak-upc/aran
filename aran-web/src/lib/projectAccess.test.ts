import { describe, expect, it } from 'vitest'
import {
  myRoleLabel, OWNER_OUTSIDE_REASON, projectChoiceLabel, projectNameInUse, projectPermissions, projectShownName,
  projectShownNames, VIEWER_REASON,
} from './projectAccess'

describe('projectPermissions — the one answer to "may this person change this project"', () => {
  it('an editor and an admin change; a viewer and an owner outside do not', () => {
    expect(projectPermissions('EDITOR', false).canChange).toBe(true)
    expect(projectPermissions('ADMIN', false).canChange).toBe(true)
    expect(projectPermissions('VIEWER', false).canChange).toBe(false)
    expect(projectPermissions('OWNER_NOT_MEMBER', true).canChange).toBe(false)
  })

  it('a project admin and an organization owner manage members; an editor or a viewer does not', () => {
    expect(projectPermissions('ADMIN', false).canManageMembers).toBe(true)
    expect(projectPermissions('OWNER_NOT_MEMBER', true).canManageMembers).toBe(true)
    expect(projectPermissions('OWNER_NOT_MEMBER', false).canManageMembers).toBe(true)
    expect(projectPermissions('VIEWER', true).canManageMembers).toBe(true)
    expect(projectPermissions('EDITOR', false).canManageMembers).toBe(false)
    expect(projectPermissions('VIEWER', false).canManageMembers).toBe(false)
  })

  it("says why in the page's words: a viewer asks an admin, an owner adds themselves", () => {
    expect(projectPermissions('VIEWER', false).readOnlyReason).toBe(VIEWER_REASON)
    expect(projectPermissions('OWNER_NOT_MEMBER', true).readOnlyReason).toBe(OWNER_OUTSIDE_REASON)
    // An owner who is only a viewer member can give themselves the role; asking an admin is wrong.
    expect(projectPermissions('VIEWER', true).readOnlyReason).toBe(OWNER_OUTSIDE_REASON)
    expect(projectPermissions('EDITOR', false).readOnlyReason).toBeNull()
  })

  it('an unknown role disables nothing: the server decides, the client only mirrors an answer it has', () => {
    expect(projectPermissions(undefined, false)).toEqual({ canChange: true, canManageMembers: false, readOnlyReason: null })
  })

  it('names the standing in a project for the list and the switcher', () => {
    expect(myRoleLabel('VIEWER')).toBe('Viewer')
    expect(myRoleLabel('OWNER_NOT_MEMBER')).toBe('Not a member')
    expect(myRoleLabel(undefined)).toBeNull()
  })
})

describe('projectShownName — two projects of an organization may share a name', () => {
  const sales = { id: 'p1', name: 'Sales', handle: 'sales' }
  const salesAgain = { id: 'p2', name: 'Sales', handle: 'sales_2' }
  const finance = { id: 'p3', name: 'Finance', handle: 'finance' }
  const all = [sales, salesAgain, finance]

  it('a name no other project has is shown alone', () => {
    expect(projectShownName(finance, all)).toBe('Finance')
    expect(projectShownName(sales, [sales, finance])).toBe('Sales')
  })

  it('a shared name carries the handle, which no two projects share', () => {
    expect(projectShownName(sales, all)).toBe('Sales · sales')
    expect(projectShownName(salesAgain, all)).toBe('Sales · sales_2')
  })

  it('names are compared without case or outer spaces, as a reader would', () => {
    const shouting = { id: 'p4', name: ' SALES ', handle: 'sales_3' }
    expect(projectShownName(sales, [sales, shouting])).toBe('Sales · sales')
  })

  it('a project is not its own namesake, and one with no handle is shown by its name', () => {
    expect(projectShownName(sales, [sales])).toBe('Sales')
    expect(projectShownName({ id: 'p9', name: 'Sales' }, all)).toBe('Sales')
  })

  it('a picker says the standing after the name, shared or not', () => {
    expect(projectChoiceLabel({ ...salesAgain, myRole: 'VIEWER' }, all)).toBe('Sales · sales_2 (viewer)')
    expect(projectChoiceLabel({ ...finance, myRole: 'OWNER_NOT_MEMBER' }, all)).toBe('Finance (not a member)')
    expect(projectChoiceLabel({ ...sales, myRole: 'ADMIN' }, all)).toBe('Sales · sales')
    // With no list to compare against, the name stands alone.
    expect(projectChoiceLabel({ ...sales, myRole: 'EDITOR' })).toBe('Sales')
  })

  it('the create form asks the same question of a name being typed; an empty name is nobody\'s', () => {
    expect(projectNameInUse(' sales', all)).toBe(true)
    expect(projectNameInUse('Marketing', all)).toBe(false)
    expect(projectNameInUse('   ', [{ id: 'x', name: '' }])).toBe(false)
  })

  it('one map of id to shown name serves every list, crumb and note', () => {
    expect(projectShownNames(all)).toEqual({ p1: 'Sales · sales', p2: 'Sales · sales_2', p3: 'Finance' })
  })

  it('an entry with no name is nobody\'s namesake and breaks no page', () => {
    const nameless = [{ id: 'a' }, { id: 'b' }] as never
    expect(projectNameInUse('Sales', nameless)).toBe(false)
    expect(projectChoiceLabel({ id: 'a' } as never, nameless)).toBeUndefined()
  })
})
