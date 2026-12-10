import type { CatalogClass, EngineAccessMode, PlacementDecision, PlanScan, QueryCatalog } from '@/services/types'

import { formatCount } from './format'
import { localNameOrCurie } from './iri'
/**
 * "Sources read" (audit §4.3 S6, J5-F12, §6.3's per-scan annotations): one row per dataset a plan
 * reads — its name, the class it feeds, Live / Snapshot / Mixed, the placement decision's reason
 * VERBATIM, the rows the decision priced, the λ costs (uncalibrated, V56/V57) and the age of the
 * lake copy. Built from the plan's own `scans` (W-B7) and the catalog's per-source facts (W-B4), so
 * no view name is ever parsed to learn which dataset was read — the view only says HOW (a source
 * member through its wrapper, a raw snapshot, or — in the demo's plans only — a whole class).
 *
 * Pure, so it is tested without a DOM; `ResultPane` renders it.
 */

/** How a relation reaches its rows — the plan's three leaf shapes, in user terms. */
export type ScanVia = 'member' | 'expanded' | 'class' | 'relation'

export const VIA_LABEL: Record<ScanVia, string> = {
  member: 'source member through its wrapper (opaque)',
  expanded: 'raw snapshot (expanded wrapper)',
  class: 'whole class',
  relation: 'relation',
}

/**
 * The prefix of a plan relation, read for how it reaches its rows. This reads the engine's own
 * view-naming convention (int_, u_, src_, w_), never a dataset or class out of the name: those come
 * from the scan's `datasetId`/`classIri`.
 */
export function viaOf(view: string): ScanVia {
  if (view.startsWith('u_')) return 'member'
  if (view.startsWith('src_')) return 'expanded'
  if (view.startsWith('int_')) return 'class'
  return 'relation'
}

export type AccessLabel = 'Live' | 'Snapshot' | 'Mixed' | 'Unknown'

/** The engine's access words in the user's: the chip shows these, `data-access` keeps the wire value. */
export function accessLabel(access: EngineAccessMode | string | null | undefined): AccessLabel {
  switch (access) {
    case 'FEDERATED': return 'Live'
    case 'MATERIALIZED': return 'Snapshot'
    case 'MIXED': return 'Mixed'
    default: return 'Unknown'
  }
}

export interface SourceReadRow {
  /** Stable for React and for the e2e row's `data-dataset`. */
  key: string
  datasetId: string | null
  /** The dataset's name, or its id when the catalog could not name it. */
  datasetName: string
  className: string | null
  via: ScanVia
  /** The relation the SQL names — shown small, for the reader who knows the views. */
  view: string
  access: EngineAccessMode | null
  /** The placement decision's own sentence, unchanged; null when no choice was made for it. */
  reason: string | null
  /** The rows the decision priced: after the plan's pushed predicates, of the whole relation. */
  rows: { effective: number; full: number } | null
  /** λ-weighted row units — uncalibrated guesses (register V56/V57), said so wherever shown. */
  costs: { live: number; snapshot: number } | null
  copyRefreshedAt: string | null
  dualAccess: boolean
}

export interface SourcesRead {
  rows: SourceReadRow[]
  /**
   * Classes the query named that the plan does not read at all — a join the optimizer removed
   * (`AranJoinRemoveRule`). Only known when the names the query used are known (`check-oql` on the
   * same text); otherwise empty, never guessed. Empty too when nothing at all was read
   * ({@link SourcesRead.provedEmpty}): no join was removed there, every class was.
   */
  eliminated: string[]
  /**
   * The plan reads no relation at all: the optimizer proved the result empty (a contradiction
   * collapsed to an empty `Values`) and scanned nothing. Said as that, never as a join eliminated
   * per class (R5) — no join happened.
   */
  provedEmpty: boolean
}

interface SourceFacts {
  datasetName: string | null
  className: string
  access: EngineAccessMode | null
  copyRefreshedAt: string | null
  dualAccess: boolean
}

function catalogIndex(catalog: QueryCatalog | null) {
  const classByIri = new Map<string, CatalogClass>()
  const sourceFacts = new Map<string, SourceFacts>()
  for (const cls of catalog?.classes ?? []) {
    classByIri.set(cls.iri, cls)
    for (const s of cls.sources) {
      const key = `${s.datasetId} ${cls.iri}`
      if (!sourceFacts.has(key)) {
        sourceFacts.set(key, {
          datasetName: s.datasetName ?? null,
          className: cls.name,
          access: s.access ?? null,
          copyRefreshedAt: s.copyRefreshedAt ?? null,
          dualAccess: !!s.dualAccess,
        })
      }
    }
  }
  return { classByIri, sourceFacts }
}

/**
 * The plan's reads, one row per (dataset, class). A whole-class `int_` scan spans every source of
 * the class, so it becomes one row per source the catalog lists, each at its own access — the
 * placement decision's when one was made for that dataset, else the source's default.
 */
