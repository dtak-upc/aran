import type { MappingKind, ModelMapping } from '@/services/types'
import { INTEGRATION_NS, SOURCE_NS, iriFragment, isIntegratedIri, localName } from './iri'
import { joinRelationshipOf, queriedRelationship } from './joinDiscovery'

/**
 * "Will be queried as …" — what an alignment about to be added will do to the names OQL uses
 * (UI audit J4-F7). The walkthrough's user kept the prefilled `author_id_researcher_id` label and
 * Q2 returned only ACM's authors; a label meant to fold a third source into a concept could not be
 * found in OQL afterwards. The integrator's outcomes (paper §5, I1–I4) decide the name, and none of
 * them was visible before compile:
 *
 * - I1 neither end is integrated yet → a NEW concept minted from the label;
 * - I2/I3 one end already is → the other joins it and the label is NOT used;
 * - I4 both are, under different concepts → both merge into a new one minted from the label, and
 *   every query naming either old concept must be rewritten;
 * - both already under one concept → nothing changes.
 *
 * This is a preview computed in the browser from the model's ACCEPTED alignments, replayed in the
 * order they were accepted — the compile's order. The compile (and its Validate) stays the
 * authority; the sentence says so.
 *
 * A label can be refused by two different rules, and the preview names which (C2 review):
 * - the **server**, when the alignment is added (`IntegrationModelService.rejectDuplicateLabel`):
 *   an accepted alignment of the SAME kind with the same trimmed label over unrelated elements;
 * - the **compile** (`SchemaIntegrator.refuseCollidingMint`): a new concept minted under a name
 *   any integrated class or property already has — across kinds, since both are
 *   IntegratedResources — while the add itself is accepted.
 */

export type OutcomeKind = 'new' | 'joins' | 'merges' | 'unchanged' | 'refused'

export interface AlignmentOutcome {
  kind: OutcomeKind
  /** The OQL name the aligned element will be queried as, or null when the outcome has none. */
  queriedAs: string | null
  sentence: string
}

/** The name the integrator mints from a label: `INTEGRATION_NS + Names.iriFragment(label)`. */
export const mintedName = (label: string) => iriFragment(label.trim())

/** Union-find over concept names: which integrated concept each source element sits under. */
class Concepts {
  private readonly of = new Map<string, string>()

  /** The concept an element is integrated under, or null. An integrated IRI is its own concept. */
  find(iri: string): string | null {
    if (isIntegratedIri(iri)) return localName(iri)
    return this.of.get(iri) ?? null
  }

  /** Replay one accepted alignment with I1–I4. */
  apply(a: string, b: string, label: string): void {
    const ca = this.find(a)
    const cb = this.find(b)
    if (ca && cb) {
      if (ca === cb) return
      const merged = mintedName(label)
      for (const [k, v] of this.of) {
        if (v === ca || v === cb) this.of.set(k, merged)
      }
      return
    }
    if (ca) { this.of.set(b, ca); return }
    if (cb) { this.of.set(a, cb); return }
    const minted = mintedName(label)
    this.of.set(a, minted)
    this.of.set(b, minted)
  }

  /** Every concept name in use, for the D2 collision check. */
  names(): Set<string> {
    return new Set(this.of.values())
  }
}

const CLASS_KIND: MappingKind = 'class'
const PROPERTY_KINDS: MappingKind[] = ['datatype', 'object']

function replay(accepted: readonly ModelMapping[], kinds: MappingKind[]): Concepts {
  const concepts = new Concepts()
  const ordered = accepted
    .filter((m) => m.status === 'ACCEPTED' && kinds.includes(m.kind) && !!m.label)
    .slice()
    .sort((x, y) => x.createdAt.localeCompare(y.createdAt))
  for (const m of ordered) concepts.apply(m.sourceIri, m.targetIri, m.label ?? '')
  return concepts
}

const AUTHORITY = 'A preview from the accepted alignments — the Check before a compile, and the compile, decide.'

/**
 * The server's add-time refusal (D2, `rejectDuplicateLabel`): within one kind, over ACCEPTED rows,
 * an equal trimmed label whose alignments share no element with the proposed one. Sharing an
 * element is I2/I3 reuse — how a third source folds into a concept — and is allowed.
 */
