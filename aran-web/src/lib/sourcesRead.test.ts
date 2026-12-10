import { describe, expect, it } from 'vitest'
import type { QueryCatalog } from '@/services/types'
import { accessLabel, copyAgeLabel, costsLabel, onePathText, placementReasonText, rowsLabel, sourcesRead, viaOf } from './sourcesRead'

const CATALOG = {
  empty: false, schemaVersionId: 'v1', versionNumber: 1,
  classes: [
    {
      iri: 'urn:g:Int_affiliations', name: 'Int_affiliations', intView: 'int_Int_affiliations', rowCount: 2, enforcedConstraintCount: 0,
      sources: [{ datasetId: 'ds-aff', datasetName: 'affiliations', access: 'FEDERATED', dualAccess: true,
        copyRefreshedAt: '2026-10-01T09:00:00Z', wrapperSql: '', intView: 'int_Int_affiliations', rowCount: 2, columns: [] }],
    },
    {
      iri: 'urn:g:IPaper', name: 'IPaper', intView: 'int_IPaper', rowCount: 55, enforcedConstraintCount: 0,
      sources: [
        { datasetId: 'ds-acm', datasetName: 'acm_papers', access: 'MATERIALIZED', wrapperSql: '', intView: 'int_IPaper', rowCount: 40, columns: [] },
        { datasetId: 'ds-sem', datasetName: 'semantic_papers', access: 'MATERIALIZED', wrapperSql: '', intView: 'int_IPaper', rowCount: 15, columns: [] },
      ],
    },
    {
      iri: 'urn:g:Int_researchers', name: 'Int_researchers', intView: 'int_Int_researchers', rowCount: 20, enforcedConstraintCount: 0,
      sources: [{ datasetId: 'ds-res', datasetName: 'researchers', access: 'MATERIALIZED', wrapperSql: '', intView: 'int_Int_researchers', rowCount: 20, columns: [] }],
    },
  ],
  joinProperties: [], objectProperties: [],
} as unknown as QueryCatalog