export function sourcesRead(input: {
  scans: PlanScan[] | null | undefined
  placement?: PlacementDecision[] | null
  catalog: QueryCatalog | null
  /** Class names the query used (check-oql's `classes`), when known for this exact text. */
  namedClasses?: string[] | null
}): SourcesRead {
  const { classByIri, sourceFacts } = catalogIndex(input.catalog)
  const decisions = new Map((input.placement ?? []).map((d) => [d.datasetId, d]))
  const rows: SourceReadRow[] = []
  const seen = new Set<string>()
  const readClasses = new Set<string>()

  const push = (scan: PlanScan, datasetId: string | null, classIri: string | null, via: ScanVia, fallbackAccess: EngineAccessMode | null) => {
    const key = `${datasetId ?? scan.view} ${classIri ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    const facts = datasetId && classIri ? sourceFacts.get(`${datasetId} ${classIri}`) : undefined
    const decision = datasetId ? decisions.get(datasetId) : undefined
    const cls = classIri ? classByIri.get(classIri) : undefined
    rows.push({
      key,
      datasetId,
      datasetName: facts?.datasetName ?? datasetId ?? scan.view,
      className: cls?.name ?? facts?.className ?? (classIri ? localNameOrCurie(classIri) : null),
      via,
      view: scan.view,
      access: decision ? decision.chosen : fallbackAccess ?? facts?.access ?? null,
      reason: decision?.reason ?? null,
      rows: decision ? { effective: decision.effectiveRows, full: decision.fullRows } : null,
      costs: decision ? { live: decision.liveCost, snapshot: decision.snapshotCost } : null,
      copyRefreshedAt: facts?.copyRefreshedAt ?? null,
      dualAccess: facts?.dualAccess ?? false,
    })
  }

  for (const scan of input.scans ?? []) {
    const via = viaOf(scan.view)
    if (scan.classIri) {
      const cls = classByIri.get(scan.classIri)
      if (cls) readClasses.add(cls.name)
      else readClasses.add(localNameOrCurie(scan.classIri))
    }
    if (scan.datasetId) {
      push(scan, scan.datasetId, scan.classIri, via, scan.access)
      continue
    }
    const cls = scan.classIri ? classByIri.get(scan.classIri) : undefined
    if (cls && cls.sources.length > 0) {
      // A whole-class int_ scan — the demo's plans carry them; the engine plans each member
      // instead. One view over several sources, so each source row takes its own fact rather than
      // the scan's class-wide access.
      for (const s of cls.sources) push(scan, s.datasetId, cls.iri, via, null)
    } else {
      push(scan, null, scan.classIri, via, scan.access)
    }
  }

  const provedEmpty = Array.isArray(input.scans) && input.scans.length === 0
  const eliminated = provedEmpty ? [] : (input.namedClasses ?? []).filter((name) => !readClasses.has(name))
  return { rows, eliminated: [...new Set(eliminated)], provedEmpty }
}

/** "~1,200 of 84,000 rows" — the decision's estimate after pushed predicates (R5: it says "~"). */
export function rowsLabel(rows: { effective: number; full: number }): string {
  const n = (x: number) => formatCount(Math.round(x))
  return `~${n(rows.effective)} of ${n(rows.full)} rows`
}

/** "copy refreshed 3 h ago" from an ISO instant, against `now`. */
export function copyAgeLabel(iso: string, now: number): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return 'copy refreshed at an unknown time'
  const s = Math.max(0, Math.floor((now - at) / 1000))
  if (s < 60) return 'copy refreshed just now'
  if (s < 3600) return `copy refreshed ${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `copy refreshed ${Math.floor(s / 3600)} h ago`
  return `copy refreshed ${Math.floor(s / 86_400)} d ago`
}

/** The λ costs, said as what they are: uncalibrated guesses in weighted row units (V56/V57). */
export function costsLabel(costs: { live: number; snapshot: number }): string {
  const n = (x: number) => formatCount(Math.round(x))
  return `Placement cost (uncalibrated λ-weighted rows): live ${n(costs.live)} · snapshot ${n(costs.snapshot)}`
}

/**
 * The placement decision's reason in a reader's words. The server's sentence speaks the planner's
 * terms ("snapshot leaf illegal", "Every refresh policy"), and Sources read is the one place that
 * answers whether a query read the source or its copy; the server's words stay on hover. A reason
 * this does not recognise is shown as the server worded it.
 */
export function placementReasonText(reason: string): string {
  if (reason.startsWith('snapshot leaf illegal: copy has no Every')) {
    return 'Live: the lake copy has no refresh interval, so it is never used. Set one on the dataset to let Aran read the copy while it is fresh.'
  }
  if (reason.startsWith('snapshot leaf illegal: no successful refresh')) {
    return 'Live: the lake copy has not been refreshed on its schedule yet, so how old it is cannot be known.'
  }
  if (reason.startsWith('snapshot leaf illegal: copy stale')) return 'Live: the lake copy is older than its refresh interval allows.'
  if (reason.startsWith('live wins on cost')) return 'Live: reading the source in place was estimated cheaper for this query.'
  if (reason.startsWith('snapshot wins on cost')) {
    return 'Lake copy: the copy is fresh enough, and reading it was estimated cheaper for this query.'
  }
  return reason
}

/** What a dataset with no placement choice was read through, named by the scan's access. */
export function onePathText(access: string | null | undefined): string {
  if (access === 'MATERIALIZED') return 'Only a lake copy to read.'
  if (access === 'FEDERATED') return 'Only a live read.'
  return 'One way to read it — no choice to make.'
}