function serverRefusesLabel(
  accepted: readonly ModelMapping[],
  proposed: { kind: MappingKind; sourceIri: string; targetIri: string; label: string },
): boolean {
  const label = proposed.label.trim()
  const ends = new Set<string>()
  for (const m of accepted) {
    if (m.status !== 'ACCEPTED' || m.kind !== proposed.kind || (m.label ?? '').trim() !== label) continue
    ends.add(m.sourceIri)
    ends.add(m.targetIri)
  }
  return ends.size > 0 && !ends.has(proposed.sourceIri) && !ends.has(proposed.targetIri)
}

/**
 * The server's other add-time refusal (`rejectUnservableShape`), replayed the same way, so the
 * preview does not say "Joins the existing class" above the refusal the Add then shows: the ends
 * connected to the proposed alignment through accepted ones of its kind, by a shared end or by a
 * label's minted name, may hold one class per dataset (one column per source class).
 */
function serverRefusesShape(
  accepted: readonly ModelMapping[],
  proposed: { kind: MappingKind; sourceIri: string; targetIri: string; label: string },
): { first: string; second: string; sentence: string } | null {
  const classes = proposed.kind === CLASS_KIND
  if (!classes && proposed.kind !== 'datatype') return null
  const edges = [[proposed.sourceIri, proposed.targetIri, INTEGRATION_NS + mintedName(proposed.label)]]
  for (const m of accepted) {
    if (m.kind !== proposed.kind || m.status !== 'ACCEPTED') continue
    edges.push([m.sourceIri, m.targetIri, m.label == null ? m.sourceIri : INTEGRATION_NS + mintedName(m.label)])
  }
  const component = new Set(edges[0])
  for (let grew = true; grew;) {
    grew = false
    for (const edge of edges) {
      if (edge.some((e) => component.has(e)) && !edge.every((e) => component.has(e))) {
        edge.forEach((e) => component.add(e))
        grew = true
      }
    }
  }
  const endByOwner = new Map<string, string>()
  for (const end of [...component].sort()) {
    if (!end.startsWith(SOURCE_NS) || !end.slice(SOURCE_NS.length).includes('/')) continue
    const owner = classes ? end.slice(0, end.indexOf('/', SOURCE_NS.length)) : end.slice(0, end.lastIndexOf('/'))
    const other = endByOwner.get(owner)
    if (other === undefined) { endByOwner.set(owner, end); continue }
    return {
      first: other,
      second: end,
      sentence: classes
        ? `${localName(other)} and ${localName(end)} are both classes of one dataset, and one integrated class cannot take two classes of one dataset: the server refuses this alignment when it is added.`
        : `${localName(other)} and ${localName(end)} are both columns of class ${localName(owner)}, and one integrated property cannot take two columns of one source class: the server refuses this alignment when it is added.`,
    }
  }
  return null
}

/**
 * Why aligning two source classes would be refused on add, or null when it would be accepted: the
 * Check offers that alignment as a deferred one's fix, and a fix the Add refuses is a dead end.
 */
export function classAlignmentRefusal(accepted: readonly ModelMapping[], classA: string, classB: string): string | null {
  const refused = serverRefusesShape(accepted, {
    kind: CLASS_KIND, sourceIri: classA, targetIri: classB, label: `${localName(classA)}_${localName(classB)}`,
  })
  if (!refused) return null
  const held = [refused.first, refused.second].find((c) => c !== classA && c !== classB)
  return `Aligning ${localName(classA)} with ${localName(classB)} would be refused: ${refused.sentence.replace(/: the server refuses this alignment when it is added\.$/, '.')}`
    + (held ? ` If the accepted alignment that put ${localName(held)} there pairs the wrong elements, delete it under Accepted alignments in the Align stage.` : '')
}

