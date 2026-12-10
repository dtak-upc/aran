import { describe, expect, it } from 'vitest'
import { buildLeafWords, buildPlanningNote, buildSummary, leafFreshness, liveness, staleReason, virtualFreshnessSummary, worstStatus } from './productFacts'
import type { BuildLeaf, BuildPlanning, DataProduct, ProductSourceLeaf, SchemaVersion } from '@/services/types'

/**
 * A product page's sentences (UI Tier C1): why it is STALE (J6-F12), what a VIRTUAL product is
 * as fresh as (J6-F2), a cube's worst member status (J6-F12).
 */

const NOW = Date.parse('2026-10-01T12:00:00Z')

const product = (over: Partial<DataProduct> = {}): DataProduct => ({
  id: 'p1', projectId: 'pr1', name: 'papers', description: null, oql: 'SELECT IPaper.title FROM IPaper',
  schemaVersionId: 'sv-2', accessMode: 'MATERIALIZED', status: 'STALE', snapshotId: 's', rowCount: 3,
  materializedAt: '2026-09-01T00:00:00Z', lastError: null, createdBy: null, createdAt: '2026-08-01T00:00:00Z',
  builtAgainstVersionId: 'sv-2', ...over,
})

const versions: SchemaVersion[] = [
  { id: 'sv-3', projectId: 'pr1', versionNumber: 3, status: 'ACTIVE', createdAt: '2026-09-20T00:00:00Z', createdBy: null, promotedAt: '2026-09-20T09:00:00Z', notes: null, canRollBack: false },
  { id: 'sv-2', projectId: 'pr1', versionNumber: 2, status: 'HISTORICAL', createdAt: '2026-08-01T00:00:00Z', createdBy: null, promotedAt: '2026-08-01T00:00:00Z', notes: null, canRollBack: false },
]

const leaf = (over: Partial<ProductSourceLeaf> = {}): ProductSourceLeaf => ({
  datasetId: 'd1', datasetName: 'acm.csv', repositoryId: 'r1', repositoryName: 'uploads', projectId: 'pr1',
  access: 'SNAPSHOT', copyAt: '2026-09-01T12:00:00Z', copyHow: 'ATTACHED', refreshEverySeconds: null, ...over,
})

describe('staleReason (J6-F12)', () => {
  it('names the version that went active, when, and what the copy was built against', () => {
    const reason = staleReason(product(), versions)
    expect(reason).toMatch(/^Schema v3 went active on /)
    expect(reason).toContain('its copy was built against v2')
    expect(reason).toContain('until it is refreshed')
  })

  it('falls back to the definition version when no build was recorded', () => {
    expect(staleReason(product({ builtAgainstVersionId: null }), versions))
      .toContain('it was defined against v2 and no build since has been recorded')
  })

  it('says nothing for a product that is not STALE, a VIRTUAL one, or with no active version', () => {
    expect(staleReason(product({ status: 'READY' }), versions)).toBeNull()
    expect(staleReason(product({ accessMode: 'VIRTUAL' }), versions)).toBeNull()
    expect(staleReason(product(), versions.filter((v) => v.status !== 'ACTIVE'))).toBeNull()
  })
})

