import { describe, it, expect } from 'vitest'
import {
  elapsedLabel, emptyGenerationNote, filterOverview, leftOut, overviewRows, profilingRequest, runSummaryLine,
} from './profileModel'
import type { ProfileGroup, ProfileRunSummary, StoredColumnProfile } from '@/services/types'

describe('profilingRequest', () => {
  it('keeps numeric columns: the Profile tab never narrows a generation to varchar only (J3-F2)', () => {
    // A run supersedes the dataset's stored SNAPSHOT generation. `varcharOnly: 'true'` dropped
    // every integer key from it, so discovery could no longer propose `author_id = id` and the
    // planner lost NDV and key evidence — silently. Bootstrap profiles with 'false'; so must this.
    const req = profilingRequest({ id: 'ds-1', snapshotId: 'snap-1' })
    expect(req.operation).toBe('profile')
    expect(req.parameters.varcharOnly).toBe('false')
  })

  it('persists what it measures: datasetId is always sent', () => {
    // Without datasetId the operator computes and returns a profile and stores nothing.
    const req = profilingRequest({ id: 'ds-1', snapshotId: 'snap-1' })
    expect(req.parameters.datasetId).toBe('ds-1')
    expect(req.parameters.snapshotId).toBe('snap-1')
  })
})

function column(name: string, index: number, overrides: Partial<StoredColumnProfile> = {}): StoredColumnProfile {
  return {
    columnName: name, columnIndex: index, sourceType: 'VARCHAR',
    cardinality: 40, entropy: 5.1, uniqueness: 1, incompleteness: 0,
    frequencyAvg: 1, frequencyMin: 1, frequencyMax: 1, frequencySd: 0, frequencyIqr: 0,
    valPctMin: 0.025, valPctMax: 0.025, valPctStd: 0, constancy: 0.025,
    lenMaxWord: 6, lenMinWord: 2, lenAvgWord: 4.25,
    numberWords: 40, wordsCntMax: 1, wordsCntMin: 1, wordsCntAvg: 1, wordsCntSd: 0,
    firstWord: 'a', lastWord: 'z', emptyColumn: false, binaryColumn: false,
    commonValues: ['acm001', 'acm002'], commonValuesSoundex: [],
    ...overrides,
  }
}

const snapshot = (columns: StoredColumnProfile[], run?: ProfileRunSummary | null): ProfileGroup =>
  ({ subject: 'SNAPSHOT', classIri: null, keyEvidence: true, run, columns })

describe('overviewRows — one line per column, so a key candidate is found by reading, not clicking (J3-F10)', () => {
  it('flags exactly the columns that are unique and have no gaps, and only where the generation is key evidence', () => {
    const rows = overviewRows(snapshot([
      column('id', 0),
      column('dup', 1, { uniqueness: 0.98, cardinality: 39 }),
      column('gappy', 2, { incompleteness: 0.1 }),
    ]))
    expect(rows.map((r) => [r.name, r.keyCandidate])).toEqual([['id', true], ['dup', false], ['gappy', false]])

    const harvested = overviewRows({ ...snapshot([column('id', 0)]), subject: 'HARVESTED', keyEvidence: false })
    expect(harvested[0].keyCandidate).toBe(false)
  })

  it('reads the headline numbers off the stored profile and the first common value as the example', () => {
    const [row] = overviewRows(snapshot([column('paper_id', 3, { cardinality: 17, uniqueness: 0.425, incompleteness: 0.05 })]))
    expect(row).toMatchObject({
      name: 'paper_id', index: 3, type: 'VARCHAR', distinct: 17, uniqueness: 0.425, nulls: 0.05, top: 'acm001', avgLength: 4.25,
    })
  })

  it('marks a mostly empty column and never invents a number for a metric that is missing', () => {
    const [row] = overviewRows(snapshot([
      column('fax', 0, { incompleteness: 0.9, commonValues: [], lenAvgWord: undefined as unknown as number }),
    ]))
    expect(row.mostlyEmpty).toBe(true)
    expect(row.top).toBeNull()
    expect(row.avgLength).toBeNull()
  })

  it('shows only what the catalog said for estimated statistics: no example value, no length', () => {
    const [row] = overviewRows({
      subject: 'HARVESTED', classIri: null, keyEvidence: false,
      columns: [column('id', 0, { commonValues: [], lenAvgWord: 0, entropy: null })],
    })
    expect(row.top).toBeNull()
    expect(row.avgLength).toBeNull()
    expect(row.estimated).toBe(true)
  })
})

describe('filterOverview', () => {
  const rows = overviewRows(snapshot([column('paper_id', 0), column('year', 1), column('Author_ID', 2)]))
  it('matches column names without regard to case, and an empty search keeps every row', () => {
    expect(filterOverview(rows, 'ID').map((r) => r.name)).toEqual(['paper_id', 'Author_ID'])
    expect(filterOverview(rows, '  ').map((r) => r.name)).toEqual(['paper_id', 'year', 'Author_ID'])
    expect(filterOverview(rows, 'zzz')).toEqual([])
  })
})