export function alignmentOutcome(
  accepted: readonly ModelMapping[],
  proposed: { kind: MappingKind; sourceIri: string; targetIri: string; label: string; relationship?: string },
): AlignmentOutcome | null {
  const label = proposed.label.trim()
  if (!label) return null

  if (proposed.kind === 'join') {
    const rel = queriedRelationship(label, proposed.relationship ?? '')
    // The server refuses a relationship name an accepted join of another label already holds: one
    // name in OQL must resolve to one join.
    const holder = accepted
      .filter((m) => m.status === 'ACCEPTED' && m.kind === 'join' && !!m.label)
      .map((m) => joinRelationshipOf(m.label ?? ''))
      .find((j) => j.relationship === rel && mintedName(j.name) !== mintedName(label))
    if (holder) {
      return {
        kind: 'refused',
        queriedAs: null,
        sentence: `The accepted join “${holder.name}” already uses the relationship name “${rel}”. Two joins can share a relationship name only when they share a label and connect the same two classes in the same direction, so the server refuses this join when it is added. Type another relationship name.`,
      }
    }
    return {
      kind: 'new',
      queriedAs: rel,
      sentence: `Queried as -[${rel}]-> between the two classes`
        + ((proposed.relationship ?? '').trim() ? '.' : ` — the default name; type a relationship name to choose your own.`)
        + ' A join is a hypothesis, not a uniqueness guarantee.',
    }
  }

  const noun = proposed.kind === CLASS_KIND ? 'class' : 'property'
  if (serverRefusesLabel(accepted, proposed)) {
    return {
      kind: 'refused',
      queriedAs: null,
      sentence: `An accepted ${proposed.kind} alignment labelled “${label}” already covers unrelated elements, so the server refuses this label when it is added. Choose another, or align against an element that alignment already covers.`,
    }
  }

  const shape = serverRefusesShape(accepted, proposed)
  if (shape) return { kind: 'refused', queriedAs: null, sentence: shape.sentence }

  const classes = replay(accepted, [CLASS_KIND])
  const properties = replay(accepted, PROPERTY_KINDS)
  const concepts = proposed.kind === CLASS_KIND ? classes : properties
  const ca = concepts.find(proposed.sourceIri)
  const cb = concepts.find(proposed.targetIri)
  const minted = mintedName(label)
  /** What already holds a name the compile would mint: integrated classes and properties alike. */
  const holderOf = (name: string): string | null =>
    classes.names().has(name) ? 'class' : properties.names().has(name) ? 'property' : null
  const compileRefuses = (holder: string): AlignmentOutcome => ({
    kind: 'refused',
    queriedAs: null,
    sentence: `${minted} already names an integrated ${holder} built from other elements: the add is accepted, but the compile refuses to mint a second ${minted}. Choose another label, or align against an element ${minted} already covers.`,
  })

  if (ca && cb && ca === cb) {
    return { kind: 'unchanged', queriedAs: ca, sentence: `Both are already the ${noun} ${ca}; this alignment changes nothing. ${AUTHORITY}` }
  }
  if (ca && cb) {
    // I4's own exemption: the merge label may name one of the two concepts being merged.
    const holder = minted === ca || minted === cb ? null : holderOf(minted)
    if (holder) return compileRefuses(holder)
    return {
      kind: 'merges',
      queriedAs: minted,
      sentence: `${ca} and ${cb} merge into a new ${noun} ${minted}: queries, products and constraints that name ${ca} or ${cb} must be rewritten. ${AUTHORITY}`,
    }
  }
  if (ca || cb) {
    const into = (ca ?? cb) as string
    const unused = label !== into && minted !== into ? ` The label “${label}” is not used.` : ''
    return {
      kind: 'joins',
      queriedAs: into,
      sentence: `Joins the existing ${noun} ${into} — queried as ${into}.${unused} ${AUTHORITY}`,
    }
  }
  const holder = holderOf(minted)
  if (holder) return compileRefuses(holder)
  return {
    kind: 'new',
    queriedAs: minted,
    sentence: `A new ${noun}, queried as ${minted}. ${AUTHORITY}`,
  }
}

/** Labels of accepted alignments of this kind, for the label box's suggestions (reuse folds a source in). */
export function existingLabels(accepted: readonly ModelMapping[], kind: MappingKind): string[] {
  const out = new Set<string>()
  for (const m of accepted) {
    if (m.status === 'ACCEPTED' && m.kind === kind && m.label) out.add(m.kind === 'join' ? m.label.split('|')[0] : m.label)
  }
  return [...out].sort((a, b) => a.localeCompare(b))
}
