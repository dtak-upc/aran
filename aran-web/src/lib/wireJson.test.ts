import { describe, expect, it } from 'vitest'
import { wireList, wireValue } from './wireJson'

describe('wire fields: a JSON string from rewrite-oql, already parsed from run-oql', () => {
  it('reads a list from either form, and null from anything that is not one', () => {
    const scan = { view: 'int_IPaper', classIri: 'urn:g:IPaper', datasetId: null, access: 'MATERIALIZED' }
    expect(wireList(JSON.stringify([scan]))).toEqual([scan])
    expect(wireList([scan])).toEqual([scan])
    expect(wireList('not json')).toBeNull()
    expect(wireList('')).toBeNull()
    expect(wireList('{"a":1}')).toBeNull()
    expect(wireList(5)).toBeNull()
    expect(wireList(undefined)).toBeNull()
  })

  it('passes a parsed value through and parses a string, null when it cannot', () => {
    const report = { elapsedMillis: 12 }
    expect(wireValue(report)).toBe(report)
    expect(wireValue<typeof report>(JSON.stringify(report))).toEqual(report)
    expect(wireValue('not json')).toBeNull()
    expect(wireValue(null)).toBeNull()
  })
})
