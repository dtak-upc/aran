/**
 * The project list's "created by" column (J1-F10: "names where resolvable").
 *
 * The list reads no member names, so only the caller's own id resolves here. The alternative the
 * first pass took, the first 8 characters of a UUID, is neither a name nor an id anyone can search
 * for or copy (second review of UA2). So: "you", or "someone else" with the full id on hover; the
 * project's detail panel names the creator from the organization's member list it reads anyway.
 */
export function ownerLabel(createdBy: string | null | undefined, myUserId: string | null): string {
  if (!createdBy) return '—'
  return createdBy === myUserId ? 'you' : 'someone else'
}