describe('what a VIRTUAL product is as fresh as (J6-F2)', () => {
  it('says "live" only when every leaf is read live', () => {
    expect(liveness([leaf({ access: 'LIVE' }), leaf({ access: 'LIVE' })])).toBe('live')
    expect(liveness([leaf({ access: 'LIVE' }), leaf()])).toBe('mixed')
    expect(liveness([leaf(), leaf()])).toBe('copies')
    expect(liveness([leaf({ access: 'LIVE_WITH_COPY' })])).toBe('mixed')
    expect(liveness([])).toBe('unknown')
  })

  it('a month-old upload is said to be a month old, not fresh', () => {
    const summary = virtualFreshnessSummary([leaf()], NOW)
    expect(summary).toContain('from lake copies, not live sources')
    expect(summary).toContain('taken 30 days ago')
    expect(summary).not.toMatch(/always fresh/i)
  })

  it('a leaf says how it is read and kept', () => {
    expect(leafFreshness(leaf({ access: 'LIVE', copyAt: null, copyHow: null }), NOW)).toBe('Read live from the source on every read.')
    expect(leafFreshness(leaf(), NOW)).toMatch(/^Lake copy taken 30 days ago \(.+\), refreshed only by hand or a new upload\.$/)
    expect(leafFreshness(leaf({ copyAt: '2026-10-01T06:00:00Z', copyHow: 'REFRESHED', refreshEverySeconds: 21_600 }), NOW))
      .toMatch(/^Lake copy taken 6 h ago \(.+, last refresh\), refreshed every 6 h\.$/)
    expect(leafFreshness(leaf({ copyAt: null }), NOW)).toContain('taken before Aran recorded when')
    expect(leafFreshness(leaf({ access: 'LIVE_WITH_COPY' }), NOW)).toContain('the planner picks per query')
    expect(leafFreshness(leaf({ datasetName: null, access: null }), NOW)).toContain('no longer exists')
  })

  it('a live table whose copy placement may not serve is read live, and its copy does not bound freshness (review of C1)', () => {
    // A federated Postgres table imported once (Manual): every read is live, the copy is never served.
    const imported = leaf({
      access: 'LIVE_WITH_COPY', copyAt: '2026-08-22T12:00:00Z', copyHow: 'ATTACHED', refreshEverySeconds: null, copyMayServe: false,
    })
    expect(liveness([imported])).toBe('live')
    expect(liveness([imported, leaf({ access: 'LIVE', copyAt: null })])).toBe('live')
    const summary = virtualFreshnessSummary([imported], NOW)
    expect(summary).toBe('Every read recomputes it from live sources: it is as fresh as they are.')
    expect(summary).not.toContain('40 days')
    const said = leafFreshness(imported, NOW)
    expect(said).toMatch(/^Read live on every read\. Its lake copy, taken 40 days ago/)
    expect(said).toContain('only a copy kept on an interval refresh may stand in for the live source')
    expect(said).not.toContain('the planner picks')

    // One on a schedule says why it is not served — the server's reason, never a guess (review 2
    // of C1): a fresh copy on a deployment with placement off is not "past its interval".
    const scheduled = leaf({ access: 'LIVE_WITH_COPY', refreshEverySeconds: 21_600, copyMayServe: false })
    expect(leafFreshness({ ...scheduled, copyNotServedBecause: 'PLACEMENT_OFF' }, NOW))
      .toContain('is not served: physical placement is switched off on this deployment')
    expect(leafFreshness({ ...scheduled, copyNotServedBecause: 'PLACEMENT_OFF' }, NOW)).not.toMatch(/past|twice/)
    expect(leafFreshness({ ...scheduled, copyNotServedBecause: 'STALE' }, NOW))
      .toContain('is not served: its last refresh is older than the staleness bound placement allows for its schedule')
    expect(leafFreshness({ ...scheduled, copyNotServedBecause: 'NEVER_REFRESHED' }, NOW))
      .toContain('is not served: its interval refresh has never succeeded')
    // An older server carries no reason: the page says what the gate may have said, never "twice".
    expect(leafFreshness(scheduled, NOW)).toContain('has never succeeded, or placement is off')
    expect(leafFreshness(scheduled, NOW)).not.toContain('twice')

    // A maintained copy may serve, so it is one the planner picks per query and does bound freshness.
    const maintained = leaf({
      access: 'LIVE_WITH_COPY', copyAt: '2026-10-01T06:00:00Z', copyHow: 'REFRESHED', refreshEverySeconds: 21_600, copyMayServe: true,
    })
    expect(liveness([maintained])).toBe('mixed')
    expect(virtualFreshnessSummary([maintained, imported], NOW)).toContain('The oldest copy it reads was taken 6 h ago.')

    // Placement runs for a preview and an agent's read (run-oql), not for a JDBC read of a VIRTUAL
    // product (materialize-product-sql keeps the live default) — so the page says which door may
    // use the copy (review 2 of C1), and a MATERIALIZED product's build is the one that picks.
    expect(leafFreshness(maintained, NOW, 'VIRTUAL'))
      .toContain('a preview or an agent’s read may use the copy (the planner picks per query), while a JDBC read of the product always reads it live')
    expect(leafFreshness(maintained, NOW, 'MATERIALIZED')).toContain('the planner picks one each time it is built')
    expect(leafFreshness(maintained, NOW, 'MATERIALIZED')).not.toContain('JDBC')
    expect(virtualFreshnessSummary([maintained, leaf({ access: 'LIVE', copyAt: null })], NOW))
      .toContain('Through JDBC a live table is always read live; a preview or an agent’s read may use its copy.')
    // Uploads are copies through every door: no JDBC caveat for them.
    expect(virtualFreshnessSummary([leaf(), leaf({ access: 'LIVE', copyAt: null })], NOW)).not.toContain('JDBC')
  })

  it('a leaf whose dataset is gone leads the summary with the failure, never "a mix" (review 3 of C1)', () => {
    const gone = leaf({ datasetId: 'ds-gone', datasetName: null, access: null, copyAt: null, copyHow: null })
    const summary = virtualFreshnessSummary([leaf({ access: 'LIVE', copyAt: null }), gone], NOW)
    expect(summary).toBe('Its reads fail: the dataset ds-gone it reads no longer exists.')
    expect(summary).not.toMatch(/mix|copies|live sources/)
    expect(virtualFreshnessSummary([gone, { ...gone, datasetId: 'ds-gone-2' }], NOW))
      .toBe('Its reads fail: the datasets ds-gone and ds-gone-2 it reads no longer exist.')
  })

  it('a snapshot leaf served from a copy pinned behind its row says the pin and the newer copy — never "fresh" nor "predates the record" (C1 review 3)', () => {
    // The row was refreshed 6 h ago; every read still serves the copy the ACTIVE graph pinned at v3's promote.
    const pinned = leaf({
      copyAt: null, copyHow: null, refreshEverySeconds: 21_600, copyServes: 'PINNED', newerCopyAt: '2026-10-01T06:00:00Z',
    })
    const pin = { schemaVersion: 3, promotedAt: '2026-09-01T12:00:00Z' }
    const said = leafFreshness(pinned, NOW, 'VIRTUAL', pin)
    expect(said).toMatch(/^Serves the copy pinned at v3 \(promoted .+\), at least 30 days old — a newer copy exists from .+ \(6 h ago\); no read serves it until the next promote\.$/)
    expect(said).not.toMatch(/fresh|before Aran recorded/i)

    const summary = virtualFreshnessSummary([pinned], NOW, pin)
    expect(summary).toContain('from lake copies, not live sources')
    expect(summary).toContain('A copy pinned at v3 is read: it is at least 30 days old, and newer copies taken since are not read until the next promote.')
    expect(summary).not.toContain('6 h')

    // Without the version (an older server, or one it could not read), the pin is still said.
    expect(leafFreshness(pinned, NOW)).toMatch(/^Serves the copy the active schema pinned at its last promote — a newer copy exists from/)

    // A pinned leaf whose pin is the row's copy reads the row's age, as before.
    expect(leafFreshness(leaf({ copyServes: 'PINNED', newerCopyAt: null }), NOW, 'VIRTUAL', pin)).toMatch(/^Lake copy taken 30 days ago/)
    // A ROW leaf reads the row copy's age as before.
    expect(leafFreshness(leaf({ access: 'LIVE_WITH_COPY', copyServes: 'ROW', copyAt: '2026-10-01T06:00:00Z', copyHow: 'REFRESHED', refreshEverySeconds: 21_600, copyMayServe: true }), NOW, 'VIRTUAL', pin))
      .toMatch(/^Live source with a lake copy taken 6 h ago/)
  })
})

