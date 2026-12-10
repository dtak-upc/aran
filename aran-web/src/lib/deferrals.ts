import type { DeferredAlignment, MappingKind, ModelMapping } from '@/services/types'
import { localName } from './iri'
import { datasetIdOf } from './reviewQueue'

/**
 * A compile's deferred alignments, read with their reasons (UI audit J4-F8). The compile job's
 * `unusedAlignments` is a JSON array the schema-integration operator writes; a row from before the
 * reasons existed (or a malformed one) still reads as an alignment the compiler left out, saying it
 * did not say why — never as nothing.
 *
 * `null` when the report itself is missing or unreadable: an empty list would render as "every
 * accepted alignment was used", a failed read shown as success (C2 review).
 */
export function parseUnusedAlignments(json: string | null | undefined): DeferredAlignment[] | null {
  if (!json || !json.trim()) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  return parsed.map((u: Record<string, unknown>) => ({
    mappingId: typeof u.mappingId === 'string' ? u.mappingId : null,
    iriA: String(u.iriA ?? ''),
    iriB: String(u.iriB ?? ''),
    label: String(u.label ?? ''),
    type: String(u.type ?? 'datatype') as MappingKind,
    reason: typeof u.reason === 'string' && u.reason ? u.reason : 'The compiler did not say why.',
    classA: typeof u.classA === 'string' ? u.classA : null,
    classB: typeof u.classB === 'string' ? u.classB : null,
  }))
}

/**
 * What a draft's compile deferred, for a draft re-attached after a reload: the job's report is gone,
 * but each accepted alignment keeps its standing with the compiler's reason. `null` when no row
 * carries a standing, so an unread list is never shown as "none deferred". The class pair a fix
 * would align is in the report only, so a stored row offers no fix.
 */
export function storedDeferrals(accepted: readonly ModelMapping[]): DeferredAlignment[] | null {
  if (!accepted.some((m) => m.application)) return null
  return accepted.filter((m) => m.application?.state === 'DEFERRED').map((m) => ({
    mappingId: m.id,
    iriA: m.sourceIri,
    iriB: m.targetIri,
    label: m.label ?? '',
    type: m.kind,
    reason: m.application?.reason || 'The compiler did not say why.',
    classA: null,
    classB: null,
  }))
}

/** `dataset · element` for a source IRI, or its local name when it is not one. */
export function sourceClassName(iri: string, datasetName: (id: string) => string): string {
  const id = datasetIdOf(iri)
  return id ? `${datasetName(id)} · ${localName(iri)}` : localName(iri)
}