describe('elapsedLabel', () => {
  it.each([
    [0, '< 1 ms'], [40, '40 ms'], [999, '999 ms'], [1250, '1.3 s'], [12_000, '12 s'], [125_000, '2 min 5 s'], [120_000, '2 min'],
  ])('%i ms reads %s', (ms, label) => expect(elapsedLabel(ms)).toBe(label))
})

describe('runSummaryLine', () => {
  const run: ProfileRunSummary = { rowCount: 1_250_000, elapsedMs: 1250, profiledAt: '2026-10-01T10:05:00Z', excluded: [], errors: [] }
  const now = Date.parse('2026-10-01T18:00:00Z')

  it('says how many rows the profile covers, when it was taken (UTC, with its zone) and how long it took', () => {
    expect(runSummaryLine(run, now)).toBe('1,250,000 rows · profiled 10:05 UTC · took 1.3 s')
  })

  it('says "1 row" for one, and names the day when the profile is not from today', () => {
    expect(runSummaryLine({ ...run, rowCount: 1, profiledAt: '2026-09-30T10:05:00Z' }, now))
      .toBe('1 row · profiled 30 Sep 10:05 UTC · took 1.3 s')
  })
})

describe('leftOut — the columns the profile does not have, and why', () => {
  it('keeps "nothing to measure" apart from "could not be measured"', () => {
    const run: ProfileRunSummary = {
      rowCount: 10, elapsedMs: 5, profiledAt: '2026-10-01T10:05:00Z',
      excluded: [{ column: 'fax', reason: 'every value is NULL' }],
      errors: [{ column: 'notes', reason: 'out of memory' }],
    }
    expect(leftOut(run, null)).toEqual({
      excluded: [{ column: 'fax', reason: 'every value is NULL' }],
      failed: [{ column: 'notes', reason: 'out of memory' }],
    })
  })

  it("adds a just-finished run's failures the stored summary has not caught up with, once per column", () => {
    const run: ProfileRunSummary = {
      rowCount: 10, elapsedMs: 5, profiledAt: '2026-10-01T10:05:00Z', excluded: [],
      errors: [{ column: 'notes', reason: 'old reason' }],
    }
    expect(leftOut(run, { notes: 'new reason', title: 'cannot cast' }).failed).toEqual([
      { column: 'notes', reason: 'new reason' },
      { column: 'title', reason: 'cannot cast' },
    ])
  })

  it('has nothing to say without a summary or a failure', () => {
    expect(leftOut(null, null)).toEqual({ excluded: [], failed: [] })
    expect(leftOut(undefined, {})).toEqual({ excluded: [], failed: [] })
  })
})

describe('emptyGenerationNote — a generation with no columns is an answer, not an absence', () => {
  const run = (overrides: Partial<ProfileRunSummary>): ProfileRunSummary =>
    ({ rowCount: 10, elapsedMs: 5, profiledAt: '2026-10-01T10:05:00Z', excluded: [], errors: [], ...overrides })

  it('says an empty snapshot has no rows to profile', () => {
    expect(emptyGenerationNote(snapshot([], run({ rowCount: 0 })))).toBe('The snapshot has 0 rows, so there is nothing to profile.')
  })

  // Tier D review: "The snapshot has 0 rows" was said of every subject — false for a wrapper's
  // output (a wrapper can filter a full snapshot to nothing) and for a live relation.
  it('says what had no rows, per subject — never "the snapshot" for a wrapper\'s output or a live source', () => {
    const empty = (subject: ProfileGroup['subject']): ProfileGroup =>
      ({ subject, classIri: 'http://ex.org/Paper', keyEvidence: false, run: run({ rowCount: 0 }), columns: [] })
    expect(emptyGenerationNote(empty('WRAPPER_OUTPUT'))).toBe('The wrapper\'s output has 0 rows, so there is nothing to profile.')
    expect(emptyGenerationNote(empty('FEDERATED_LIVE'))).toBe('The live source had 0 rows when it was profiled, so there was nothing to profile.')
    expect(emptyGenerationNote(empty('HARVESTED'))).toBe('The source database\'s statistics estimate 0 rows, so there is nothing to profile.')
    for (const subject of ['WRAPPER_OUTPUT', 'FEDERATED_LIVE', 'HARVESTED'] as const) {
      expect(emptyGenerationNote(empty(subject))).not.toMatch(/snapshot/i)
    }
  })

  it('says why no column has a profile when every column was left out', () => {
    const note = emptyGenerationNote(snapshot([], run({
      excluded: [{ column: 'fax', reason: 'every value is NULL' }],
      errors: [{ column: 'notes', reason: 'x' }],
    })))
    expect(note).toMatch(/None of its 2 columns/)
  })

  it('has no note when the generation has columns, or no run to explain it', () => {
    expect(emptyGenerationNote(snapshot([column('id', 0)], run({})))).toBeNull()
    expect(emptyGenerationNote(snapshot([], null))).toBeNull()
  })
})