describe('worstStatus — a cube says what its star needs (J6-F12)', () => {
  it('takes the worst member status', () => {
    expect(worstStatus(['READY', 'READY'])).toBe('READY')
    expect(worstStatus(['READY', 'STALE', 'MATERIALIZING'])).toBe('STALE')
    expect(worstStatus(['STALE', 'FAILED', 'READY'])).toBe('FAILED')
    expect(worstStatus([])).toBeNull()
  })
})

// ── What the last build read (UI Tier D6, J6-F16) ─────────────────────────────────────────────

const leafOf = (over: Partial<BuildLeaf>): BuildLeaf => ({
  datasetId: 'd1', datasetName: 'people', repositoryName: 'warehouse', read: 'LIVE',
  snapshotId: null, copyAt: null, reason: null, ...over,
})

describe('buildLeafWords — one source of the last build, as it was actually read', () => {
  const builtAt = '2026-09-30T08:30:00Z'

  it('says a live source was read live — a fact of this build, not of the repository', () => {
    expect(buildLeafWords(leafOf({ read: 'LIVE' }), builtAt)).toBe('Read live from the source.')
  })

  it('says which copy and how old it was when the build ran, not how old it is now', () => {
    const words = buildLeafWords(leafOf({ read: 'COPY', snapshotId: 'row-snap-2', copyAt: '2026-09-30T06:30:00Z' }), builtAt)
    expect(words).toMatch(/^A lake copy taken .+, 2 h before the build\.$/)
  })

  it('does not invent an age for a copy that has none recorded', () => {
    expect(buildLeafWords(leafOf({ read: 'COPY', snapshotId: 'snap-old', copyAt: null }), builtAt))
      .toBe('A lake copy; its age was not recorded.')
  })

  it('claims nothing about a source whose row could not be read', () => {
    expect(buildLeafWords(leafOf({ read: 'UNKNOWN', datasetName: null }), builtAt))
      .toBe('How it was read could not be recorded.')
  })

  it('a copy dated after the build clock (skew) is simply a copy, with no negative age', () => {
    expect(buildLeafWords(leafOf({ read: 'COPY', snapshotId: 's', copyAt: '2026-09-30T09:00:00Z' }), builtAt))
      .toMatch(/^A lake copy taken .+\.$/)
  })
})