describe('Sources read (audit §4.3 S6, J5-F12) — built from scans, never from view names', () => {
  it('names the dataset, the class and the placement reason verbatim, with the rows it priced', () => {
    const reason = 'snapshot is fresh (refreshed 2 h ago, policy every 1 h × grace 2) and cheaper: 12 vs 50'
    const read = sourcesRead({
      scans: [{ view: 'u_ds_aff_Int_affiliations', classIri: 'urn:g:Int_affiliations', datasetId: 'ds-aff', access: 'MATERIALIZED' }],
      placement: [{ datasetId: 'ds-aff', chosen: 'MATERIALIZED', liveCost: 50, snapshotCost: 12, effectiveRows: 2, fullRows: 2, reason }],
      catalog: CATALOG,
    })
    expect(read.rows).toEqual([expect.objectContaining({
      datasetId: 'ds-aff', datasetName: 'affiliations', className: 'Int_affiliations', via: 'member',
      access: 'MATERIALIZED', reason, rows: { effective: 2, full: 2 }, costs: { live: 50, snapshot: 12 },
      copyRefreshedAt: '2026-10-01T09:00:00Z', dualAccess: true,
    })])
  })

  it('a dataset no decision was made for keeps its scan access and says no reason', () => {
    const read = sourcesRead({
      scans: [{ view: 'u_ds_aff_Int_affiliations', classIri: 'urn:g:Int_affiliations', datasetId: 'ds-aff', access: 'FEDERATED' }],
      catalog: CATALOG,
    })
    expect(read.rows[0]).toMatchObject({ access: 'FEDERATED', reason: null, rows: null, costs: null })
  })

  it('a whole-class scan is one row per source of the class, each at its own access', () => {
    const read = sourcesRead({
      scans: [{ view: 'int_IPaper', classIri: 'urn:g:IPaper', datasetId: null, access: 'MATERIALIZED' }],
      catalog: CATALOG,
    })
    expect(read.rows.map((r) => [r.datasetName, r.className, r.via, r.access])).toEqual([
      ['acm_papers', 'IPaper', 'class', 'MATERIALIZED'],
      ['semantic_papers', 'IPaper', 'class', 'MATERIALIZED'],
    ])
  })

  it('a class the query named that no scan reads was eliminated — said only when the names are known', () => {
    const scans = [{ view: 'u_ds_acm_IPaper', classIri: 'urn:g:IPaper', datasetId: 'ds-acm', access: 'MATERIALIZED' as const }]
    expect(sourcesRead({ scans, catalog: CATALOG, namedClasses: ['IPaper', 'Int_researchers'] }).eliminated)
      .toEqual(['Int_researchers'])
    expect(sourcesRead({ scans, catalog: CATALOG }).eliminated).toEqual([])
  })

  it('a plan that reads nothing was proved empty — no class is called "join eliminated" (R5)', () => {
    const read = sourcesRead({ scans: [], catalog: CATALOG, namedClasses: ['IPaper', 'Int_researchers'] })
    expect(read).toEqual({ rows: [], eliminated: [], provedEmpty: true })
    // Not reported is not "nothing read".
    expect(sourcesRead({ scans: null, catalog: CATALOG, namedClasses: ['IPaper'] }).provedEmpty).toBe(false)
  })

  it('without a catalog entry the row still names what it can — the id, never a parsed view name', () => {
    const read = sourcesRead({
      scans: [{ view: 'u_ds_gone_X', classIri: 'urn:g:X', datasetId: 'ds-gone', access: 'UNKNOWN' }],
      catalog: null,
    })
    expect(read.rows[0]).toMatchObject({ datasetName: 'ds-gone', className: 'X', access: 'UNKNOWN' })
  })

  it('reads the access words and the leaf shapes in user terms', () => {
    expect(['FEDERATED', 'MATERIALIZED', 'MIXED', 'UNKNOWN', null].map(accessLabel))
      .toEqual(['Live', 'Snapshot', 'Mixed', 'Unknown', 'Unknown'])
    expect(['u_a_B', 'src_a', 'int_B', 'other'].map(viaOf)).toEqual(['member', 'expanded', 'class', 'relation'])
  })

  it('says what is an estimate and what is uncalibrated (R5)', () => {
    expect(rowsLabel({ effective: 1200, full: 84000 })).toBe('~1,200 of 84,000 rows')
    expect(costsLabel({ live: 50.4, snapshot: 12 })).toContain('uncalibrated')
    const now = Date.parse('2026-10-01T12:00:00Z')
    expect(copyAgeLabel('2026-10-01T09:00:00Z', now)).toBe('copy refreshed 3 h ago')
    expect(copyAgeLabel('2026-10-01T11:59:30Z', now)).toBe('copy refreshed just now')
  })
})

describe('the placement reason in plain words', () => {
  it('says why a copy was not used, and what would let it be', () => {
    expect(placementReasonText('snapshot leaf illegal: copy has no Every refresh policy — no declared staleness bound'))
      .toBe('Live: the lake copy has no refresh interval, so it is never used. Set one on the dataset to let Aran read the copy while it is fresh.')
    expect(placementReasonText('snapshot leaf illegal: no successful refresh recorded under Every(PT1H) — the copy\'s age is unbounded'))
      .toBe('Live: the lake copy has not been refreshed on its schedule yet, so how old it is cannot be known.')
    expect(placementReasonText('snapshot leaf illegal: copy stale: PT5H since last refresh exceeds 2.0x the declared PT1H'))
      .toBe('Live: the lake copy is older than its refresh interval allows.')
  })

  it('says which read was estimated cheaper', () => {
    expect(placementReasonText('live wins on cost: 50 < 80 (pushdown keeps 2 of 2 rows)'))
      .toBe('Live: reading the source in place was estimated cheaper for this query.')
    expect(placementReasonText('snapshot wins on cost: 12 <= 50'))
      .toBe('Lake copy: the copy is fresh enough, and reading it was estimated cheaper for this query.')
  })

  it('keeps a reason it does not know as the server worded it', () => {
    expect(placementReasonText('something new')).toBe('something new')
  })

  it('a dataset with one way to read it names that way', () => {
    expect(onePathText('MATERIALIZED')).toBe('Only a lake copy to read.')
    expect(onePathText('FEDERATED')).toBe('Only a live read.')
    expect(onePathText(null)).toBe('One way to read it — no choice to make.')
  })
})