describe('buildSummary — the one line a reader needs before the list', () => {
  const live = leafOf({ read: 'LIVE' })
  const copy = leafOf({ datasetId: 'd2', read: 'COPY', snapshotId: 's', copyAt: '2026-09-30T06:30:00Z' })
  const unknown = leafOf({ datasetId: 'd3', read: 'UNKNOWN' })

  it('names the all-live and all-copy cases outright', () => {
    expect(buildSummary([live, { ...live, datasetId: 'd9' }])).toBe('Built from live sources only.')
    expect(buildSummary([copy])).toBe('Built from a lake copy only.')
    expect(buildSummary([copy, { ...copy, datasetId: 'd9' }])).toBe('Built from lake copies only.')
  })

  it('counts a mix, which is the case the old "from the live source" sentence got wrong', () => {
    expect(buildSummary([live, copy])).toBe('Built from 1 live source and 1 lake copy.')
    expect(buildSummary([live, live, copy, copy, copy].map((l, i) => ({ ...l, datasetId: `x${i}` }))))
      .toBe('Built from 2 live sources and 3 lake copies.')
  })

  it('says what it could not record rather than rounding it into live or copy', () => {
    expect(buildSummary([live, unknown])).toBe('Built from 1 live source; how 1 other was read could not be recorded.')
    expect(buildSummary([unknown])).toBe('How its sources were read could not be recorded.')
  })

  it('says so when a build read no dataset', () => {
    expect(buildSummary([])).toBe('Its last build read no dataset.')
  })
})

describe('buildPlanningNote — the planner running out of budget, said where a reader will see it', () => {
  const plan = (over: Partial<BuildPlanning>): BuildPlanning =>
    ({ degraded: false, degradation: 'NONE', tripped: null, productions: 7, budget: 5000, ...over })

  it('is silent for a fully costed plan, and for a build that recorded no planning', () => {
    expect(buildPlanningNote(plan({}))).toBeNull()
    expect(buildPlanningNote(null)).toBeNull()
  })

  it('says the plan is the best found so far when the budget ended the search — correct, possibly slower', () => {
    const note = buildPlanningNote(plan({ degraded: true, degradation: 'BEST_SO_FAR', tripped: 'PRODUCTION_BUDGET', productions: 120_000, budget: 100_000 }))
    expect(note).toMatch(/search budget/)
    expect(note).toMatch(/best plan found so far/)
    expect(note).toMatch(/same rows/)
    expect(note).toMatch(/slower/)
    // An operator's setting, not a business reader's concern (J8-F22): no environment variable named.
    expect(note).not.toMatch(/ARAN_|PRODUCTION_BUDGET/)
  })

  it('says it ran out of time when the wall clock did, and when no costed plan was ready at all', () => {
    expect(buildPlanningNote(plan({ degraded: true, degradation: 'BEST_SO_FAR', tripped: 'WALL_CLOCK' }))).toMatch(/time limit/)
    const structural = buildPlanningNote(plan({ degraded: true, degradation: 'STRUCTURAL_FALLBACK', tripped: 'PRODUCTION_BUDGET' }))
    expect(structural).toMatch(/no costed plan was ready/)
    expect(structural).toMatch(/joins in the order they were written/)
  })
})
